import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient, getScopedLocationIds, requireRole } from '@/lib/apiAuth';
import { canonicalCourseName, fetchAll, ukToday } from '@/lib/compliance';

export const dynamic = 'force-dynamic';

/**
 * Booking Calendar → Add Staff: where each person stands on this session's
 * course, judged the way the Training Matrix colours the cell.
 *
 * Which matrix column(s) the session counts for:
 *   1. the links set in Admin → Setup → Courses (`course_matrix_links`), else
 *   2. the matrix course with the same name.
 * "X" and "X (Careskills)" are one column, as everywhere else.
 *
 * Each person is judged only on the linked columns their own home's matrix has
 * (so Felix sees Ground Holds + Weapons, other homes see Advanced Modules).
 * One part per column:
 *   tone 'green'  – in date, or a one-off course that has been completed
 *   tone 'amber'  – expires within 2 months (the matrix's amber)
 *   tone 'red'    – expired, or completed with no expiry date
 *   tone 'text'   – no date: Allocated / Not Yet Due / N/A / Missing
 * If none of their homes has the column: 'Not on their matrix'.
 * Refresher sessions (course name contains "Refresher") only renew a course
 * that is still in date, so red and Missing get note 'Needs full course'.
 * If someone has records at more than one home, the latest completion wins.
 *
 * Read with the service client: the browser cannot read staff_training_matrix (RLS).
 */

type Tone = 'green' | 'amber' | 'red' | 'text';
type Part = {
  column: string;          // short column name, shown when there is more than one
  tone: Tone;
  label: string;
  expiry?: string | null;  // YYYY-MM-DD
  oneOff?: boolean;
  allocated?: boolean;
  note?: string;           // e.g. 'Needs full course' on a refresher session
  rank: number;
};
export type CourseStatus = {
  parts: Part[];
  rank: number;            // most urgent part (lower = more urgent)
  expiry?: string | null;  // expiry of the most urgent part, for ordering
  notOnMatrix?: boolean;
};

type MatrixRow = { staff_id: string; course_id: string; completion_date: string | null; expiry_date: string | null; status: string | null };
type CourseRow = { id: string; name: string | null; expiry_months: number | null; never_expires: boolean | null };
type Column = { key: string; name: string; ids: string[]; oneOff: boolean };

const RANK = { red: 0, amber: 1, missing: 2, allocated: 3, notYetDue: 4, green: 5, na: 6, notOnMatrix: 7 } as const;

const isAllocated = (status: string | null) => status === 'allocated' || status === 'booked' || status === 'awaiting';
const isOneOff = (c: CourseRow) => Boolean(c.never_expires || !c.expiry_months || c.expiry_months === 9999);
const tidy = (name: string | null) => (name || '').replace(/\s+\(Careskills\)\s*$/i, '').replace(/\s+/g, ' ').trim();

