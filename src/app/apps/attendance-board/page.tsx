'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { addDays, format } from 'date-fns';
import MainHeader from '@/app/components/MainHeader';
import { supabase } from '@/lib/supabase';
import { hasPermission } from '@/lib/permissions';
import { reasonOptions, useAttendanceReasons } from '@/lib/attendanceReasons';
import { useCurrentUserProfile } from '@/lib/useCurrentUserProfile';

/**
 * Attendance Board: every session on a day (today by default), who has signed
 * in and who hasn't. Refreshes itself every 10 seconds, so kiosk / Sign In App
 * sign-ins appear without reloading. Admins and schedulers can mark people
 * present, add minutes late + a late reason, or pick an absence reason (the
 * same fields the booking roster saves). Full screen mode is display-only with
 * big text, for a TV or projector.
 *
 * Data comes from GET /api/booking-calendar (role-scoped: managers only see
 * their own staff's bookings), the same source as the booking roster.
 */

interface Booking {
  id: string;
  profile_id?: string;
  attended_at?: string | null;
  minutes_late?: number | null;
  late_reason?: string | null;
  absence_reason?: string | null;
  attendance_source?: string | null;
  profiles?: { full_name?: string | null; location?: string | null } | null;
}

interface BoardEvent {
  id: string;
  event_date: string;
  start_time?: string | null;
  end_time?: string | null;
  location?: string | null;
  courses?: { name?: string | null } | null;
  bookings?: Booking[] | null;
}

const REFRESH_MS = 10_000;
const toIso = (d: Date) => format(d, 'yyyy-MM-dd');
const time = (v?: string | null) => (v ? String(v).slice(0, 5) : '');
const byName = (a: Booking, b: Booking) => (a.profiles?.full_name || '').localeCompare(b.profiles?.full_name || '');

