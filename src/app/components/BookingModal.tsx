'use client';

import { useState, useEffect, useRef } from 'react';
import { format } from 'date-fns';
import { supabase } from '@/lib/supabase';
import { hasPermission } from '@/lib/permissions';
import { reasonOptions, useAttendanceReasons } from '@/lib/attendanceReasons';
import { getEmailTestHeaders } from '@/lib/emailTestMode';
import { useCurrentUserProfile } from '@/lib/useCurrentUserProfile';
import UniformButton from './UniformButton';
import RosterSettingsModal from './RosterSettingsModal';
import { saveAttendance, type AttendanceUpdates } from '@/lib/saveAttendance';
import { calculatePaidMinutes, formatDuration } from '@/lib/trainingEventTime';

interface BookingEvent {
  id: string;
  course_id: string;
  course_name?: string;
  event_date: string;
  start_time?: string | null;
  end_time?: string | null;
  location?: string | null;
  notes?: string | null;
  am_break_minutes?: number | null;
  pm_break_minutes?: number | null;
  courses?: { name?: string | null; max_attendees?: number | null } | null;
  course_event_overrides?: Array<{ max_attendees: number }> | null;
}
interface StaffOption {
  id: string;
  full_name: string;
  email?: string | null;
  location?: string | null;
  is_deleted?: boolean | null;
}
interface RosterRow {
  [key: string]: unknown;
  id: string;
  profile_id?: string;
  minutes_late?: number | null;
  late_reason?: string | null;
  absence_reason?: string | null;
  attended_at?: string | null;
  profiles?: { full_name?: string | null; location?: string | null } | null;
}

// Where a person stands on this session's course (from /api/booking-calendar/course-status):
// one part per matrix column the course counts for at their home.
interface CourseStatusPart {
  column: string;
  tone: 'green' | 'amber' | 'red' | 'text';
  label: string;
  expiry?: string | null;
  oneOff?: boolean;
  allocated?: boolean;
  note?: string;
  rank: number;
}
interface CourseStatus {
  parts: CourseStatusPart[];
  rank: number;
  expiry?: string | null;
  notOnMatrix?: boolean;
}
// Nobody on the matrix for this course yet: the matrix's red "Missing".
const MISSING_STATUS: CourseStatus = { parts: [{ column: '', tone: 'text', label: 'Missing', rank: 2 }], rank: 2 };

const formatUkDate = (iso?: string | null) => {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : iso;
};

interface BookingModalProps {
  event: BookingEvent;
  onClose: () => void;
  onRefresh: () => void;
  onOpenChecklist?: () => void;
}

