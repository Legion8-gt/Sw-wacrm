// POST /api/billing/webhooks/xendit — Xendit invoice callbacks.
// Verified by the `x-callback-token` header. Crediting is idempotent
// (wallet_credit_topup), so Xendit's retries are harmless.

import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { topupOutcome, verifyXenditCallback } from '@/lib/billing/xendit';

export async function POST(request: Request) {
  if (!verifyXenditCallback(request.headers.get('x-callback-token'))) {
    return NextResponse.json({ error: 'invalid callback token' }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as
    | { id?: string; external_id?: string; status?: string; paid_amount?: number; amount?: number }
    | null;
  const externalId = body?.external_id;
  if (!externalId || !externalId.startsWith('wacrm-topup-')) {
    // Not one of ours (another integration on the same Xendit account).
    return NextResponse.json({ ok: true, ignored: true });
  }

  const admin = supabaseAdmin();
  const outcome = topupOutcome(body?.status);

  if (outcome === 'paid') {
    const paid = Number(body?.paid_amount ?? body?.amount);
    const { error } = await admin.rpc('wallet_credit_topup', {
      p_external_id: externalId,
      p_paid_amount: Number.isFinite(paid) && paid > 0 ? paid : null,
      p_provider_ref: body?.id ?? null,
    });
    if (error) {
      console.error('[billing/xendit] credit failed:', error.message);
      // 500 makes Xendit retry later.
      return NextResponse.json({ error: 'credit failed' }, { status: 500 });
    }
  } else if (outcome === 'expired') {
    await admin
      .from('wallet_topups')
      .update({ status: 'expired' })
      .eq('external_id', externalId)
      .eq('status', 'pending');
  }

  return NextResponse.json({ ok: true });
}
