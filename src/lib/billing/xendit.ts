// ============================================================
// Xendit invoices — the first top-up gateway.
//
// A top-up creates a Xendit invoice (customers pay by bank transfer /
// VA, QRIS, e-wallets or card on Xendit's hosted page). Xendit then
// calls /api/billing/webhooks/xendit with the invoice status; the
// request carries `x-callback-token`, which must equal the
// verification token from the Xendit dashboard (XENDIT_CALLBACK_TOKEN).
// ============================================================

import { timingSafeEqual } from 'node:crypto';

const API = 'https://api.xendit.co';

export interface XenditInvoice {
  id: string;
  invoice_url: string;
  status: string;
  expiry_date?: string;
}

export async function createXenditInvoice(input: {
  externalId: string;
  amount: number;
  currency: string;
  description: string;
  successRedirectUrl?: string;
  durationSeconds?: number;
}): Promise<XenditInvoice> {
  const key = process.env.XENDIT_SECRET_KEY;
  if (!key) throw new Error('XENDIT_SECRET_KEY is not set');
  const res = await fetch(`${API}/v2/invoices`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      external_id: input.externalId,
      amount: input.amount,
      currency: input.currency,
      description: input.description,
      invoice_duration: input.durationSeconds ?? 24 * 60 * 60,
      ...(input.successRedirectUrl ? { success_redirect_url: input.successRedirectUrl } : {}),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as Partial<XenditInvoice> & { message?: string };
  if (!res.ok || !body.id || !body.invoice_url) {
    throw new Error(`Xendit invoice failed (${res.status}): ${body.message ?? 'no details'}`);
  }
  return body as XenditInvoice;
}

/** Constant-time check of the `x-callback-token` header. */
export function verifyXenditCallback(headerToken: string | null): boolean {
  const expected = process.env.XENDIT_CALLBACK_TOKEN;
  if (!expected || !headerToken) return false;
  const a = Buffer.from(headerToken);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type TopupOutcome = 'paid' | 'expired' | 'ignore';

/** Map an invoice callback status to what we do with the top-up. */
export function topupOutcome(status: unknown): TopupOutcome {
  const s = typeof status === 'string' ? status.toUpperCase() : '';
  if (s === 'PAID' || s === 'SETTLED') return 'paid';
  if (s === 'EXPIRED') return 'expired';
  return 'ignore';
}