function addMonths(isoDate: string, months: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

/** "Norfolk Steps - Up" + "Norfolk Steps - Advance" → "Up", "Advance". */
function shortNames(names: string[]): string[] {
  if (names.length < 2) return names;
  const words = names.map((n) => n.split(' '));
  let common = 0;
  while (words.every((w) => w.length > common + 1 && w[common].toLowerCase() === words[0][common].toLowerCase())) common++;
  return words.map((w) => w.slice(common).join(' ').replace(/^[-–:\s]+/, '') || w.join(' '));
}

function judge(rows: MatrixRow[], column: Column, today: string, amberUntil: string): Omit<Part, 'column'> {
  const allocated = rows.some((row) => isAllocated(row.status));
  const dated = rows
    .filter((row) => row.completion_date && row.status !== 'na' && row.status !== 'not_yet_due')
    .sort((a, b) => (b.completion_date || '').localeCompare(a.completion_date || ''))[0];

  if (dated) {
    const expiry = dated.expiry_date;
    if (column.oneOff) return { tone: 'green', label: 'One-Off', expiry, oneOff: true, allocated, rank: RANK.green };
    if (!expiry) return { tone: 'red', label: 'No expiry date', expiry, allocated, rank: RANK.red };
    if (expiry < today) return { tone: 'red', label: 'Expired', expiry, allocated, rank: RANK.red };
    if (expiry < amberUntil) return { tone: 'amber', label: 'Expiring', expiry, allocated, rank: RANK.amber };
    return { tone: 'green', label: 'In date', expiry, allocated, rank: RANK.green };
  }
  if (allocated) {
    const expiry = rows.find((row) => isAllocated(row.status) && row.expiry_date)?.expiry_date || null;
    return { tone: 'text', label: 'Allocated', expiry, allocated: true, rank: RANK.allocated };
  }
  if (rows.some((row) => row.status === 'not_yet_due')) return { tone: 'text', label: 'Not Yet Due', rank: RANK.notYetDue };
  if (rows.some((row) => row.status === 'na')) return { tone: 'text', label: 'N/A', rank: RANK.na };
  return { tone: 'text', label: 'Missing', rank: RANK.missing };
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
      .select('id, course_id, courses(name)')
      .eq('id', eventId)
      .maybeSingle();
    if (eventError) throw new Error(eventError.message);
    if (!event) return NextResponse.json({ error: 'Session not found' }, { status: 404 });

    const eventCourse = Array.isArray(event.courses) ? event.courses[0] : event.courses;
    const isRefresher = /refresher/i.test(eventCourse?.name || '');
    const allCourses = await fetchAll<CourseRow>((from, to) =>
      service.from('training_courses').select('id, name, expiry_months, never_expires').range(from, to));

    // 1. Links set in Admin → Setup → Courses (table may not exist before the SQL is run).
    let linkedIds: string[] = [];
    if (event.course_id) {
      const { data: links, error: linkError } = await service
        .from('course_matrix_links')
        .select('training_course_id')
        .eq('course_id', event.course_id);
      if (!linkError) linkedIds = (links || []).map((l) => l.training_course_id);
      else console.warn('course_matrix_links not readable, falling back to names:', linkError.message);
    }
    // 2. Otherwise the matrix course with the same name.
    const keys = linkedIds.length > 0
      ? Array.from(new Set(allCourses.filter((c) => linkedIds.includes(c.id)).map((c) => canonicalCourseName(c.name))))
      : [canonicalCourseName(eventCourse?.name)].filter(Boolean);

    const columns: Column[] = [];
    for (const key of keys) {
      const group = allCourses.filter((c) => canonicalCourseName(c.name) === key);
      if (group.length === 0) continue;
      const main = group.find((c) => linkedIds.includes(c.id)) || group.find((c) => !/\(careskills\)/i.test(c.name || '')) || group[0];
      columns.push({ key, name: tidy(main.name), ids: group.map((c) => c.id), oneOff: isOneOff(main) });
    }
    // Course isn't on any matrix (e.g. a one-off session): nothing to show.
    if (columns.length === 0) return NextResponse.json({ statuses: {}, onMatrix: false });
    columns.sort((a, b) => a.name.localeCompare(b.name));
    const shorts = shortNames(columns.map((c) => c.name));
    const allIds = columns.flatMap((c) => c.ids);
    const columnOfId = new Map<string, Column>();
    columns.forEach((c) => c.ids.forEach((id) => columnOfId.set(id, c)));

    // Which homes have which of these columns on their matrix.
    const homeLinks = await fetchAll<{ location_id: string; training_course_id: string }>((from, to) =>
      service.from('location_training_courses').select('location_id, training_course_id').in('training_course_id', allIds).range(from, to));
    const columnsAtHome = new Map<string, Set<string>>();
    for (const link of homeLinks) {
      const column = columnOfId.get(link.training_course_id);
      if (!column) continue;
      const set = columnsAtHome.get(link.location_id) || new Set<string>();
      set.add(column.key);
      columnsAtHome.set(link.location_id, set);
    }

    // People and their homes (managers/schedulers: only their own homes).
    const scoped = await getScopedLocationIds(authz.userId, authz.role, service);
    if (!scoped.all && scoped.ids.length === 0) return NextResponse.json({ statuses: {}, onMatrix: true });
    const staffLinks = await fetchAll<{ staff_id: string; location_id: string }>((from, to) => {
      const query = service.from('staff_locations').select('staff_id, location_id');
      return (scoped.all ? query : query.in('location_id', scoped.ids)).range(from, to);
    });
    const homesOf = new Map<string, string[]>();
    for (const link of staffLinks) {
      if (!link.staff_id) continue;
      homesOf.set(link.staff_id, [...(homesOf.get(link.staff_id) || []), link.location_id]);
    }

    const rows = await fetchAll<MatrixRow>((from, to) =>
      service
        .from('staff_training_matrix')
        .select('staff_id, course_id, completion_date, expiry_date, status')
        .in('course_id', allIds)
        .range(from, to));
    const rowsOf = new Map<string, MatrixRow[]>();
    for (const row of rows) {
      if (!row.staff_id || (!scoped.all && !homesOf.has(row.staff_id))) continue;
      rowsOf.set(row.staff_id, [...(rowsOf.get(row.staff_id) || []), row]);
    }

    const today = ukToday();
    const amberUntil = addMonths(today, 2);
    const statuses: Record<string, CourseStatus> = {};
    const people = new Set<string>([...homesOf.keys(), ...rowsOf.keys()]);

    for (const staffId of people) {
      const homes = homesOf.get(staffId) || [];
      // No home on record: judge on every column rather than hide them.
      const applicable = homes.length === 0
        ? columns
        : columns.filter((c) => homes.some((h) => columnsAtHome.get(h)?.has(c.key)));
      if (applicable.length === 0) {
        statuses[staffId] = { parts: [], rank: RANK.notOnMatrix, notOnMatrix: true };
        continue;
      }
      const mine = rowsOf.get(staffId) || [];
      const parts: Part[] = applicable.map((column) => {
        const part: Part = {
          column: shorts[columns.indexOf(column)],
          ...judge(mine.filter((row) => column.ids.includes(row.course_id)), column, today, amberUntil),
        };
        if (isRefresher && (part.tone === 'red' || part.label === 'Missing')) part.note = 'Needs full course';
        return part;
      });
      const urgent = parts.reduce((a, b) => (b.rank < a.rank || (b.rank === a.rank && (b.expiry || '9') < (a.expiry || '9')) ? b : a));
      statuses[staffId] = { parts, rank: urgent.rank, expiry: urgent.expiry };
    }

    return NextResponse.json({
      statuses,
      onMatrix: true,
      multiColumn: columns.length > 1,
      refresher: isRefresher,
      columns: columns.map((c) => c.name),
    });
  } catch (error) {
    console.error('course-status error:', error);
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Failed to load course status' }, { status: 500 });
  }
}
