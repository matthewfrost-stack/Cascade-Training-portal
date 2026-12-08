import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient, requireRole } from '@/lib/apiAuth';
import { canonicalCourseName, fetchAll } from '@/lib/compliance';

export const dynamic = 'force-dynamic';

/**
 * Admin → Setup → Courses: which Training Matrix column(s) each Booking
 * Calendar course counts for (`course_matrix_links`).
 *   GET → { links: { [courseId]: trainingCourseId[] }, matrixCourses: [{ id, name, homes }], ready }
 *   PUT { courseId, trainingCourseIds } → replaces that course's links
 * Admins only. `ready` is false until the SQL migration has been run.
 */

type CourseRow = { id: string; name: string | null };

const tidy = (name: string | null) => (name || '').replace(/\s+/g, ' ').trim();

export async function GET() {
  try {
    const authz = await requireRole(['admin']);
    if ('error' in authz) return authz.error;
    const service = createServiceClient();

    const [allCourses, homeLinks] = await Promise.all([
      fetchAll<CourseRow>((from, to) => service.from('training_courses').select('id, name').range(from, to)),
      fetchAll<{ location_id: string; training_course_id: string }>((from, to) =>
        service.from('location_training_courses').select('location_id, training_course_id').range(from, to)),
    ]);

    // Homes per course, counting "X (Careskills)" with "X".
    const homesByKey = new Map<string, Set<string>>();
    const keyOf = new Map(allCourses.map((c) => [c.id, canonicalCourseName(c.name)]));
    for (const link of homeLinks) {
      const key = keyOf.get(link.training_course_id);
      if (!key) continue;
      const set = homesByKey.get(key) || new Set<string>();
      set.add(link.location_id);
      homesByKey.set(key, set);
    }

    // One entry per column: the non-Careskills copy where there is one.
    const byKey = new Map<string, CourseRow>();
    for (const course of allCourses) {
      const key = canonicalCourseName(course.name);
      if (!key) continue;
      const existing = byKey.get(key);
      if (!existing || (/\(careskills\)/i.test(existing.name || '') && !/\(careskills\)/i.test(course.name || ''))) byKey.set(key, course);
    }
    const matrixCourses = Array.from(byKey.entries())
      .map(([key, c]) => ({ id: c.id, name: tidy(c.name), homes: homesByKey.get(key)?.size || 0 }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const { data: rows, error } = await service.from('course_matrix_links').select('course_id, training_course_id');
    const links: Record<string, string[]> = {};
    for (const row of rows || []) (links[row.course_id] ||= []).push(row.training_course_id);

    return NextResponse.json({ links, matrixCourses, ready: !error });
  } catch (error) {
    console.error('matrix-links GET error:', error);
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Failed to load matrix links' }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const authz = await requireRole(['admin']);
    if ('error' in authz) return authz.error;

    const body = await request.json().catch(() => null);
    const courseId = typeof body?.courseId === 'string' ? body.courseId : '';
    const ids: string[] = Array.isArray(body?.trainingCourseIds)
      ? Array.from(new Set((body.trainingCourseIds as unknown[]).filter((v): v is string => typeof v === 'string')))
      : [];
    if (!courseId) return NextResponse.json({ error: 'courseId is required' }, { status: 400 });

    const service = createServiceClient();
    const { error: deleteError } = await service.from('course_matrix_links').delete().eq('course_id', courseId);
    if (deleteError) {
      const missing = /course_matrix_links/.test(deleteError.message || '');
      return NextResponse.json(
        { error: missing ? 'The database has not been updated yet. Run migration 20261208120000_course_matrix_links.sql in the Supabase SQL Editor.' : deleteError.message },
        { status: missing ? 409 : 500 }
      );
    }
    if (ids.length > 0) {
      const { error: insertError } = await service
        .from('course_matrix_links')
        .insert(ids.map((training_course_id) => ({ course_id: courseId, training_course_id })));
      if (insertError) throw new Error(insertError.message);
    }
    return NextResponse.json({ ok: true, trainingCourseIds: ids });
  } catch (error) {
    console.error('matrix-links PUT error:', error);
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Failed to save matrix links' }, { status: 500 });
  }
}
