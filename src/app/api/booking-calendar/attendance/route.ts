import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/apiAuth';

export const dynamic = 'force-dynamic';

/**
 * Save attendance on one booking (admin, scheduler = ATTENDANCE.canMark).
 * Used by the booking pop-up's Roster, the Attendance Board and the
 * Intelligence Hub reason pop-ups.
 *
 * Only these fields can be changed: attended_at, minutes_late, late_reason,
 * absence_reason. Done on the server because a browser update with a stale
 * sign-in token is blocked by RLS without an error (looked saved, wasn't).
 */

const ALLOWED = ['attended_at', 'minutes_late', 'late_reason', 'absence_reason'] as const;
type Field = (typeof ALLOWED)[number];

export async function PATCH(request: NextRequest) {
  try {
    const authz = await requireRole(['admin', 'scheduler']);
    if ('error' in authz) return authz.error;

    const body = await request.json().catch(() => ({}));
    const bookingId = typeof body?.bookingId === 'string' ? body.bookingId : '';
    const raw = body?.updates && typeof body.updates === 'object' ? body.updates as Record<string, unknown> : {};
    if (!bookingId) return NextResponse.json({ error: 'bookingId is required' }, { status: 400 });

    const updates: Partial<Record<Field, string | number | null>> = {};
    for (const key of Object.keys(raw)) {
      if (!(ALLOWED as readonly string[]).includes(key)) {
        return NextResponse.json({ error: `${key} can't be changed here.` }, { status: 400 });
      }
      const value = raw[key];
      const field = key as Field;
      if (value === null || value === '') {
        updates[field] = null;
      } else if (field === 'attended_at') {
        if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
          return NextResponse.json({ error: 'attended_at must be a date and time.' }, { status: 400 });
        }
        updates[field] = value;
      } else if (field === 'minutes_late') {
        const minutes = Number(value);
        if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) {
          return NextResponse.json({ error: 'Minutes late must be a whole number from 0 to 1440.' }, { status: 400 });
        }
        updates[field] = minutes;
      } else {
        if (typeof value !== 'string') {
          return NextResponse.json({ error: `${field} must be text.` }, { status: 400 });
        }
        updates[field] = value.slice(0, 200);
      }
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: 'Nothing to save.' }, { status: 400 });
    }

    const { data, error } = await authz.service
      .from('bookings')
      .update(updates)
      .eq('id', bookingId)
      .select('id');

    if (error) throw error;
    if (!data || data.length === 0) {
      return NextResponse.json({ error: 'That booking no longer exists. Please refresh.' }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Attendance save error:', error);
    const detail = error instanceof Error ? error.message : (error as { message?: string })?.message;
    return NextResponse.json({ error: detail || 'Failed to save attendance.' }, { status: 500 });
  }
}
