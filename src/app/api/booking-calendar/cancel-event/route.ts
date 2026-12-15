import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/apiAuth';
import { getEmailSendOptionsFromHeaders, sendBookingCancellationEmail } from '@/lib/email';

export const dynamic = 'force-dynamic';

/**
 * Booking pop-up → ❌ Cancel Event (admin, scheduler).
 *
 * Order matters: the session and its bookings are removed FIRST, and the
 * "booking cancelled" emails go out only once that has really happened.
 * (It used to email first and then delete from the browser, where an
 * out-of-date sign-in could block the delete without an error: people were
 * told it was cancelled while it stayed on the calendar.)
 *
 * A copy of the session and its bookings is kept in deleted_items
 * (entity_type 'training_event') so it can be put back by hand if cancelled
 * by mistake. That copy is best-effort and never blocks the cancel.
 */

type BookingRow = {
  id: string;
  profile_id: string | null;
  profiles: { email?: string | null; full_name?: string | null } | { email?: string | null; full_name?: string | null }[] | null;
  [key: string]: unknown;
};

export async function POST(request: NextRequest) {
  try {
    const authz = await requireRole(['admin', 'scheduler']);
    if ('error' in authz) return authz.error;
    const service = authz.service;

    const body = await request.json().catch(() => ({}));
    const eventId = typeof body?.eventId === 'string' ? body.eventId : '';
    if (!eventId) return NextResponse.json({ error: 'eventId is required' }, { status: 400 });

    const { data: event, error: eventError } = await service
      .from('training_events')
      .select('*, courses(name)')
      .eq('id', eventId)
      .maybeSingle();

    if (eventError) throw eventError;
    if (!event) return NextResponse.json({ error: 'This session has already been removed.' }, { status: 404 });

    const { data: bookingRows, error: bookingsError } = await service
      .from('bookings')
      .select('*, profiles:profile_id(email, full_name)')
      .eq('event_id', eventId);

    if (bookingsError) throw bookingsError;
    const bookings = (bookingRows || []) as BookingRow[];

    // Keep a copy (best-effort).
    try {
      const { error: archiveError } = await service.from('deleted_items').insert([{
        entity_type: 'training_event',
        entity_id: String(event.id),
        location_id: null,
        snapshot: {
          event,
          bookings: bookings.map(({ profiles: _profiles, ...rest }) => rest),
          reason: 'Cancelled from the booking roster',
        },
        deleted_by: authz.userId,
      }]);
      if (archiveError) console.warn('Cancel event: could not keep a copy in deleted_items:', archiveError.message);
    } catch (archiveError) {
      console.warn('Cancel event: could not keep a copy in deleted_items:', archiveError);
    }

    const { error: deleteBookingsError } = await service.from('bookings').delete().eq('event_id', eventId);
    if (deleteBookingsError) throw deleteBookingsError;

    const { data: deletedEvents, error: deleteEventError } = await service
      .from('training_events')
      .delete()
      .eq('id', eventId)
      .select('id');

    if (deleteEventError) throw deleteEventError;
    if (!deletedEvents || deletedEvents.length === 0) {
      return NextResponse.json({ error: 'The session could not be removed, so no one has been emailed. Please refresh and try again.' }, { status: 500 });
    }

    // Now it's really gone: tell the people who were booked.
    const emailOptions = getEmailSendOptionsFromHeaders(
      request.headers.get('x-email-test-mode'),
      request.headers.get('x-test-email-address')
    );
    const courseRel = (event as { courses?: { name?: string | null } | { name?: string | null }[] | null }).courses;
    const courseName = (Array.isArray(courseRel) ? courseRel[0]?.name : courseRel?.name) || 'Unknown Course';

    let emailed = 0;
    let notEmailed = 0;
    await Promise.allSettled(
      bookings.map(async (booking) => {
        const person = Array.isArray(booking.profiles) ? booking.profiles[0] : booking.profiles;
        if (!person?.email) {
          notEmailed += 1;
          return;
        }
        try {
          const sent = await sendBookingCancellationEmail(
            person.email,
            person.full_name || 'Staff Member',
            courseName,
            String(event.event_date),
            'This event has been cancelled',
            emailOptions
          );
          if (sent) emailed += 1;
          else notEmailed += 1;
        } catch (emailError) {
          notEmailed += 1;
          console.error('Cancel event: cancellation email failed:', emailError);
        }
      })
    );

    return NextResponse.json({ success: true, removedBookings: bookings.length, emailed, notEmailed });
  } catch (error) {
    console.error('Cancel event error:', error);
    const detail = error instanceof Error ? error.message : (error as { message?: string })?.message;
    return NextResponse.json({ error: detail || 'Could not cancel the session.' }, { status: 500 });
  }
}
