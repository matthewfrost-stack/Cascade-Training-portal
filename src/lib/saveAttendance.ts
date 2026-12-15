import { supabase } from '@/lib/supabase';

export type AttendanceUpdates = {
  attended_at?: string | null;
  minutes_late?: number | null;
  late_reason?: string | null;
  absence_reason?: string | null;
};

/**
 * Save attendance on a booking through the server (/api/booking-calendar/attendance).
 * Returns null when saved, or the error message to show.
 */
export async function saveAttendance(bookingId: string, updates: AttendanceUpdates): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    const response = await fetch('/api/booking-calendar/attendance', {
      method: 'PATCH',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ bookingId, updates }),
    });
    if (response.ok) return null;
    const result: { error?: string } = await response.json().catch(() => ({}));
    return result?.error || `Failed to save attendance. (${response.status})`;
  } catch (error) {
    return error instanceof Error ? error.message : 'Failed to save attendance.';
  }
}
