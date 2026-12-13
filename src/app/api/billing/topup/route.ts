// POST /api/billing/topup { amount } — start a wallet top-up (admins).
// Creates a pending wallet_topups row and a Xendit invoice, and
// returns the hosted checkout URL. The balance is credited only when
// Xendit's webhook confirms payment.

import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { billingCurrency, TOPUP_MAX, TOPUP_MIN, xenditConfigured } from '@/lib/billing/config';
import { createXenditInvoice } from '@/lib/billing/xendit';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin');
    const limit = checkRateLimit(`topup:${userId}`, RATE_LIMITS.broadcast);
    if (!limit.success) return rateLimitResponse(limit);

    if (!xenditConfigured()) {
      return NextResponse.json(
        { error: 'Online top-up is not set up on this server (XENDIT_SECRET_KEY).', code: 'gateway_not_configured' },
        { status: 503 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as { amount?: unknown };
    const amount = Number(body.amount);
    if (!Number.isInteger(amount) || amount < TOPUP_MIN || amount > TOPUP_MAX) {
      return NextResponse.json(
        { error: `Amount must be a whole number between ${TOPUP_MIN} and ${TOPUP_MAX}.`, code: 'bad_amount' },
        { status: 400 }
      );
    }

    const currency = billingCurrency();
    const externalId = `wacrm-topup-${randomUUID()}`;
    const admin = supabaseAdmin();

    const { data: row, error: insertErr } = await admin
      .from('wallet_topups')
      .insert({
        account_id: accountId,
        provider: 'xendit',
        external_id: externalId,
        amount,
        currency,
        created_by: userId,
      })
      .select('id')
      .single();
    if (insertErr || !row) {
      console.error('[billing/topup] insert failed:', insertErr);
      return NextResponse.json({ error: 'Could not start the top-up.' }, { status: 500 });
    }

    const origin = new URL(request.url).origin;
    try {
      const invoice = await createXenditInvoice({
        externalId,
        amount,
        currency,
        description: 'Broadcast balance top-up',
        successRedirectUrl: `${process.env.NEXT_PUBLIC_SITE_URL || origin}/settings?tab=billing&topup=done`,
      });
      await admin
        .from('wallet_topups')
        .update({
          provider_ref: invoice.id,
          checkout_url: invoice.invoice_url,
          expires_at: invoice.expiry_date ?? null,
        })
        .eq('id', row.id);
      return NextResponse.json({ id: row.id, checkoutUrl: invoice.invoice_url }, { status: 201 });
    } catch (err) {
      console.error('[billing/topup] Xendit failed:', err);
      await admin.from('wallet_topups').update({ status: 'failed' }).eq('id', row.id);
      return NextResponse.json({ error: 'The payment gateway did not accept the top-up. Try again later.' }, { status: 502 });
    }
  } catch (err) {
    return toErrorResponse(err);
  }
}
