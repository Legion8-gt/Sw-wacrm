// ============================================================
// Broadcast pricing — pure, no I/O.
//
// Meta charges per template message, by the recipient's country and
// the template's category. `message_rates` (migration 073) stores the
// price per calling-code prefix; the longest matching prefix wins and
// '*' is the fallback.
// ============================================================

export const RATE_CATEGORIES = ['marketing', 'utility', 'authentication', 'service'] as const;
export type RateCategory = (typeof RATE_CATEGORIES)[number];

export interface MessageRate {
  calling_prefix: string;
  category: RateCategory;
  currency: string;
  price: number;
  effective_from: string;
  market?: string;
}

/** Map a template's category ('Marketing', 'MARKETING', …) to a rate category. */
export function rateCategory(templateCategory: string | null | undefined): RateCategory {
  const c = (templateCategory ?? '').trim().toLowerCase();
  return (RATE_CATEGORIES as readonly string[]).includes(c) ? (c as RateCategory) : 'marketing';
}

/** Digits only, without a leading + or 00. */
export function phoneDigits(phone: string): string {
  return phone.replace(/\D/g, '').replace(/^00/, '');
}

/**
 * Keep the newest rate per (prefix, category) that is already in
 * effect on `today` (YYYY-MM-DD).
 */
export function currentRates(rates: MessageRate[], today: string): MessageRate[] {
  const best = new Map<string, MessageRate>();
  for (const r of rates) {
    if (r.effective_from > today) continue;
    const key = `${r.calling_prefix}|${r.category}|${r.currency}`;
    const prev = best.get(key);
    if (!prev || r.effective_from > prev.effective_from) best.set(key, r);
  }
  return [...best.values()];
}

/** Price of one message to `phone`, or null when no rate (not even '*') matches. */
export function priceFor(
  rates: MessageRate[],
  phone: string,
  category: RateCategory,
  currency = 'IDR'
): number | null {
  const digits = phoneDigits(phone);
  let match: MessageRate | null = null;
  for (const r of rates) {
    if (r.category !== category || r.currency !== currency) continue;
    if (r.calling_prefix === '*') {
      if (!match) match = r;
      continue;
    }
    if (!digits.startsWith(r.calling_prefix)) continue;
    if (!match || match.calling_prefix === '*' || r.calling_prefix.length > match.calling_prefix.length) {
      match = r;
    }
  }
  return match ? Number(match.price) : null;
}

export function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export interface CostEstimate {
  quantity: number;
  total: number;
  currency: string;
  /** Phones with no rate at all; priced at 0 and listed so the UI can warn. */
  unpriced: number;
}

/**
 * Estimate what sending one template to each phone costs, with an
 * optional platform markup (percent, e.g. 10 for +10%).
 */
export function estimateCost(
  rates: MessageRate[],
  phones: string[],
  category: RateCategory,
  opts: { currency?: string; markupPercent?: number } = {}
): CostEstimate {
  const currency = opts.currency ?? 'IDR';
  const factor = 1 + Math.max(0, opts.markupPercent ?? 0) / 100;
  let total = 0;
  let unpriced = 0;
  for (const phone of phones) {
    const p = priceFor(rates, phone, category, currency);
    if (p === null) unpriced++;
    else total += p * factor;
  }
  return { quantity: phones.length, total: roundMoney(total), currency, unpriced };
}
