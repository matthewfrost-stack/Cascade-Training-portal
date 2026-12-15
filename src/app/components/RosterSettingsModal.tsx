'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { supabase } from '@/lib/supabase';
import UniformButton from './UniformButton';
import Icon from './Icon';
import { formatDuration, timeToMinutes } from '@/lib/trainingEventTime';

interface RosterSettingsModalProps {
  eventId: string;
  eventDate: string;
  courseName: string;
  defaultCapacity: number;
  currentCapacity: number;
  hasCapacityOverride: boolean;
  currentMessage: string;
  currentAmBreakMinutes: number;
  currentPmBreakMinutes: number;
  currentStartTime: string;
  currentEndTime: string;
  bookedCount: number;
  onClose: () => void;
  onSaved: (settings: {
    maxAttendees: number;
    hasCapacityOverride: boolean;
    message: string;
    amBreakMinutes: number;
    pmBreakMinutes: number;
    startTime: string;
    endTime: string;
  }) => void;
}

export default function RosterSettingsModal({
  eventId,
  eventDate,
  courseName,
  defaultCapacity,
  currentCapacity,
  hasCapacityOverride,
  currentMessage,
  currentAmBreakMinutes,
  currentPmBreakMinutes,
  currentStartTime,
  currentEndTime,
  bookedCount,
  onClose,
  onSaved,
}: RosterSettingsModalProps) {
  const [isDark, setIsDark] = useState(true);
  const [bookingLimit, setBookingLimit] = useState(
    hasCapacityOverride ? String(currentCapacity) : ''
  );
  const [message, setMessage] = useState(currentMessage);
  const [amBreakMinutes, setAmBreakMinutes] = useState(String(currentAmBreakMinutes));
  const [pmBreakMinutes, setPmBreakMinutes] = useState(String(currentPmBreakMinutes));
  // Times as HH:MM for the time inputs (the database stores HH:MM:SS).
  const [startTime, setStartTime] = useState(String(currentStartTime || '').slice(0, 5));
  const [endTime, setEndTime] = useState(String(currentEndTime || '').slice(0, 5));
  const timesChanged =
    startTime !== String(currentStartTime || '').slice(0, 5) ||
    endTime !== String(currentEndTime || '').slice(0, 5);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    const theme = localStorage.getItem('theme');
    setIsDark(theme === 'dark' || (!theme && window.matchMedia('(prefers-color-scheme: dark)').matches));

    const handleThemeChange = (event: Event) => {
      const themeEvent = event as CustomEvent<{ isDark?: boolean }>;
      if (typeof themeEvent.detail?.isDark === 'boolean') {
        setIsDark(themeEvent.detail.isDark);
      }
    };

    window.addEventListener('themeChange', handleThemeChange);
    return () => window.removeEventListener('themeChange', handleThemeChange);
  }, []);

  const inputStyle = {
    backgroundColor: isDark ? '#0f172a' : '#ffffff',
    color: isDark ? '#f1f5f9' : '#1e293b',
    borderColor: isDark ? '#334155' : '#cbd5e1',
  };

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage('');

    const trimmedLimit = bookingLimit.trim();
    const parsedLimit = trimmedLimit ? Number(trimmedLimit) : null;
    const parsedAmBreak = amBreakMinutes.trim() ? Number(amBreakMinutes) : 0;
    const parsedPmBreak = pmBreakMinutes.trim() ? Number(pmBreakMinutes) : 0;

    if (parsedLimit !== null && (!Number.isInteger(parsedLimit) || parsedLimit < 1)) {
      setErrorMessage('Booking limit must be a whole number of at least 1, or left blank to use the course default.');
      return;
    }

    if (!Number.isInteger(parsedAmBreak) || parsedAmBreak < 0 || parsedAmBreak > 1440 || !Number.isInteger(parsedPmBreak) || parsedPmBreak < 0 || parsedPmBreak > 1440) {
      setErrorMessage('AM and PM break allocations must be whole numbers from 0 to 1440 minutes.');
      return;
    }

    const startMinutes = timeToMinutes(startTime);
    const endMinutes = timeToMinutes(endTime);
    if (startMinutes === null || endMinutes === null) {
      setErrorMessage('Please enter both a start time and a finish time.');
      return;
    }

    if (endMinutes <= startMinutes) {
      setErrorMessage('The finish time must be after the start time.');
      return;
    }

    const sessionMinutes = endMinutes - startMinutes;
    if (parsedAmBreak + parsedPmBreak > sessionMinutes) {
      setErrorMessage(`The total break allocation cannot exceed the scheduled session length of ${formatDuration(sessionMinutes)}.`);
      return;
    }

    setSaving(true);

    try {
      // Saved by the server (room clash check there too): a browser save with an
      // out-of-date sign-in could be blocked without an error and change nothing.
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      const response = await fetch('/api/booking-calendar/roster-settings', {
        method: 'PUT',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify({
          eventId,
          bookingLimit: parsedLimit,
          message,
          amBreakMinutes: parsedAmBreak,
          pmBreakMinutes: parsedPmBreak,
          startTime,
          endTime,
        }),
      });
      const result: { error?: string; message?: string; startTime?: string; endTime?: string } =
        await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error || `Unable to save roster settings. (${response.status})`);

      onSaved({
        maxAttendees: parsedLimit ?? defaultCapacity,
        hasCapacityOverride: parsedLimit !== null,
        message: result.message ?? message.trim(),
        amBreakMinutes: parsedAmBreak,
        pmBreakMinutes: parsedPmBreak,
        startTime: result.startTime || `${startTime}:00`,
        endTime: result.endTime || `${endTime}:00`,
      });
    } catch (error: unknown) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to save roster settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center-safe overflow-y-auto justify-center bg-slate-900/60 p-4 backdrop-blur-md">
      <div
        style={{
          backgroundColor: isDark ? '#1e293b' : '#ffffff',
          borderColor: isDark ? '#334155' : '#cbd5e1',
        }}
        className="w-full max-w-lg rounded-3xl border p-6 shadow-2xl sm:p-8"
      >
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <p style={{ color: '#2563eb' }} className="mb-1 text-[10px] font-black uppercase tracking-widest">
              Roster settings
            </p>
            <h2 style={{ color: isDark ? '#f1f5f9' : '#1e293b' }} className="text-xl font-black uppercase tracking-tight">
              {courseName}
            </h2>
            <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="mt-1 text-xs font-bold uppercase">
              {new Date(`${eventDate}T00:00:00`).toLocaleDateString('en-GB')}
            </p>
          </div>
          <UniformButton
            variant="icon"
            className="text-2xl"
            style={{ color: isDark ? '#94a3b8' : '#64748b' }}
            onClick={onClose}
            aria-label="Close roster settings"
          >
            <Icon name="close" className="h-6 w-6" />
          </UniformButton>
        </div>

        <form onSubmit={handleSave} className="space-y-5">
          <div>
            <label style={{ color: isDark ? '#cbd5e1' : '#475569' }} className="mb-2 block text-[10px] font-black uppercase tracking-widest">
              Session times
            </label>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <span style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="mb-1 block text-[10px] font-bold uppercase">Start</span>
                <input
                  type="time"
                  value={startTime}
                  onChange={(event) => setStartTime(event.target.value)}
                  aria-label="Start time"
                  style={inputStyle}
                  className="w-full rounded-xl border p-3 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <span style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="mb-1 block text-[10px] font-bold uppercase">Finish</span>
                <input
                  type="time"
                  value={endTime}
                  onChange={(event) => setEndTime(event.target.value)}
                  aria-label="Finish time"
                  style={inputStyle}
                  className="w-full rounded-xl border p-3 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>
            {timesChanged && bookedCount > 0 && (
              <p className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs font-bold text-amber-600">
                {bookedCount} {bookedCount === 1 ? 'person is' : 'people are'} booked on this session. They won&apos;t be emailed about the new times, so please let them know. Anyone already signed in keeps the minutes late recorded against the old start time.
              </p>
            )}
          </div>

          <div>
            <label style={{ color: isDark ? '#cbd5e1' : '#475569' }} className="mb-2 block text-[10px] font-black uppercase tracking-widest">
              Booking limit
            </label>
            <input
              type="number"
              min="1"
              step="1"
              inputMode="numeric"
              placeholder={`Use course default (${defaultCapacity})`}
              value={bookingLimit}
              onChange={(event) => setBookingLimit(event.target.value)}
              style={inputStyle}
              className="w-full rounded-xl border p-3 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500"
            />
            <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="mt-2 text-xs">
              Leave blank to remove the date-specific limit and use the course default of {defaultCapacity}.
            </p>
          </div>

          <div>
            <label style={{ color: isDark ? '#cbd5e1' : '#475569' }} className="mb-2 block text-[10px] font-black uppercase tracking-widest">
              Message shown at the top of the roster
            </label>
            <textarea
              rows={4}
              maxLength={1000}
              placeholder="e.g. Please arrive 10 minutes early and bring your ID."
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              style={inputStyle}
              className="w-full resize-none rounded-xl border p-3 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500"
            />
            <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="mt-2 text-right text-[10px]">
              {message.length}/1000
            </p>
          </div>

          <div>
            <label style={{ color: isDark ? '#cbd5e1' : '#475569' }} className="mb-2 block text-[10px] font-black uppercase tracking-widest">
              Break allocation (minutes)
            </label>
            <div className="grid grid-cols-2 gap-3">
              <input
                type="number"
                min="0"
                max="1440"
                step="1"
                value={amBreakMinutes}
                onChange={(event) => setAmBreakMinutes(event.target.value)}
                placeholder="AM break"
                aria-label="AM break minutes"
                style={inputStyle}
                className="w-full rounded-xl border p-3 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500"
              />
              <input
                type="number"
                min="0"
                max="1440"
                step="1"
                value={pmBreakMinutes}
                onChange={(event) => setPmBreakMinutes(event.target.value)}
                placeholder="PM break"
                aria-label="PM break minutes"
                style={inputStyle}
                className="w-full rounded-xl border p-3 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="mt-2 text-xs">
              Both breaks are deducted from the paid session time shown on the register.
            </p>
          </div>

          {errorMessage && (
            <p className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs font-bold text-red-500" role="alert">
              {errorMessage}
            </p>
          )}

          <div className="flex gap-3">
            <UniformButton
              type="button"
              variant="secondary"
              onClick={onClose}
              className="flex-1 py-3"
              style={{ backgroundColor: isDark ? '#334155' : '#e2e8f0', color: isDark ? '#f1f5f9' : '#1e293b' }}
            >
              Cancel
            </UniformButton>
            <UniformButton
              type="submit"
              variant="primary"
              disabled={saving}
              className="flex-1 py-3"
            >
              {saving ? 'Saving...' : 'Save settings'}
            </UniformButton>
          </div>
        </form>
      </div>
    </div>
  );
}
