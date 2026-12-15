import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/apiAuth';
import { timeToMinutes } from '@/lib/trainingEventTime';

export const dynamic = 'force-dynamic';

/**
 * Booking pop-up → Roster → ⚙ Settings.
 *
 * GET ?eventId=  (every role that can open the pop-up) – the session's booking
 *   limit for that day, roster message, breaks and times.
 * PUT (admin, scheduler) – save them, with the room clash check when the times
 *   change. The date-specific booking limit lives in course_event_overrides
 *   (keyed by course + date); blank removes it.
 *
 * Done on the server with the service client because a browser update with a
 * stale sign-in token is blocked by RLS without an error: it looked saved but
 * nothing changed.
 */

type EventRow = {
  id: string;
  course_id: string;
  event_date: string;
  location: string | null;
  notes: string | null;
  am_break_minutes: number | null;
  pm_break_minutes: number | null;
  start_time: string | null;
  end_time: string | null;
};

const EVENT_FIELDS = 'id, course_id, event_date, location, notes, am_break_minutes, pm_break_minutes, start_time, end_time';

export async function GET(request: NextRequest) {
  try {
    const authz = await requireRole(['admin', 'scheduler', 'manager', 'staff']);
    if ('error' in authz) return authz.error;

    const eventId = request.nextUrl.searchParams.get('eventId');
    if (!eventId) return NextResponse.json({ error: 'eventId is required' }, { status: 400 });

    const { data: event, error: eventError } = await authz.service
      .from('training_events')
      .select(EVENT_FIELDS)
      .eq('id', eventId)
      .maybeSingle<EventRow>();

    if (eventError) throw eventError;
    if (!event) return NextResponse.json({ error: 'Session not found' }, { status: 404 });

    const { data: overrides, error: overrideError } = await authz.service
      .from('course_event_overrides')
      .select('max_attendees')
      .eq('course_id', event.course_id)
      .eq('event_date', event.event_date)
      .order('id', { ascending: false })
      .limit(1);

    if (overrideError) throw overrideError;

    const override = overrides?.[0]?.max_attendees;
    return NextResponse.json({
      capacityOverride: Number.isInteger(Number(override)) && override !== null ? Number(override) : null,
      notes: event.notes,
      amBreakMinutes: event.am_break_minutes,
      pmBreakMinutes: event.pm_break_minutes,
      startTime: event.start_time,
      endTime: event.end_time,
    });
  } catch (error) {
    console.error('Roster settings load error:', error);
    return NextResponse.json({ error: 'Could not load the roster settings.' }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const authz = await requireRole(['admin', 'scheduler']);
    if ('error' in authz) return authz.error;
    const service = authz.service;

    const body = await request.json().catch(() => ({}));
    const eventId = typeof body?.eventId === 'string' ? body.eventId : '';
    const bookingLimit = body?.bookingLimit === null || body?.bookingLimit === undefined || body?.bookingLimit === ''
      ? null
      : Number(body.bookingLimit);
    const message = typeof body?.message === 'string' ? body.message.trim().slice(0, 1000) : '';
    const amBreak = Number(body?.amBreakMinutes ?? 0);
    const pmBreak = Number(body?.pmBreakMinutes ?? 0);
    const startTime = typeof body?.startTime === 'string' ? body.startTime.slice(0, 5) : '';
    const endTime = typeof body?.endTime === 'string' ? body.endTime.slice(0, 5) : '';

    if (!eventId) return NextResponse.json({ error: 'eventId is required' }, { status: 400 });

    if (bookingLimit !== null && (!Number.isInteger(bookingLimit) || bookingLimit < 1)) {
      return NextResponse.json({ error: 'Booking limit must be a whole number of at least 1, or left blank to use the course default.' }, { status: 400 });
    }

    if (!Number.isInteger(amBreak) || amBreak < 0 || amBreak > 1440 || !Number.isInteger(pmBreak) || pmBreak < 0 || pmBreak > 1440) {
      return NextResponse.json({ error: 'AM and PM break allocations must be whole numbers from 0 to 1440 minutes.' }, { status: 400 });
    }

    const startMinutes = timeToMinutes(startTime);
    const endMinutes = timeToMinutes(endTime);
    if (startMinutes === null || endMinutes === null) {
      return NextResponse.json({ error: 'Please enter both a start time and a finish time.' }, { status: 400 });
    }
    if (endMinutes <= startMinutes) {
      return NextResponse.json({ error: 'The finish time must be after the start time.' }, { status: 400 });
    }
    if (amBreak + pmBreak > endMinutes - startMinutes) {
      return NextResponse.json({ error: 'The total break allocation cannot be longer than the session.' }, { status: 400 });
    }

    const { data: event, error: eventError } = await service
      .from('training_events')
      .select(EVENT_FIELDS)
      .eq('id', eventId)
      .maybeSingle<EventRow>();

    if (eventError) throw eventError;
    if (!event) return NextResponse.json({ error: 'Session not found' }, { status: 404 });

    const timesChanged =
      String(event.start_time || '').slice(0, 5) !== startTime ||
      String(event.end_time || '').slice(0, 5) !== endTime;

    // Same room clash check as Schedule Session (this session itself left out).
    if (timesChanged && event.location) {
      const { data: clashes, error: clashError } = await service
        .from('training_events')
        .select('id, start_time, end_time, courses(name)')
        .eq('event_date', event.event_date)
        .eq('location', event.location)
        .neq('id', event.id)
        .filter('start_time', 'lt', `${endTime}:00`)
        .filter('end_time', 'gt', `${startTime}:00`);

      if (clashError) throw clashError;

      if (clashes && clashes.length > 0) {
        const clash = clashes[0] as { start_time?: string | null; end_time?: string | null; courses?: { name?: string | null } | { name?: string | null }[] | null };
        const clashCourse = Array.isArray(clash.courses) ? clash.courses[0]?.name : clash.courses?.name;
        return NextResponse.json(
          { error: `Room clash: ${event.location} is already booked for ${clashCourse || 'another session'} (${String(clash.start_time || '').slice(0, 5)} - ${String(clash.end_time || '').slice(0, 5)}) that day. Choose different times.` },
          { status: 409 }
        );
      }
    }

    // Date-specific booking limit (course + date).
    const { data: overrides, error: overrideLookupError } = await service
      .from('course_event_overrides')
      .select('id')
      .eq('course_id', event.course_id)
      .eq('event_date', event.event_date)
      .order('id', { ascending: false })
      .limit(1);
    if (overrideLookupError) throw overrideLookupError;

    const existingOverride = overrides?.[0];
    if (bookingLimit === null) {
      if (existingOverride?.id) {
        const { error } = await service.from('course_event_overrides').delete().eq('id', existingOverride.id);
        if (error) throw error;
      }
    } else if (existingOverride?.id) {
      const { error } = await service.from('course_event_overrides').update({ max_attendees: bookingLimit }).eq('id', existingOverride.id);
      if (error) throw error;
    } else {
      const { error } = await service.from('course_event_overrides').insert([{
        course_id: event.course_id,
        event_date: event.event_date,
        max_attendees: bookingLimit,
        reason: 'Set from booking roster',
      }]);
      if (error) throw error;
    }

    const { data: updated, error: updateError } = await service
      .from('training_events')
      .update({
        notes: message || null,
        am_break_minutes: amBreak,
        pm_break_minutes: pmBreak,
        start_time: `${startTime}:00`,
        end_time: `${endTime}:00`,
      })
      .eq('id', event.id)
      .select('id');

    if (updateError) throw updateError;
    if (!updated || updated.length === 0) {
      return NextResponse.json({ error: 'The session could not be updated. Please refresh and try again.' }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      capacityOverride: bookingLimit,
      message,
      amBreakMinutes: amBreak,
      pmBreakMinutes: pmBreak,
      startTime: `${startTime}:00`,
      endTime: `${endTime}:00`,
    });
  } catch (error) {
    console.error('Roster settings save error:', error);
    const detail = error instanceof Error ? error.message : (error as { message?: string })?.message;
    return NextResponse.json({ error: detail || 'Unable to save roster settings.' }, { status: 500 });
  }
}
