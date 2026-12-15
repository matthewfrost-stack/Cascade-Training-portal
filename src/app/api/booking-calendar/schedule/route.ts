import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/apiAuth';
import { timeToMinutes } from '@/lib/trainingEventTime';

export const dynamic = 'force-dynamic';

/**
 * Booking Calendar → Schedule Session (admin, scheduler).
 *
 * GET  – the Course and Room lists for the pop-up.
 * POST – create the session (Team Teach Level 2 also books the next day),
 *        refusing it if the room is already in use at those times.
 *
 * Done on the server with the service client because the browser's own
 * Supabase session can be missing or stale, and then RLS quietly returns
 * no rows: schedulers saw empty Course and Room lists.
 */

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function nextDate(dateValue: string): string {
  const base = new Date(`${dateValue}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + 1);
  return base.toISOString().split('T')[0];
}

export async function GET() {
  try {
    const authz = await requireRole(['admin', 'scheduler']);
    if ('error' in authz) return authz.error;

    const [coursesRes, venuesRes] = await Promise.all([
      authz.service.from('courses').select('id, name').order('name'),
      authz.service.from('venues').select('id, name').order('name'),
    ]);

    if (coursesRes.error || venuesRes.error) {
      console.error('Schedule options error:', coursesRes.error || venuesRes.error);
      return NextResponse.json({ error: 'Could not load the course and room lists.' }, { status: 500 });
    }

    return NextResponse.json({ courses: coursesRes.data || [], venues: venuesRes.data || [] });
  } catch (error) {
    console.error('Schedule options error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const authz = await requireRole(['admin', 'scheduler']);
    if ('error' in authz) return authz.error;

    const body = await request.json().catch(() => ({}));
    const courseId = typeof body?.course_id === 'string' ? body.course_id : '';
    const location = typeof body?.location === 'string' ? body.location.trim() : '';
    const eventDate = body?.event_date;
    const startTime = typeof body?.start_time === 'string' ? body.start_time.slice(0, 5) : '';
    const endTime = typeof body?.end_time === 'string' ? body.end_time.slice(0, 5) : '';
    const amBreak = Number(body?.am_break_minutes ?? 0);
    const pmBreak = Number(body?.pm_break_minutes ?? 0);
    const notes = typeof body?.notes === 'string' ? body.notes.trim() : '';

    if (!courseId || !location || !isIsoDate(eventDate)) {
      return NextResponse.json({ error: 'Please choose a course, a room and a date.' }, { status: 400 });
    }

    const startMinutes = timeToMinutes(startTime);
    const endMinutes = timeToMinutes(endTime);
    if (startMinutes === null || endMinutes === null || endMinutes <= startMinutes) {
      return NextResponse.json({ error: 'The finish time must be after the start time.' }, { status: 400 });
    }

    if (!Number.isInteger(amBreak) || !Number.isInteger(pmBreak) || amBreak < 0 || pmBreak < 0) {
      return NextResponse.json({ error: 'AM and PM break allocations must be whole numbers of minutes.' }, { status: 400 });
    }

    if (amBreak + pmBreak > endMinutes - startMinutes) {
      return NextResponse.json({ error: 'The total AM and PM breaks cannot be longer than the scheduled session.' }, { status: 400 });
    }

    const service = authz.service;

    const { data: course, error: courseError } = await service
      .from('courses')
      .select('id, name')
      .eq('id', courseId)
      .maybeSingle();
    if (courseError || !course) {
      return NextResponse.json({ error: 'That course could not be found. Please refresh and try again.' }, { status: 400 });
    }

    const isTeamTeachLevel2 = String(course.name || '').trim().toLowerCase() === 'team teach level 2';
    const eventDates = isTeamTeachLevel2 ? [eventDate, nextDate(eventDate)] : [eventDate];

    for (const date of eventDates) {
      const { data: clashes, error: clashError } = await service
        .from('training_events')
        .select('id, courses(name)')
        .eq('event_date', date)
        .eq('location', location)
        .filter('start_time', 'lt', `${endTime}:00`)
        .filter('end_time', 'gt', `${startTime}:00`);

      if (clashError) throw clashError;

      if (clashes && clashes.length > 0) {
        const clash = clashes[0] as { courses?: { name?: string | null } | { name?: string | null }[] | null };
        const clashCourse = Array.isArray(clash.courses) ? clash.courses[0]?.name : clash.courses?.name;
        const shown = new Date(`${date}T00:00:00`).toLocaleDateString('en-GB');
        return NextResponse.json(
          { error: `⚠️ VENUE CONFLICT (${shown}): This room is already booked for ${clashCourse || 'another session'}` },
          { status: 409 }
        );
      }
    }

    const rows = eventDates.map((date) => ({
      course_id: courseId,
      location,
      event_date: date,
      start_time: `${startTime}:00`,
      end_time: `${endTime}:00`,
      am_break_minutes: amBreak,
      pm_break_minutes: pmBreak,
      notes: notes || null,
    }));

    const { data: inserted, error: insertError } = await service
      .from('training_events')
      .insert(rows)
      .select('id');

    if (insertError || !inserted || inserted.length === 0) {
      console.error('Schedule insert error:', insertError);
      return NextResponse.json({ error: insertError?.message || 'Failed to create event' }, { status: 500 });
    }

    return NextResponse.json({ success: true, ids: inserted.map((row) => row.id) });
  } catch (error) {
    console.error('Schedule create error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