export default function BookingModal({ event, onClose, onRefresh, onOpenChecklist }: BookingModalProps) {
  const [activeTab, setActiveTab] = useState<'booking' | 'roster'>('booking');
  const [staff, setStaff] = useState<StaffOption[]>([]);
  const [roster, setRoster] = useState<RosterRow[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [isDark, setIsDark] = useState(true);
  // Role via the shared hook (/api/profile with cookie fallback) instead of a
  // client supabase.auth.getUser(), which returned null when the browser
  // session wasn't attached and disabled booking/roster permissions.
  const { profile } = useCurrentUserProfile();
  const userRole = profile?.role_tier ?? null;
  const isStaff = userRole === 'staff';
  const [userLocation, setUserLocation] = useState<string | null>(null);
  const [expandedLocations, setExpandedLocations] = useState<Set<string>>(new Set());
  // Each person's matrix status for this course (null = still loading / failed).
  const [courseStatuses, setCourseStatuses] = useState<Record<string, CourseStatus> | null>(null);
  // False when this course isn't on any training matrix: no labels, no urgency order.
  const [courseOnMatrix, setCourseOnMatrix] = useState(true);
  // Refresher session: people with no record at all (not in the response) also need the full course.
  const [courseIsRefresher, setCourseIsRefresher] = useState(false);
  // Set when the matrix dates couldn't be loaded (shown instead of the labels).
  const [courseStatusError, setCourseStatusError] = useState<string | null>(null);
  // Counts attendance saves still in flight so the auto-refresh waits for them.
  const pendingSavesRef = useRef(0);
  const courseDefaultCapacity = Number(event?.courses?.max_attendees) || 10;
  const initialCapacityOverride = event?.course_event_overrides?.[0]?.max_attendees;
  const [rosterSettings, setRosterSettings] = useState({
    maxAttendees: Number(initialCapacityOverride) || courseDefaultCapacity,
    hasCapacityOverride: Number.isInteger(Number(initialCapacityOverride)),
    message: String(event?.notes || '').trim(),
    amBreakMinutes: Number(event?.am_break_minutes) || 0,
    pmBreakMinutes: Number(event?.pm_break_minutes) || 0,
    startTime: String(event?.start_time || ''),
    endTime: String(event?.end_time || ''),
  });
  const [showRosterSettings, setShowRosterSettings] = useState(false);

  // Managed by admins in Admin → Setup → Attendance Reasons (built-in lists until the database update is run).
  const { late: LATE_REASONS, absence: ABSENCE_REASONS } = useAttendanceReasons();

  const canBookPastEvents = userRole === 'admin' || userRole === 'scheduler';
  const canAccessChecklist = userRole === 'admin' || userRole === 'scheduler';
  const formatEventDate = (value?: string) => {
    if (!value) return '';
    try {
      return format(new Date(`${value}T00:00:00`), 'dd-MM-yyyy');
    } catch {
      return value;
    }
  };

  const formatEventTime = (value?: string | null) => {
    if (!value) return '';
    const s = String(value).trim();
    return s.length >= 5 ? s.slice(0, 5) : s;
  };

  const escapeCsvValue = (value: unknown) =>
    `"${String(value ?? '').replace(/"/g, '""')}"`;

  const eventTimeRange = (() => {
    const start = formatEventTime(rosterSettings.startTime);
    const end = formatEventTime(rosterSettings.endTime);
    if (!start && !end) return '';
    if (start && end) return `${start} - ${end}`;
    return start || end;
  })();

  const paidMinutes = calculatePaidMinutes(
    rosterSettings.startTime,
    rosterSettings.endTime,
    rosterSettings.amBreakMinutes,
    rosterSettings.pmBreakMinutes,
  );

  const isPastEvent = (() => {
    if (!event?.event_date) return false;
    const eventDate = new Date(`${event.event_date}T00:00:00`);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return eventDate < today;
  })();

  useEffect(() => {
    checkTheme();
  }, [event.id]);

  // Home location comes from the user's profile; fetch it by the hook-resolved
  // id (anon read of profiles works without a client session).
  useEffect(() => {
    if (!profile?.id) return;
    let active = true;
    (async () => {
      const { data } = await supabase.from('profiles').select('home_house').eq('id', profile.id).single();
      if (active) setUserLocation(data?.home_house ?? null);
    })();
    return () => { active = false; };
  }, [profile?.id]);

  useEffect(() => {
    if (userRole && userLocation !== undefined) {
      void fetchInitialDataRef.current();
    }
  }, [userRole, userLocation, event.id]);

  // Matrix status for this session's course, shown next to each person in Add Staff.
  useEffect(() => {
    if (!userRole || isStaff) return;
    let active = true;
    setCourseStatuses(null);
    setCourseStatusError(null);
    (async () => {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token;
        const response = await fetch(`/api/booking-calendar/course-status?eventId=${encodeURIComponent(event.id)}`, {
          credentials: 'include',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body?.error || `error ${response.status}`);
        }
        const payload = await response.json();
        if (active) {
          setCourseOnMatrix(payload.onMatrix !== false);
          setCourseIsRefresher(Boolean(payload.refresher));
          setCourseStatuses(payload.statuses || {});
        }
      } catch (error) {
        console.error('Failed to load course statuses:', error);
        if (active) {
          setCourseStatusError(error instanceof Error ? error.message : 'unknown error');
          setCourseOnMatrix(false);
          setCourseStatuses({});
        }
      }
    })();
    return () => { active = false; };
  }, [userRole, isStaff, event.id]);

  const statusFor = (staffId: string): CourseStatus => courseStatuses?.[staffId]
    ?? (courseIsRefresher ? { ...MISSING_STATUS, parts: [{ ...MISSING_STATUS.parts[0], note: 'Needs full course' }] } : MISSING_STATUS);

  const renderCourseStatus = (staffId: string) => {
    if (!courseOnMatrix) return null;
    if (courseStatuses === null) {
      return <span className="text-[10px] font-bold opacity-50">…</span>;
    }
    const st = statusFor(staffId);
    if (st.notOnMatrix) {
      return (
        <span className={`shrink-0 px-2 py-1 rounded-lg text-[10px] font-bold ${isDark ? 'bg-slate-800 text-slate-400' : 'bg-slate-100 text-slate-500'}`} title="This course isn't on the matrix for their home">
          Not on their matrix
        </span>
      );
    }
    return (
      <span className="shrink-0 flex flex-col items-end gap-1" title={`${event.courses?.name || 'Course'} on the matrix`}>
        {st.parts.map((part, i) => renderStatusPart(part, i, st.parts.length > 1))}
      </span>
    );
  };

  // showColumn: the person has more than one matrix column for this course, so name each line.
  const renderStatusPart = (part: CourseStatusPart, key: number, showColumn: boolean) => {
    const toneClass =
      part.tone === 'green' ? (isDark ? 'bg-green-900 text-green-100' : 'bg-green-100 text-green-900')
      : part.tone === 'amber' ? (isDark ? 'bg-amber-900 text-amber-100' : 'bg-amber-100 text-amber-900')
      : part.tone === 'red' ? (isDark ? 'bg-red-900 text-red-100' : 'bg-red-100 text-red-900')
      : part.label === 'Missing' ? (isDark ? 'bg-red-950/30 text-red-400' : 'bg-red-50 text-red-600')
      : part.label === 'Allocated' ? (isDark ? 'bg-blue-950/40 text-blue-300' : 'bg-blue-50 text-blue-700')
      : part.label === 'Not Yet Due' ? (isDark ? 'bg-purple-950/40 text-purple-300' : 'bg-purple-50 text-purple-700')
      : (isDark ? 'bg-slate-800 text-slate-300' : 'bg-slate-100 text-slate-600');
    let main: string;
    if (part.tone === 'text') main = part.label;
    else if (part.oneOff) main = 'One-Off';
    else if (!part.expiry) main = 'No expiry date';
    else main = `${part.tone === 'red' ? 'Expired' : 'Exp'} ${formatUkDate(part.expiry)}`;
    const sub = part.note ? part.note
      : part.tone === 'text' && part.label === 'Allocated' && part.expiry
      ? `Exp ${formatUkDate(part.expiry)}`
      : part.tone !== 'text' && part.allocated ? 'Allocated' : '';
    return (
      <span key={key} className={`flex flex-col items-end px-2 py-1 rounded-lg text-[10px] font-bold leading-tight ${toneClass}`}>
        <span>{showColumn && part.column ? <span className="font-normal opacity-80">{part.column}: </span> : null}{main}</span>
        {sub && <span className={part.note ? 'font-black uppercase tracking-wide text-[9px]' : 'font-normal opacity-75'}>{sub}</span>}
      </span>
    );
  };

  useEffect(() => {
    const handleThemeChange = (event: Event) => {
      const customEvent = event as CustomEvent<{ isDark?: boolean }>;
      if (typeof customEvent.detail?.isDark === 'boolean') setIsDark(customEvent.detail.isDark);
    };
    
    window.addEventListener('themeChange', handleThemeChange);
    return () => window.removeEventListener('themeChange', handleThemeChange);
  }, []);

  function checkTheme() {
    if (typeof window !== 'undefined') {
      const theme = localStorage.getItem('theme');
      const isDarkMode = theme === 'dark' || (!theme && window.matchMedia('(prefers-color-scheme: dark)').matches);
      setIsDark(isDarkMode);
    }
  }

  // Keep the effect tied to its meaningful inputs while always invoking the
  // latest implementation, which closes over the current event data.
  const fetchInitialDataRef = useRef(fetchInitialData);
  fetchInitialDataRef.current = fetchInitialData;

  async function fetchInitialData() {
    if (isStaff) {
      // Staff only need confirmation for their own booking. Do not load the
      // roster or the list of other people who could be booked.
      setStaff([]);
      setRoster([]);
      return;
    }

    let staffData: StaffOption[] = [];

    const { data: sessionData } = await supabase.auth.getSession();
    const token = sessionData.session?.access_token;
    let scopedLocations: Array<{ id: string; name: string }> = [];
    if (token) {
      const response = await fetch('/api/locations/user-locations', {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (response.ok) {
        const payload = await response.json();
        scopedLocations = Array.isArray(payload.locations) ? payload.locations : [];
      }
    }

    const scopedIds = scopedLocations.map(loc => loc.id);
    const scopedNames = scopedLocations.map(loc => loc.name);

    const staffById = new Map<string, StaffOption>();

    const upsertStaff = (profile: StaffOption, locationOverride?: string) => {
      if (!profile?.id || profile.is_deleted) return;
      const existing = staffById.get(profile.id);
      const incomingLocation = locationOverride || profile.location || '';

      if (!existing) {
        staffById.set(profile.id, {
          ...profile,
          location: incomingLocation || profile.location || 'Unassigned',
        });
        return;
      }

      const existingLocation = existing.location || '';
      if (incomingLocation && existingLocation && incomingLocation !== existingLocation) {
        existing.location = 'Multiple Locations';
      } else if (!existingLocation && incomingLocation) {
        existing.location = incomingLocation;
      }
    };

    if (userRole === 'admin') {
      const { data } = await supabase
        .from('profiles')
        .select('*')
        .eq('is_deleted', false)
        .order('full_name');
      staffData = data || [];
    } else {
      if (scopedIds.length > 0) {
        const { data: staffLinks } = await supabase
          .from('staff_locations')
          .select('staff_id, locations(id, name), profiles(id, full_name, is_deleted, location)')
          .in('location_id', scopedIds);

        (staffLinks || []).forEach((row) => {
          const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
          const location = Array.isArray(row.locations) ? row.locations[0] : row.locations;
          const locationName = location?.name || profile?.location || '';
          upsertStaff(profile, locationName);
        });
      }

      if (scopedNames.length > 0) {
        const { data: locationProfiles } = await supabase
          .from('profiles')
          .select('*')
          .in('location', scopedNames)
          .eq('is_deleted', false)
          .order('full_name');

        (locationProfiles || []).forEach((profile) => upsertStaff(profile));
      }

      staffData = Array.from(staffById.values());
    }

    staffData = staffData.sort((a, b) => (a.full_name || '').localeCompare(b.full_name || ''));
    
    const { data: bookings } = await supabase.from('bookings').select('profile_id').eq('event_id', event.id);
    const bookedIds = bookings?.map(b => b.profile_id) || [];
    const availableStaff = staffData.filter(s => !bookedIds.includes(s.id)) || [];
    setStaff(availableStaff);
    await fetchRoster();
    await fetchRosterSettings();
  }

  async function fetchRosterSettings() {
    // Read by the server: the browser's own read can come back empty with an
    // out-of-date sign-in, which showed the course default instead of the
    // day's limit and old times.
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      const response = await fetch(`/api/booking-calendar/roster-settings?eventId=${encodeURIComponent(event.id)}`, {
        credentials: 'include',
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
      });
      if (!response.ok) return; // keep what's showing
      const settings: {
        capacityOverride?: number | null;
        notes?: string | null;
        amBreakMinutes?: number | null;
        pmBreakMinutes?: number | null;
        startTime?: string | null;
        endTime?: string | null;
      } = await response.json();

      const overrideCapacity = settings.capacityOverride;
      setRosterSettings({
        maxAttendees: Number(overrideCapacity) || courseDefaultCapacity,
        hasCapacityOverride: overrideCapacity !== null && overrideCapacity !== undefined && Number.isInteger(Number(overrideCapacity)),
        message: String(settings.notes ?? event?.notes ?? '').trim(),
        amBreakMinutes: Number(settings.amBreakMinutes ?? event?.am_break_minutes) || 0,
        pmBreakMinutes: Number(settings.pmBreakMinutes ?? event?.pm_break_minutes) || 0,
        startTime: String(settings.startTime ?? event?.start_time ?? ''),
        endTime: String(settings.endTime ?? event?.end_time ?? ''),
      });
    } catch (error) {
      console.error('Failed to load roster settings:', error);
    }
  }


  async function fetchRoster(options: { background?: boolean } = {}) {
    // Use the role-scoped server response so managers can see the full roster,
    // including attendees from other locations, without broadening browser RLS
    // access to unrelated bookings.
    try {
      const response = await fetch(
        `/api/booking-calendar?startDate=${encodeURIComponent(event.event_date)}&endDate=${encodeURIComponent(event.event_date)}`,
        { credentials: 'include' }
      );
      const payload = await response.json().catch(() => null);
      const eventData = Array.isArray(payload?.events)
        ? payload.events.find((calendarEvent: RosterRow) => calendarEvent.id === event.id)
        : null;
      if (options.background) {
        // A background refresh must never wipe the list on a failed request,
        // nor land on top of a save or a value the user is part-way through.
        if (!response.ok || !Array.isArray(payload?.events)) return;
        if (pendingSavesRef.current > 0 || isEditingRoster()) return;
      }
      setRoster(Array.isArray(eventData?.bookings) ? eventData.bookings : []);
    } catch (error) {
      console.error('Error fetching booking roster:', error);
      if (!options.background) setRoster([]);
    }
  }

  // True while the cursor is in a roster box (minutes late, a reason).
  function isEditingRoster() {
    if (typeof document === 'undefined') return false;
    const active = document.activeElement;
    return Boolean(active?.closest('[data-roster-list]') && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName));
  }

  // Sign-ins from the Sign In App or the Attendance Board land in the database while this
  // pop-up is open, so re-check every 10 seconds while the Roster tab is
  // showing, and straight away when the browser tab comes back into view.
  const fetchRosterRef = useRef(fetchRoster);
  fetchRosterRef.current = fetchRoster;
  useEffect(() => {
    if (activeTab !== 'roster' || isStaff || !userRole) return;
    const refresh = () => {
      if (document.visibilityState === 'visible') void fetchRosterRef.current({ background: true });
    };
    const timer = window.setInterval(refresh, 10_000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [activeTab, isStaff, userRole, event.id]);

  const handleExportRoster = () => {
    if (!event || roster.length === 0) return;

    const headers = [
      'Staff Name',
      'Location',
      'Attendance',
      'Late Minutes',
      'Late Reason',
      'Absence Reason',
    ];

    const rows = roster.map((row) => [
      row.profiles?.full_name || '',
      row.profiles?.location || '',
      row.attended_at ? 'Present' : 'Absent',
      row.minutes_late || 0,
      row.late_reason || '',
      row.absence_reason || '',
    ]);

    const csv = [headers, ...rows]
      .map((row) => row.map(escapeCsvValue).join(','))
      .join('\n');

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    const date = new Date(event.event_date).toISOString().split('T')[0];
    a.href = url;
    a.download = `roster-${event.course_name}-${date}.csv`;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
  };

  const toggleLocationExpanded = (locationName: string) => {
    const newExpanded = new Set(expandedLocations);
    if (newExpanded.has(locationName)) {
      newExpanded.delete(locationName);
    } else {
      newExpanded.add(locationName);
    }
    setExpandedLocations(newExpanded);
  };

  const getStaffByLocation = () => {
    const grouped: Record<string, StaffOption[]> = {};
    const filteredStaff = staff.filter(s => s.full_name?.toLowerCase().includes(searchQuery.toLowerCase()));
    
    filteredStaff.forEach(person => {
      const location = person.location || 'Unassigned';
      if (!grouped[location]) {
        grouped[location] = [];
      }
      grouped[location].push(person);
    });

    // Sort locations alphabetically; within each home, most urgent first
    // (expired, expiring, missing, allocated, not yet due, in date, N/A),
    // then soonest expiry, then name.
    const sorted: Record<string, StaffOption[]> = {};
    Object.keys(grouped).sort().forEach(key => {
      sorted[key] = [...grouped[key]].sort((a, b) => {
        if (!courseOnMatrix) return (a.full_name || '').localeCompare(b.full_name || '');
        const sa = statusFor(a.id);
        const sb = statusFor(b.id);
        if (sa.rank !== sb.rank) return sa.rank - sb.rank;
        const ea = sa.expiry || '9999-12-31';
        const eb = sb.expiry || '9999-12-31';
        if (ea !== eb) return ea.localeCompare(eb);
        return (a.full_name || '').localeCompare(b.full_name || '');
      });
    });

    return sorted;
  };

  const updateBooking = async (id: string, updates: Record<string, unknown>) => {
    if (!hasPermission(userRole, 'ATTENDANCE', 'canMark')) {
      alert('Permission denied');
      return;
    }

    const previousBooking = roster.find((row) => row.id === id);
    if (!previousBooking) return;
    const previousValues = Object.fromEntries(
      Object.keys(updates).map((key) => [key, previousBooking[key]])
    );

    // Keep the roster responsive while the database update is in flight. The
    // old implementation reloaded the whole roster after every keystroke,
    // which could overwrite the value the user was still entering.
    setRoster((currentRoster) => currentRoster.map((row) => (
      row.id === id ? { ...row, ...updates } : row
    )));

    pendingSavesRef.current += 1;
    let error: string | null = null;
    try {
      // Saved by the server so a stale browser sign-in can't silently drop it.
      error = await saveAttendance(id, updates as AttendanceUpdates);
    } finally {
      pendingSavesRef.current -= 1;
    }
    if (error) {
      console.error('Error updating booking attendance:', error);
      setRoster((currentRoster) => currentRoster.map((row) => (
        row.id === id ? { ...row, ...previousValues } : row
      )));
      alert(`Failed to save attendance: ${error}`);
      return;
    }

    // Refresh the calendar summary without replacing the actively edited
    // roster rows with another network response.
    onRefresh();
  };

  const updateMinutesLateDraft = (id: string, value: string) => {
    if (value !== '') {
      const minutes = Number(value);
      if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) return;
    }

    setRoster((currentRoster) => currentRoster.map((row) => (
      row.id === id
        ? { ...row, minutes_late: value === '' ? null : Number(value) }
        : row
    )));
  };

  const commitMinutesLate = (id: string, value: string) => {
    const trimmedValue = value.trim();
    const minutes = trimmedValue === '' ? null : Number(trimmedValue);
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440)) {
      return;
    }

    void updateBooking(id, { minutes_late: minutes });
  };

  const handleBooking = async () => {
    if (!hasPermission(userRole, 'BOOKINGS', 'canCreate')) return;
    if (isPastEvent && !canBookPastEvents) {
      alert('You do not have permission to add staff to past events.');
      return;
    }
    if (loading) return;
    const staffIdsToBook = [...selectedIds];
    if (staffIdsToBook.length === 0) return;

    setLoading(true);
    try {
      // Use the new booking endpoint that validates capacity
      const response = await fetch('/api/book-staff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId: event.id, staffIds: staffIdsToBook })
      });

      const result = await response.json();

      if (!response.ok) {
        // If course became full, suggest refresh
        if (result.capacityFull) {
          alert(`${result.error}\n\nThe booking form will refresh to show updated availability.`);
          setTimeout(async () => {
            onRefresh();
            setSelectedIds([]);
            await fetchInitialData();
          }, 500);
        } else {
          alert(`❌ ${result.error}`);
        }
        setLoading(false);
        return;
      }

      alert(`✅ ${result.message}`);
      setSelectedIds([]);
      await fetchInitialData();
      setActiveTab('roster');
      onRefresh();

      // Send emails in the background so roster confirmation isn't delayed.
      void Promise.allSettled(
        staffIdsToBook.map(async (staffId) => {
          try {
            await fetch('/api/send-booking-confirmation', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...getEmailTestHeaders() },
              body: JSON.stringify({ staffId, eventId: event.id })
            });
          } catch (err) {
            console.error('Failed to send email for staff:', staffId, err);
          }
        })
      );
    } catch (error: unknown) {
      alert(`❌ Error: ${error instanceof Error ? error.message : String(error)}`);
    }
    setLoading(false);
  };

  const handleRemoveStaff = async (bookingId: string) => {
    if (!confirm('Remove staff member?')) return;
    
    // Get booking details before deletion
    const { data: booking } = await supabase
      .from('bookings')
      .select('profile_id')
      .eq('id', bookingId)
      .single();

    const { data: sessionData } = await supabase.auth.getSession();
    const token = sessionData.session?.access_token;
    if (!token) {
      alert('You are not authenticated. Please sign in again.');
      return;
    }

    const deleteResponse = await fetch('/api/archive/delete-booking', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ bookingId }),
    });

    const deleteResult = await deleteResponse.json();
    if (!deleteResponse.ok || !deleteResult?.success) {
      alert(`Error removing booking: ${deleteResult?.error || 'Unknown error'}`);
      return;
    }
    
    // Send cancellation email
    if (booking?.profile_id) {
      try {
        await fetch('/api/send-booking-cancellation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getEmailTestHeaders() },
          body: JSON.stringify({ 
            staffId: booking.profile_id, 
            eventId: event.id,
            reason: 'Booking removed by administrator'
          })
        });
      } catch (err) {
        console.error('Failed to send cancellation email:', err);
      }
    }
    
    await fetchRoster();
    await fetchInitialData();
    onRefresh();
  };

  const handleCancelEvent = async () => {
    if (!confirm(`Cancel this event? All ${roster.length} participants will be notified and removed.`)) return;
    
    try {
      // The server removes the session and its bookings first, then emails the
      // people who were booked, so no one is told it's cancelled unless it is.
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      const response = await fetch('/api/booking-calendar/cancel-event', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getEmailTestHeaders(),
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify({ eventId: event.id }),
      });
      const result: { error?: string; removedBookings?: number; notEmailed?: number } =
        await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error || `Could not cancel the session. (${response.status})`);

      if ((result.notEmailed ?? 0) > 0) {
        alert(`The session has been cancelled, but ${result.notEmailed} ${result.notEmailed === 1 ? 'person' : 'people'} could not be emailed. Please let them know yourself.`);
      }

      onRefresh();
      onClose();
    } catch (error: unknown) {
      alert('Error cancelling event: ' + (error instanceof Error ? error.message : String(error)));
    }
  };

  const canViewRoster = !isStaff && hasPermission(userRole, 'ROSTER', 'canView');
  const canEditRoster = !isStaff && hasPermission(userRole, 'ROSTER', 'canEdit');

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-md flex items-center-safe overflow-y-auto justify-center p-4 z-50">
      <div style={{ backgroundColor: isDark ? '#1e293b' : '#ffffff', borderColor: isDark ? '#334155' : '#cbd5e1' }} className="rounded-[40px] w-full max-w-2xl max-h-[90vh] shadow-2xl border overflow-hidden flex flex-col">
        
        {/* Header */}
        <div style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9' }} className="p-4 sm:p-6 border-b text-center relative flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="w-full sm:w-auto flex flex-wrap gap-2 justify-center sm:justify-start">
            {canAccessChecklist && (
              <button
                onClick={() => onOpenChecklist?.()}
                style={{ backgroundColor: '#8b5cf6' }}
                className="text-white px-3 sm:px-4 py-2 rounded-lg font-bold text-xs sm:text-sm hover:opacity-90 transition-all"
              >
                📋 Checklist
              </button>
            )}
            {!isStaff && (userRole === 'admin' || userRole === 'scheduler') && (
              <button
                onClick={handleCancelEvent}
                style={{ backgroundColor: '#ef4444' }}
                className="text-white px-3 sm:px-4 py-2 rounded-lg font-bold text-xs sm:text-sm hover:opacity-90 transition-all"
                title="Cancel this event and remove all participants"
              >
                ❌ Cancel Event
              </button>
            )}
          </div>
          <div className="flex-1 text-center">
            <h2 style={{ color: isDark ? '#f1f5f9' : '#1e293b' }} className="text-xl font-black uppercase">{event.courses?.name}</h2>
            <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[10px] font-bold uppercase">
              {formatEventDate(event?.event_date)}
            </p>
            {eventTimeRange && (
              <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[10px] font-bold uppercase">
                {eventTimeRange}
              </p>
            )}
            <p style={{ color: isDark ? '#94a3b8' : '#64748b' }} className="text-[10px] font-bold uppercase">
              AM break {rosterSettings.amBreakMinutes}m · PM break {rosterSettings.pmBreakMinutes}m · Paid {formatDuration(paidMinutes)}
            </p>
          </div>
          <UniformButton
            variant="icon"
            className="text-2xl font-light self-end sm:self-auto"
            style={{ color: isDark ? '#94a3b8' : '#64748b' }}
            onClick={onClose}
            aria-label="Close"
          >
            &times;
          </UniformButton>
        </div>

        {/* Tabs */}
        {canViewRoster && <div style={{ backgroundColor: isDark ? '#1e293b' : '#f1f5f9' }} className="flex p-1.5 m-4 sm:m-6 rounded-2xl gap-1.5">
          <UniformButton
            variant={activeTab === 'booking' ? 'primary' : 'secondary'}
            className={`flex-1 py-2 text-xs font-black uppercase rounded-xl transition-all ${activeTab === 'booking' ? '' : ''}`}
            style={{ backgroundColor: activeTab === 'booking' ? '#2563eb' : 'transparent', color: activeTab === 'booking' ? '#ffffff' : (isDark ? '#94a3b8' : '#64748b') }}
            onClick={() => setActiveTab('booking')}
          >
            Add Staff ({staff.length})
          </UniformButton>
          <UniformButton
            variant={activeTab === 'roster' ? 'primary' : 'secondary'}
            className={`flex-1 py-2 text-xs font-black uppercase rounded-xl transition-all ${activeTab === 'roster' ? '' : ''}`}
            style={{ backgroundColor: activeTab === 'roster' ? '#2563eb' : 'transparent', color: activeTab === 'roster' ? '#ffffff' : (isDark ? '#94a3b8' : '#64748b') }}
            onClick={() => setActiveTab('roster')}
          >
            Roster ({roster.length})
          </UniformButton>
        </div>}

        <div className="px-4 sm:px-8 pb-6 sm:pb-8 flex-1 overflow-y-auto">
          {rosterSettings.message && (
            <div
              style={{
                backgroundColor: isDark ? '#0f172a' : '#fff7ed',
                borderColor: isDark ? '#334155' : '#fed7aa',
                color: isDark ? '#f1f5f9' : '#9a3412',
              }}
              className="mb-5 p-4 border rounded-2xl"
            >
              <p className="text-[10px] font-black uppercase tracking-widest mb-2 opacity-80">Training message</p>
              <p className="text-sm font-bold whitespace-pre-wrap">{rosterSettings.message}</p>
            </div>
          )}
          {isStaff ? (
            <div className="space-y-5 text-center">
              <div className="rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-6">
                <p className="text-lg font-black text-emerald-500">You are booked onto this course</p>
                <p className="mt-2 text-xs font-bold uppercase opacity-70">This calendar entry is linked to your profile.</p>
              </div>
              <button onClick={onClose} className="w-full py-4 bg-slate-200 dark:bg-slate-700 text-black dark:text-white font-black text-[10px] uppercase rounded-2xl">Close</button>
            </div>
          ) : activeTab === 'booking' ? (
            <>
              <input 
                type="text" placeholder="Search staff..." 
                style={{ backgroundColor: isDark ? '#0f172a' : '#f1f5f9', color: isDark ? '#f1f5f9' : '#1e293b', borderColor: isDark ? '#334155' : '#cbd5e1' }}
                className="w-full p-3 mb-4 rounded-xl text-xs border outline-none"
                value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} 
              />
              {courseStatuses !== null && !courseOnMatrix && (
                courseStatusError ? (
                  <p className="-mt-2 mb-3 text-[10px] font-bold text-amber-500">Couldn&apos;t load the matrix dates ({courseStatusError}). Close and reopen the session to try again.</p>
                ) : (
                  <p className="-mt-2 mb-3 text-[10px] font-bold uppercase opacity-60">This course isn&apos;t linked to the training matrix (Admin → Setup → Courses), so no expiry dates to show.</p>
                )
              )}
              <div className="space-y-2">
                {Object.entries(getStaffByLocation()).map(([locationName, staffList]) => (
                  <div key={locationName}>
                    <button
                      onClick={() => toggleLocationExpanded(locationName)}
                      style={{
                        backgroundColor: isDark ? '#1e293b' : '#f1f5f9',
                        borderColor: isDark ? '#334155' : '#e2e8f0',
                        color: isDark ? '#f1f5f9' : '#1e293b'
                      }}
                      className="sticky top-0 z-10 w-full p-3 border rounded-lg font-bold text-sm flex items-center justify-between hover:opacity-80 transition-all"
                    >
                      <div className="flex items-center gap-2">
                        <span>{expandedLocations.has(locationName) ? '▼' : '▶'}</span>
                        <span>{locationName}</span>
                        <span style={{ backgroundColor: '#60a5fa' }} className="text-white text-[10px] font-bold px-2 py-0.5 rounded">
                          {staffList.length}
                        </span>
                      </div>
                    </button>

                    {expandedLocations.has(locationName) && (
                      <div className="mt-2 ml-3 space-y-2 border-l-2 border-blue-500 pl-3">
                        {staffList.map(person => (
                          <label key={person.id} className="flex items-center gap-3 p-3 rounded-xl cursor-pointer border dark:border-slate-700 hover:border-blue-500 transition-all">
                            <input type="checkbox" checked={selectedIds.includes(person.id)} onChange={(e) => e.target.checked ? setSelectedIds([...selectedIds, person.id]) : setSelectedIds(selectedIds.filter(id => id !== person.id))} className="w-4 h-4 rounded" />
                            <div className="flex-1">
                              <span className="text-xs font-bold block text-black dark:text-white">{person.full_name}</span>
                              <span className="text-[9px] uppercase font-black opacity-50">📍 {person.location}</span>
                            </div>
                            {renderCourseStatus(person.id)}
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <button
                onClick={handleBooking}
                disabled={selectedIds.length === 0 || loading || (isPastEvent && !canBookPastEvents)}
                className="w-full mt-6 py-4 bg-blue-600 text-white font-black text-xs uppercase rounded-2xl disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
              >
                {loading ? (
                  <>
                    <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                    Confirming Booking...
                  </>
                ) : (
                  <>Confirm Booking ({selectedIds.length})</>
                )}
              </button>
            </>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p style={{ color: isDark ? '#cbd5e1' : '#475569' }} className="text-xs font-black uppercase">
                  Bookings: <span style={{ color: roster.length >= rosterSettings.maxAttendees ? '#ef4444' : '#10b981' }}>{roster.length}/{rosterSettings.maxAttendees}</span>
                </p>
                <div className="flex gap-2">
                  {canEditRoster && (
                    <UniformButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setShowRosterSettings(true)}
                      className="px-3"
                      title="Change the session times, limit bookings or add a roster message"
                    >
                      ⚙ Settings
                    </UniformButton>
                  )}
                  {canEditRoster && (
                    <a
                      href={`/apps/attendance-board?date=${encodeURIComponent(event.event_date)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center rounded-xl bg-emerald-600 px-3 py-2 text-xs font-black text-white transition hover:bg-emerald-700"
                      title="Open the Attendance Board for this day"
                    >
                      📋 Attendance Board
                    </a>
                  )}
                <UniformButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={handleExportRoster}
                  disabled={loading || roster.length === 0}
                  className="px-4"
                  title="Export roster as CSV"
                >
                  Export CSV
                </UniformButton>
                </div>
              </div>
              <div data-roster-list>
              {[...roster]
                .sort((a, b) => {
                  // Sort by location first, then by name
                  const locationA = a.profiles?.location || 'Unassigned';
                  const locationB = b.profiles?.location || 'Unassigned';

                  if (locationA !== locationB) {
                    return locationA.localeCompare(locationB);
                  }

                  // If same location, sort by name
                  return (a.profiles?.full_name || '').localeCompare(b.profiles?.full_name || '');
                })
                .map((row) => (
                <div key={row.id} className="p-4 bg-slate-50 dark:bg-slate-800/50 rounded-[24px] border dark:border-slate-700">
                  <div className="flex justify-between items-start mb-4">
                    <div>
                      <p className={`text-sm font-black ${row.attended_at ? 'text-emerald-500' : 'text-black dark:text-white'}`}>{row.profiles?.full_name}</p>
                      <p className="text-[9px] font-bold opacity-50 uppercase">📍 {row.profiles?.location}</p>
                    </div>
                    <div className="flex gap-2">
                      {canEditRoster && (
                        <>
                          <button
                            onClick={() => updateBooking(row.id, {
                              attended_at: row.attended_at ? null : new Date().toISOString(),
                              absence_reason: null,
                              minutes_late: null,
                              late_reason: null
                            })}
                            className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase transition-all ${row.attended_at ? 'bg-emerald-500 text-white' : 'bg-slate-200 dark:bg-slate-700 text-black dark:text-white'}`}
                          >
                            {row.attended_at ? 'Present' : 'Mark Present'}
                          </button>
                          <button onClick={() => handleRemoveStaff(row.id)} className="p-2 bg-red-600 text-white rounded-lg text-[10px] transition-all hover:bg-red-700 hover:scale-110 active:scale-95 shadow-md hover:shadow-lg duration-200">🗑️</button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Lateness Section - Only visible if Present */}
                  {canEditRoster && row.attended_at ? (
                    <div className="grid grid-cols-2 gap-3 mt-2 animate-in slide-in-from-top-2 duration-200">
                      <div className="flex flex-col gap-1">
                        <label className="text-[9px] font-black uppercase opacity-50 ml-1">Mins Late</label>
                        <input
                          type="number"
                          placeholder="0"
                          className="w-full bg-white dark:bg-slate-700 p-2 rounded-lg text-xs font-bold outline-none border dark:border-slate-600 text-black dark:text-white"
                          min={0}
                          max={1440}
                          step={1}
                          value={row.minutes_late ?? ''}
                          onChange={(e) => updateMinutesLateDraft(row.id, e.target.value)}
                          onBlur={(e) => commitMinutesLate(row.id, e.currentTarget.value)}
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <label className="text-[9px] font-black uppercase opacity-50 ml-1">Late Reason</label>
                        <select
                          className="w-full bg-white dark:bg-slate-700 p-2 rounded-lg text-xs font-bold outline-none border dark:border-slate-600 text-black dark:text-white"
                          value={row.late_reason || ''}
                          onChange={(e) => updateBooking(row.id, { late_reason: e.target.value })}
                        >
                          <option value="">Reason...</option>
                          {reasonOptions(LATE_REASONS, row.late_reason).map(r => <option key={r} value={r}>{r}</option>)}
                        </select>
                      </div>
                    </div>
                  ) : canEditRoster ? (
                    /* Absence Reason - Only visible if Not Present */
                    <div className="mt-2">
                      <select
                        className="w-full bg-red-50 dark:bg-red-900/20 p-2 rounded-lg text-xs font-bold outline-none border border-red-200 dark:border-red-900/50 text-red-600"
                        value={row.absence_reason || ''}
                        onChange={(e) => updateBooking(row.id, { absence_reason: e.target.value })}
                      >
                        <option value="">Select Absence Reason...</option>
                        {reasonOptions(ABSENCE_REASONS, row.absence_reason).map(r => <option key={r} value={r}>{r}</option>)}
                      </select>
                    </div>
                  ) : null}
                </div>
              ))}
              </div>
              <div className="flex gap-3 mt-6">
                <button onClick={onClose} className="w-full py-4 bg-slate-200 dark:bg-slate-700 text-black dark:text-white font-black text-[10px] uppercase rounded-2xl">Close</button>
              </div>
            </div>
          )}
        </div>
      </div>
      {showRosterSettings && canEditRoster && (
        <RosterSettingsModal
          eventId={event.id}
          eventDate={event.event_date}
          courseName={event.courses?.name || event.course_name || 'Training'}
          defaultCapacity={courseDefaultCapacity}
          currentCapacity={rosterSettings.maxAttendees}
          hasCapacityOverride={rosterSettings.hasCapacityOverride}
          currentMessage={rosterSettings.message}
          currentAmBreakMinutes={rosterSettings.amBreakMinutes}
          currentPmBreakMinutes={rosterSettings.pmBreakMinutes}
          currentStartTime={rosterSettings.startTime}
          currentEndTime={rosterSettings.endTime}
          bookedCount={roster.length}
          onClose={() => setShowRosterSettings(false)}
          onSaved={(settings) => {
            setRosterSettings({
              maxAttendees: settings.maxAttendees,
              hasCapacityOverride: settings.hasCapacityOverride,
              message: settings.message,
              amBreakMinutes: settings.amBreakMinutes,
              pmBreakMinutes: settings.pmBreakMinutes,
              startTime: settings.startTime,
              endTime: settings.endTime,
            });
            setShowRosterSettings(false);
            onRefresh();
          }}
        />
      )}
    </div>
  );
}
