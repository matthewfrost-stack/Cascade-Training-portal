import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient, getScopedLocationIds, requireRole } from '@/lib/apiAuth';
import { canonicalCourseName, fetchAll, ukToday } from '@/lib/compliance';

export const dynamic = 'force-dynamic';

/**
 * Booking Calendar → Add Staff: where each person stands on this session's
 * course, judged the way the Training Matrix colours the cell.
 *
 *   tone 'green'  – in date, or a one-off course that has been completed
 *   tone 'amber'  – expires within 2 months (the matrix's amber)
 *   tone 'red'    – expired, or completed with no expiry date
 *   tone 'text'   – no date: the matrix's words (Allocated / Not Yet Due / N/A / Missing)
 *
 * Calendar events use the `courses` table; the matrix uses `training_courses`.
 * They are matched by name, with "X" and "X (Careskills)" counted as one course,
 * the same as the matrix and the compliance report. If someone has records at
 * more than one home, the latest completion date wins.
 *
 * Read with the service client: the browser cannot read staff_training_matrix (RLS).
 */

type Tone = 'green' | 'amber' | 'red' | 'text';
export type CourseStatus = {
  tone: Tone;
  label: string;          // e.g. 'Missing', 'Allocated', 'In date'
  expiry?: string | null; // YYYY-MM-DD
  completion?: string | null;
  oneOff?: boolean;
  allocated?: boolean;    // also allocated on the matrix
  rank: number;           // urgency: lower = more urgent
};

type MatrixRow = { staff_id: string; course_id: string; completion_date: string | null; expiry_date: string | null; status: string | null };
type CourseRow = { id: string; name: string | null; expiry_months: number | null; never_expires: boolean | null };

const isAllocated = (status: string | null) => status === 'allocated' || status === 'booked' || status === 'awaiting';

function addMonths(isoDate: string, months: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

export async function GET(request: NextRequest) {
  try {
    const authz = await requireRole(['admin', 'scheduler', 'manager']);
    if ('error' in authz) return authz.error;

    const eventId = request.nextUrl.searchParams.get('eventId')?.trim();
    if (!eventId) return NextResponse.json({ error: 'eventId is required' }, { status: 400 });

    const service = createServiceClient();

    const { data: event, error: eventError } = await service
      .from('training_events')
      .select('id, courses(name)')
      .eq('id', eventId)
      .maybeSingle();
    if (eventError) throw new Error(eventError.message);
    if (!event) return NextResponse.json({ error: 'Session not found' }, { status: 404 });

    const eventCourse = Array.isArray(event.courses) ? event.courses[0] : event.courses;
    const courseKey = canonicalCourseName(eventCourse?.name);
    if (!courseKey) return NextResponse.json({ statuses: {}, onMatrix: false });

    const allCourses = await fetchAll<CourseRow>((from, to) =>
      service.from('training_courses').select('id, name, expiry_months, never_expires').range(from, to));
    const matching = allCourses.filter((course) => canonicalCourseName(course.name) === courseKey);
    const matchingIds = matching.map((course) => course.id);
    // Course isn't on any matrix (e.g. a one-off session): nothing to show.
    if (matchingIds.length === 0) return NextResponse.json({ statuses: {}, onMatrix: false });

    // One-off if every matrix copy of the course is one-off (the matrix's rule).
    const oneOff = matching.every((c) => c.never_expires || !c.expiry_months || c.expiry_months === 9999);

    const rows = await fetchAll<MatrixRow>((from, to) =>
      service
        .from('staff_training_matrix')
        .select('staff_id, course_id, completion_date, expiry_date, status')
        .in('course_id', matchingIds)
        .range(from, to));

    // Managers and schedulers only see people at their own homes.
    let allowedStaff: Set<string> | null = null;
    const scoped = await getScopedLocationIds(authz.userId, authz.role, service);
    if (!scoped.all) {
      if (scoped.ids.length === 0) return NextResponse.json({ statuses: {}, onMatrix: true });
      const links = await fetchAll<{ staff_id: string }>((from, to) =>
        service.from('staff_locations').select('staff_id').in('location_id', scoped.ids).range(from, to));
      allowedStaff = new Set(links.map((link) => link.staff_id));
    }

    const byStaff = new Map<string, MatrixRow[]>();
    for (const row of rows) {
      if (!row.staff_id || (allowedStaff && !allowedStaff.has(row.staff_id))) continue;
      const list = byStaff.get(row.staff_id) || [];
      list.push(row);
      byStaff.set(row.staff_id, list);
    }

    const today = ukToday();
    const amberUntil = addMonths(today, 2);
    const statuses: Record<string, CourseStatus> = {};

    for (const [staffId, list] of byStaff) {
      const allocated = list.some((row) => isAllocated(row.status));
      const dated = list
        .filter((row) => row.completion_date && row.status !== 'na' && row.status !== 'not_yet_due')
        .sort((a, b) => (b.completion_date || '').localeCompare(a.completion_date || ''))[0];

      if (dated) {
        const expiry = dated.expiry_date;
        let tone: Tone;
        let label: string;
        if (oneOff) { tone = 'green'; label = 'One-Off'; }
        else if (!expiry) { tone = 'red'; label = 'No expiry date'; }
        else if (expiry < today) { tone = 'red'; label = 'Expired'; }
        else if (expiry < amberUntil) { tone = 'amber'; label = 'Expiring'; }
        else { tone = 'green'; label = 'In date'; }
        const rank = tone === 'red' ? 0 : tone === 'amber' ? 1 : 5;
        statuses[staffId] = { tone, label, expiry, completion: dated.completion_date, oneOff, allocated, rank };
        continue;
      }

      // No date: show what the matrix cell says.
      if (allocated) {
        const expiry = list.find((row) => isAllocated(row.status) && row.expiry_date)?.expiry_date || null;
        statuses[staffId] = { tone: 'text', label: 'Allocated', expiry, allocated: true, rank: 3 };
      } else if (list.some((row) => row.status === 'not_yet_due')) {
        statuses[staffId] = { tone: 'text', label: 'Not Yet Due', rank: 4 };
      } else if (list.some((row) => row.status === 'na')) {
        statuses[staffId] = { tone: 'text', label: 'N/A', rank: 6 };
      }
      // Anything else falls through to 'Missing' on the page (no record at all).
    }

    return NextResponse.json({ statuses, oneOff, onMatrix: true });
  } catch (error) {
    console.error('course-status error:', error);
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Failed to load course status' }, { status: 500 });
  }
}