export default function AttendanceBoardPage() {
  const { profile, loading: profileLoading } = useCurrentUserProfile();
  const role = profile?.role_tier ?? null;
  const canView = hasPermission(role, 'ATTENDANCE_BOARD', 'canView');
  const canMark = hasPermission(role, 'ATTENDANCE', 'canMark');
  const { late: LATE_REASONS, absence: ABSENCE_REASONS } = useAttendanceReasons();

  const [date, setDate] = useState(() => toIso(new Date()));
  const [events, setEvents] = useState<BoardEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [fullScreen, setFullScreen] = useState(false);
  const boardRef = useRef<HTMLDivElement>(null);
  const pendingSaves = useRef(0);
  const dateRef = useRef(date);
  dateRef.current = date;

  const isEditing = () => {
    const active = document.activeElement;
    return Boolean(active?.closest('[data-board]') && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName));
  };

  const load = useCallback(async (background = false) => {
    const day = dateRef.current;
    if (!background) setLoading(true);
    try {
      const res = await fetch(`/api/booking-calendar?startDate=${day}&endDate=${day}`, { credentials: 'include' });
      const payload = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(payload?.events)) throw new Error(payload?.error || 'Could not load sessions');
      // Don't land on top of a save, a value being typed, or a day the user has since moved away from.
      if (background && (pendingSaves.current > 0 || isEditing())) return;
      if (day !== dateRef.current) return;
      setEvents(payload.events as BoardEvent[]);
      setUpdatedAt(new Date());
      setError(null);
    } catch (err) {
      if (!background) setError(err instanceof Error ? err.message : 'Could not load sessions');
    } finally {
      if (!background) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!canView) return;
    void load();
  }, [canView, date, load]);

  useEffect(() => {
    if (!canView) return;
    const refresh = () => { if (document.visibilityState === 'visible') void load(true); };
    const timer = window.setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [canView, load]);

  useEffect(() => {
    const onChange = () => setFullScreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFullScreen = async () => {
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => undefined);
      return;
    }
    // Some browsers (and iPads) block the Fullscreen API: fall back to a page-filling view.
    try {
      await boardRef.current?.requestFullscreen();
    } catch {
      setFullScreen((v) => !v);
    }
  };

  const updateBooking = async (bookingId: string, updates: Partial<Booking>) => {
    if (!canMark) return;
    const previous = events.flatMap((e) => e.bookings || []).find((b) => b.id === bookingId);
    if (!previous) return;
    const patch = (values: Partial<Booking>) => setEvents((current) => current.map((e) => ({
      ...e,
      bookings: (e.bookings || []).map((b) => (b.id === bookingId ? { ...b, ...values } : b)),
    })));
    const undo = Object.fromEntries(Object.keys(updates).map((k) => [k, previous[k as keyof Booking] ?? null])) as Partial<Booking>;

    patch(updates);
    pendingSaves.current += 1;
    let failed: unknown = null;
    try {
      const { error: saveError } = await supabase.from('bookings').update(updates).eq('id', bookingId);
      failed = saveError;
    } catch (err) {
      failed = err;
    } finally {
      pendingSaves.current -= 1;
    }
    if (failed) {
      console.error('Attendance board save failed:', failed);
      patch(undo);
      alert('Failed to save attendance. Please try again.');
    }
  };

  const togglePresent = (b: Booking) => updateBooking(b.id, {
    attended_at: b.attended_at ? null : new Date().toISOString(),
    absence_reason: null,
    minutes_late: null,
    late_reason: null,
  });

  const sorted = useMemo(
    () => [...events].sort((a, b) => time(a.start_time).localeCompare(time(b.start_time))
      || (a.courses?.name || '').localeCompare(b.courses?.name || '')),
    [events],
  );
  const totals = useMemo(() => {
    const all = events.flatMap((e) => e.bookings || []);
    const here = all.filter((b) => b.attended_at).length;
    return { sessions: events.length, booked: all.length, here, notHere: all.length - here };
  }, [events]);

  const isToday = date === toIso(new Date());
  const editable = canMark && !fullScreen;
  const shift = (days: number) => setDate((d) => toIso(addDays(new Date(`${d}T00:00:00`), days)));

  if (profileLoading) {
    return <main className="min-h-screen bg-slate-50 p-8 text-center text-slate-500 dark:bg-slate-950">Loading…</main>;
  }

  if (!canView) {
    return (
      <main className="min-h-screen bg-slate-50 p-4 dark:bg-slate-950 md:p-8">
        <div className="mx-auto max-w-7xl">
          <MainHeader title="Attendance Board" backPath="/" showThemeToggle={false} />
          <div className="rounded-3xl border border-red-200 bg-red-50 p-6 font-bold text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">You do not have permission to view the attendance board.</div>
        </div>
      </main>
    );
  }

  const dayLabel = format(new Date(`${date}T00:00:00`), 'EEEE d MMMM yyyy');

  return (
    <main className="min-h-screen bg-slate-50 p-4 transition-colors dark:bg-slate-950 md:p-8">
      <div className="mx-auto max-w-7xl">
        <MainHeader title="Attendance Board" backPath="/" showThemeToggle={false} />
      </div>

      <div
        ref={boardRef}
        data-board
        className={fullScreen
          ? 'fixed inset-0 z-[100] overflow-y-auto bg-slate-950 p-6 text-white md:p-10'
          : 'mx-auto max-w-7xl'}
      >
        {/* Day, totals and controls */}
        <div className={`mb-6 flex flex-wrap items-center justify-between gap-4 ${fullScreen ? '' : 'rounded-3xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900'}`}>
          <div>
            <h2 className={`font-black ${fullScreen ? 'text-4xl' : 'text-xl text-slate-900 dark:text-white'}`}>
              {isToday ? "Today's training" : 'Training'} · {dayLabel}
            </h2>
            <p className={`mt-1 font-bold ${fullScreen ? 'text-xl text-slate-300' : 'text-sm text-slate-500 dark:text-slate-400'}`}>
              {totals.sessions} session{totals.sessions === 1 ? '' : 's'} ·{' '}
              <span className="text-emerald-500">{totals.here} here</span> ·{' '}
              <span className={totals.notHere ? 'text-amber-500' : ''}>{totals.notHere} not here yet</span> ·{' '}
              {totals.booked} booked
              {updatedAt && <span className="ml-2 opacity-60">· updated {format(updatedAt, 'HH:mm:ss')}</span>}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!fullScreen && (
              <>
                <button onClick={() => shift(-1)} className="rounded-xl bg-slate-200 px-3 py-2 text-sm font-black text-slate-800 dark:bg-slate-800 dark:text-white" aria-label="Previous day">◀</button>
                <input
                  type="date"
                  value={date}
                  onChange={(e) => e.target.value && setDate(e.target.value)}
                  className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
                <button onClick={() => shift(1)} className="rounded-xl bg-slate-200 px-3 py-2 text-sm font-black text-slate-800 dark:bg-slate-800 dark:text-white" aria-label="Next day">▶</button>
                {!isToday && (
                  <button onClick={() => setDate(toIso(new Date()))} className="rounded-xl bg-blue-600 px-3 py-2 text-sm font-black text-white">Today</button>
                )}
              </>
            )}
            <button
              onClick={() => void toggleFullScreen()}
              className={`rounded-xl px-4 py-2 font-black ${fullScreen ? 'bg-slate-800 text-lg text-white' : 'bg-slate-900 text-sm text-white dark:bg-white dark:text-slate-900'}`}
            >
              {fullScreen ? 'Exit full screen' : 'Full screen'}
            </button>
          </div>
        </div>

        {error && (
          <div className="mb-6 rounded-2xl border border-red-200 bg-red-50 p-4 font-bold text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">{error}</div>
        )}

        {loading && events.length === 0 ? (
          <p className="p-8 text-center font-bold text-slate-500">Loading sessions…</p>
        ) : sorted.length === 0 ? (
          <div className={`rounded-3xl p-10 text-center font-bold ${fullScreen ? 'text-2xl text-slate-400' : 'border border-slate-200 bg-white text-slate-500 dark:border-slate-800 dark:bg-slate-900'}`}>
            No training sessions on this day.
          </div>
        ) : (
          <div className={`grid gap-6 ${fullScreen ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1 lg:grid-cols-2'}`}>
            {sorted.map((event) => {
              const bookings = event.bookings || [];
              const here = bookings.filter((b) => b.attended_at).sort(byName);
              const notHere = bookings.filter((b) => !b.attended_at).sort(byName);
              const pct = bookings.length ? Math.round((here.length / bookings.length) * 100) : 0;
              const range = [time(event.start_time), time(event.end_time)].filter(Boolean).join(' – ');
              return (
                <section
                  key={event.id}
                  className={`rounded-3xl border p-5 ${fullScreen ? 'border-slate-800 bg-slate-900' : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'}`}
                >
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h3 className={`font-black ${fullScreen ? 'text-3xl' : 'text-lg text-slate-900 dark:text-white'}`}>{event.courses?.name || 'Training session'}</h3>
                      <p className={`font-bold ${fullScreen ? 'text-lg text-slate-400' : 'text-xs text-slate-500 dark:text-slate-400'}`}>
                        {[range, event.location].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                    <div className={`shrink-0 text-right font-black ${fullScreen ? 'text-4xl' : 'text-2xl text-slate-900 dark:text-white'}`}>
                      <span className="text-emerald-500">{here.length}</span>
                      <span className="opacity-40">/{bookings.length}</span>
                      <p className={`font-bold opacity-60 ${fullScreen ? 'text-base' : 'text-[10px] uppercase'}`}>here</p>
                    </div>
                  </div>

                  <div className={`mt-3 h-2 overflow-hidden rounded-full ${fullScreen ? 'bg-slate-800' : 'bg-slate-100 dark:bg-slate-800'}`}>
                    <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
                  </div>

                  {bookings.length === 0 ? (
                    <p className="mt-4 text-sm font-bold text-slate-500">Nobody booked.</p>
                  ) : (
                    <div className={`mt-4 grid gap-4 ${editable ? 'grid-cols-1' : 'sm:grid-cols-2'}`}>
                      <PersonList
                        title="Not here yet"
                        tone="amber"
                        people={notHere}
                        fullScreen={fullScreen}
                        editable={editable}
                        absenceReasons={ABSENCE_REASONS}
                        lateReasons={LATE_REASONS}
                        onToggle={togglePresent}
                        onUpdate={updateBooking}
                      />
                      <PersonList
                        title="Here"
                        tone="emerald"
                        people={here}
                        fullScreen={fullScreen}
                        editable={editable}
                        absenceReasons={ABSENCE_REASONS}
                        lateReasons={LATE_REASONS}
                        onToggle={togglePresent}
                        onUpdate={updateBooking}
                      />
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}

function PersonList({
  title, tone, people, fullScreen, editable, absenceReasons, lateReasons, onToggle, onUpdate,
}: {
  title: string;
  tone: 'emerald' | 'amber';
  people: Booking[];
  fullScreen: boolean;
  editable: boolean;
  absenceReasons: string[];
  lateReasons: string[];
  onToggle: (b: Booking) => void;
  onUpdate: (id: string, updates: Partial<Booking>) => void;
}) {
  const heading = tone === 'emerald' ? 'text-emerald-500' : 'text-amber-500';
  return (
    <div>
      <p className={`mb-2 font-black uppercase ${heading} ${fullScreen ? 'text-lg' : 'text-[10px] tracking-wide'}`}>
        {title} ({people.length})
      </p>
      {people.length === 0 ? (
        <p className={`font-bold opacity-50 ${fullScreen ? 'text-lg' : 'text-xs text-slate-500'}`}>—</p>
      ) : (
        <ul className="space-y-2">
          {people.map((b) => (
            <PersonRow
              key={b.id}
              booking={b}
              fullScreen={fullScreen}
              editable={editable}
              absenceReasons={absenceReasons}
              lateReasons={lateReasons}
              onToggle={onToggle}
              onUpdate={onUpdate}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function PersonRow({
  booking: b, fullScreen, editable, absenceReasons, lateReasons, onToggle, onUpdate,
}: {
  booking: Booking;
  fullScreen: boolean;
  editable: boolean;
  absenceReasons: string[];
  lateReasons: string[];
  onToggle: (b: Booking) => void;
  onUpdate: (id: string, updates: Partial<Booking>) => void;
}) {
  const present = Boolean(b.attended_at);
  const [minutesDraft, setMinutesDraft] = useState(b.minutes_late ? String(b.minutes_late) : '');
  useEffect(() => { setMinutesDraft(b.minutes_late ? String(b.minutes_late) : ''); }, [b.minutes_late]);

  const commitMinutes = () => {
    const trimmed = minutesDraft.trim();
    const minutes = trimmed === '' ? null : Number(trimmed);
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440)) {
      setMinutesDraft(b.minutes_late ? String(b.minutes_late) : '');
      return;
    }
    if ((minutes || null) !== (b.minutes_late || null)) onUpdate(b.id, { minutes_late: minutes });
  };

  const late = present && (b.minutes_late || 0) > 0;
  const signedIn = present && b.attended_at ? format(new Date(b.attended_at), 'HH:mm') : null;
  const note = present
    ? [signedIn && `in ${signedIn}`, late && `${b.minutes_late}m late${b.late_reason ? ` (${b.late_reason})` : ''}`].filter(Boolean).join(' · ')
    : b.absence_reason || '';

  if (!editable) {
    return (
      <li className={`flex items-baseline justify-between gap-3 rounded-xl px-3 py-2 ${fullScreen ? 'bg-slate-800/60' : 'bg-slate-50 dark:bg-slate-800/50'}`}>
        <span className={`font-black ${fullScreen ? 'text-2xl' : 'text-sm text-slate-900 dark:text-white'}`}>
          {b.profiles?.full_name || 'Unknown'}
          <span className={`ml-2 font-bold opacity-50 ${fullScreen ? 'text-base' : 'text-[10px] uppercase'}`}>{b.profiles?.location}</span>
        </span>
        {note && (
          <span className={`shrink-0 font-bold ${late ? 'text-amber-500' : present ? 'text-emerald-500' : 'text-red-500'} ${fullScreen ? 'text-base' : 'text-[11px]'}`}>{note}</span>
        )}
      </li>
    );
  }

  return (
    <li className="rounded-2xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800/50">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className={`text-sm font-black ${present ? 'text-emerald-500' : 'text-slate-900 dark:text-white'}`}>{b.profiles?.full_name || 'Unknown'}</p>
          <p className="text-[10px] font-bold uppercase text-slate-500">
            {b.profiles?.location}{signedIn ? ` · signed in ${signedIn}` : ''}
          </p>
        </div>
        <button
          onClick={() => onToggle(b)}
          className={`rounded-xl px-4 py-2 text-[10px] font-black uppercase ${present ? 'bg-emerald-500 text-white' : 'bg-slate-200 text-slate-900 dark:bg-slate-700 dark:text-white'}`}
        >
          {present ? 'Present' : 'Mark present'}
        </button>
      </div>
      {present ? (
        <div className="mt-2 grid grid-cols-2 gap-2">
          <input
            type="number"
            min={0}
            max={1440}
            step={1}
            placeholder="Mins late"
            value={minutesDraft}
            onChange={(e) => setMinutesDraft(e.target.value)}
            onBlur={commitMinutes}
            className="w-full rounded-lg border bg-white p-2 text-xs font-bold text-slate-900 outline-none dark:border-slate-600 dark:bg-slate-700 dark:text-white"
          />
          <select
            value={b.late_reason || ''}
            onChange={(e) => onUpdate(b.id, { late_reason: e.target.value || null })}
            className="w-full rounded-lg border bg-white p-2 text-xs font-bold text-slate-900 outline-none dark:border-slate-600 dark:bg-slate-700 dark:text-white"
          >
            <option value="">Late reason…</option>
            {reasonOptions(lateReasons, b.late_reason).map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
      ) : (
        <select
          value={b.absence_reason || ''}
          onChange={(e) => onUpdate(b.id, { absence_reason: e.target.value || null })}
          className="mt-2 w-full rounded-lg border border-red-200 bg-red-50 p-2 text-xs font-bold text-red-600 outline-none dark:border-red-900/50 dark:bg-red-900/20"
        >
          <option value="">Absence reason…</option>
          {reasonOptions(absenceReasons, b.absence_reason).map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      )}
    </li>
  );
}
