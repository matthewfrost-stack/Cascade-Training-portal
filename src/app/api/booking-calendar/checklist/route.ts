import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/apiAuth';

export const dynamic = 'force-dynamic';

/**
 * Booking pop-up → 📋 Checklist (admin, scheduler).
 * `sessionId` is the training_events id (the checklist tables call it booking_id).
 *
 * GET  ?sessionId= – the session's checklist, created or brought into line with
 *      Admin's checklist template (new items added, order matched), plus what
 *      has been ticked and the invoice number.
 * POST { sessionId, itemId, action: 'complete' | 'uncomplete' | 'invoice', value? }
 *      – tick, untick, or save the invoice number. Who ticked it comes from the
 *      signed-in user on the server.
 *
 * Done on the server because the browser's own reads and writes can come back
 * empty or be dropped when its sign-in token is out of date.
 */

type TemplateItem = { id: string; item_name: string; item_order: number | null; is_invoice_number: boolean | null };
type ChecklistItem = { id: string; booking_id: string; item_name: string; item_order: number };

export async function GET(request: NextRequest) {
  try {
    const authz = await requireRole(['admin', 'scheduler']);
    if ('error' in authz) return authz.error;
    const service = authz.service;

    const sessionId = request.nextUrl.searchParams.get('sessionId');
    if (!sessionId) return NextResponse.json({ error: 'sessionId is required' }, { status: 400 });

    const { data: templateRaw, error: templateError } = await service
      .from('booking_checklist_template_items')
      .select('id, item_name, item_order, is_active, is_invoice_number')
      .eq('is_active', true)
      .order('item_order');
    if (templateError) throw templateError;

    const template = ((templateRaw || []) as TemplateItem[]).filter((t) => t.item_name);
    if (template.length === 0) {
      return NextResponse.json({ error: 'Checklist template is empty. Add items in Admin → Checklist Template.' }, { status: 400 });
    }
    const templateNames = template.map((t) => t.item_name);
    const orderByName = new Map(template.map((t) => [t.item_name, typeof t.item_order === 'number' ? t.item_order : 0]));
    const invoiceNames = template.filter((t) => t.is_invoice_number).map((t) => t.item_name);

    const { data: existingRaw, error: existingError } = await service
      .from('booking_checklists')
      .select('*')
      .eq('booking_id', sessionId);
    if (existingError) throw existingError;
    const existing = (existingRaw || []) as ChecklistItem[];

    // Add any template items this session doesn't have yet.
    const have = new Set(existing.map((i) => i.item_name));
    const missing = template.filter((t) => !have.has(t.item_name));
    if (missing.length > 0) {
      const { error: insertError } = await service.from('booking_checklists').insert(
        missing.map((t) => ({ booking_id: sessionId, item_name: t.item_name, item_order: orderByName.get(t.item_name) ?? 0 }))
      );
      if (insertError) throw insertError;
    }

    // Keep the order in step with the template.
    for (const row of existing) {
      const desired = orderByName.get(row.item_name);
      if (typeof desired === 'number' && row.item_order !== desired) {
        const { error: orderError } = await service.from('booking_checklists').update({ item_order: desired }).eq('id', row.id);
        if (orderError) throw orderError;
      }
    }

    const { data: items, error: itemsError } = await service
      .from('booking_checklists')
      .select('*')
      .eq('booking_id', sessionId)
      .in('item_name', templateNames)
      .order('item_order');
    if (itemsError) throw itemsError;

    const { data: completions, error: completionsError } = await service
      .from('checklist_completions')
      .select('*')
      .eq('booking_id', sessionId);
    if (completionsError) throw completionsError;

    return NextResponse.json({
      items: items || [],
      completions: completions || [],
      invoiceItemNames: invoiceNames.length > 0 ? invoiceNames : ['Invoice Number'],
    });
  } catch (error) {
    console.error('Checklist load error:', error);
    const detail = error instanceof Error ? error.message : (error as { message?: string })?.message;
    return NextResponse.json({ error: detail || 'Could not load the checklist.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const authz = await requireRole(['admin', 'scheduler']);
    if ('error' in authz) return authz.error;
    const service = authz.service;

    const body = await request.json().catch(() => ({}));
    const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : '';
    const itemId = typeof body?.itemId === 'string' ? body.itemId : '';
    const action = body?.action;
    const value = typeof body?.value === 'string' ? body.value.trim().slice(0, 200) : '';

    if (!sessionId || !itemId || !['complete', 'uncomplete', 'invoice'].includes(action)) {
      return NextResponse.json({ error: 'sessionId, itemId and a valid action are required' }, { status: 400 });
    }

    // The item must belong to this session.
    const { data: item, error: itemError } = await service
      .from('booking_checklists')
      .select('id')
      .eq('id', itemId)
      .eq('booking_id', sessionId)
      .maybeSingle();
    if (itemError) throw itemError;
    if (!item) return NextResponse.json({ error: 'That checklist item could not be found. Please reopen the checklist.' }, { status: 404 });

    if (action === 'uncomplete') {
      const { error } = await service
        .from('checklist_completions')
        .delete()
        .eq('booking_id', sessionId)
        .eq('checklist_item_id', itemId);
      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    const { data: existing, error: existingError } = await service
      .from('checklist_completions')
      .select('id')
      .eq('booking_id', sessionId)
      .eq('checklist_item_id', itemId)
      .maybeSingle();
    if (existingError) throw existingError;

    if (existing) {
      // Already ticked: an invoice change updates the number, a second tick does nothing.
      if (action === 'invoice') {
        const { error } = await service.from('checklist_completions').update({ value: value || null }).eq('id', existing.id);
        if (error) throw error;
      }
      return NextResponse.json({ success: true });
    }

    const { data: me } = await service.from('profiles').select('full_name, email').eq('id', authz.userId).maybeSingle();
    const { error: insertError } = await service.from('checklist_completions').insert([{
      booking_id: sessionId,
      checklist_item_id: itemId,
      completed_by: authz.userId,
      completed_by_name: me?.full_name || me?.email || 'Unknown',
      completed_at: new Date().toISOString(),
      value: value || null,
    }]);
    if (insertError) throw insertError;

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Checklist save error:', error);
    const detail = error instanceof Error ? error.message : (error as { message?: string })?.message;
    return NextResponse.json({ error: detail || 'Could not save the checklist.' }, { status: 500 });
  }
}
