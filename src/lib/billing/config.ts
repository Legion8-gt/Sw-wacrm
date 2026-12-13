// ============================================================
// Billing configuration (environment).
//
//   BILLING_MODE            off (default) | track | prepaid
//     off     — no wallet activity; broadcasts behave as before.
//     track   — every broadcast is charged to the wallet, but a low
//               balance never blocks sending (balance may go negative).
//     prepaid — a broadcast is refused when the balance can't cover
//               its estimated cost.
//   BILLING_CURRENCY        wallet currency, default IDR
//   BILLING_MARKUP_PERCENT  platform margin on top of Meta's price, default 0
//   XENDIT_SECRET_KEY       enables top-ups through Xendit invoices
//   XENDIT_CALLBACK_TOKEN   verifies Xendit's payment webhooks
// ============================================================

export type BillingMode = 'off' | 'track' | 'prepaid';

export function billingMode(): BillingMode {
  const v = (process.env.BILLING_MODE ?? '').trim().toLowerCase();
  return v === 'track' || v === 'prepaid' ? v : 'off';
}

export function billingCurrency(): string {
  const v = (process.env.BILLING_CURRENCY ?? 'IDR').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(v) ? v : 'IDR';
}

export function markupPercent(): number {
  const n = Number(process.env.BILLING_MARKUP_PERCENT ?? 0);
  return Number.isFinite(n) && n > 0 && n <= 500 ? n : 0;
}

export function xenditConfigured(): boolean {
  return !!process.env.XENDIT_SECRET_KEY;
}

/** Top-up limits, in wallet currency. */
export const TOPUP_MIN = 10_000;
export const TOPUP_MAX = 100_000_000;
