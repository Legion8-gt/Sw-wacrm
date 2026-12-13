// ============================================================
// Broadcast wallet — server-side I/O around migration 073.
//
// Call pattern for a send:
//
//   const charge = await startBroadcastCharge({ … phones, category });
//   …send…
//   await finishBroadcastCharge(charge, sentPhones);
//
// `startBroadcastCharge` returns null when BILLING_MODE=off. In
// `prepaid` mode it throws InsufficientBalanceError when the estimate
// is more than the balance. Every balance change happens inside the
// SECURITY DEFINER functions, with the wallet row locked.
// ============================================================

import { supabaseAdmin } from '@/lib/flows/admin-client';
import { billingCurrency, billingMode, markupPercent } from './config';
import { currentRates, estimateCost, type MessageRate, type RateCategory } from './rates';

export class InsufficientBalanceError extends Error {
  constructor(
    readonly required: number,
    readonly balance: number | null,
    readonly currency: string
  ) {
    super('insufficient_balance');
    this.name = 'InsufficientBalanceError';
  }
}

export interface BroadcastCharge {
  accountId: string;
  holdId: string | null;
  rates: MessageRate[];
  category: RateCategory;
  currency: string;
  markup: number;
  refType: 'broadcast' | 'broadcast_batch';
  refId: string;
  userId: string | null;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function loadRates(currency = billingCurrency()): Promise<MessageRate[]> {
  const { data, error } = await supabaseAdmin()
    .from('message_rates')
    .select('market, calling_prefix, category, currency, price, effective_from')
    .eq('currency', currency);
  if (error) throw new Error(`Failed to load message rates: ${error.message}`);
  return currentRates(
    (data ?? []).map((r) => ({ ...r, price: Number(r.price) })) as MessageRate[],
    today()
  );
}

export async function getBalance(accountId: string): Promise<number> {
  const { data } = await supabaseAdmin()
    .from('billing_wallets')
    .select('balance')
    .eq('account_id', accountId)
    .maybeSingle();
  return data ? Number(data.balance) : 0;
}

/**
 * Hold the estimated cost of sending to `phones`. Returns null when
 * billing is off.
 */
export async function startBroadcastCharge(input: {
  accountId: string;
  userId: string | null;
  phones: string[];
  category: RateCategory;
  refType: 'broadcast' | 'broadcast_batch';
  refId: string;
}): Promise<BroadcastCharge | null> {
  const mode = billingMode();
  if (mode === 'off') return null;

  const currency = billingCurrency();
  const markup = markupPercent();
  const rates = await loadRates(currency);
  const estimate = estimateCost(rates, input.phones, input.category, { currency, markupPercent: markup });

  const { data, error } = await supabaseAdmin().rpc('wallet_hold', {
    p_account_id: input.accountId,
    p_amount: estimate.total,
    p_quantity: estimate.quantity,
    p_ref_type: input.refType,
    p_ref_id: input.refId,
    p_allow_negative: mode === 'track',
    p_user_id: input.userId,
  });
  if (error) {
    if (error.code === 'P0402' || /insufficient_balance/.test(error.message)) {
      throw new InsufficientBalanceError(estimate.total, await getBalance(input.accountId), currency);
    }
    throw new Error(`wallet_hold failed: ${error.message}`);
  }

  return {
    accountId: input.accountId,
    holdId: data as string,
    rates,
    category: input.category,
    currency,
    markup,
    refType: input.refType,
    refId: input.refId,
    userId: input.userId,
  };
}

/** Settle a hold to what was actually sent; the rest returns to the balance. */
export async function finishBroadcastCharge(
  charge: BroadcastCharge | null,
  sentPhones: string[]
): Promise<void> {
  if (!charge?.holdId) return;
  const actual = estimateCost(charge.rates, sentPhones, charge.category, {
    currency: charge.currency,
    markupPercent: charge.markup,
  });
  const { error } = await supabaseAdmin().rpc('wallet_settle', {
    p_hold_id: charge.holdId,
    p_actual: actual.total,
    p_quantity: actual.quantity,
  });
  if (error) console.error('[billing] wallet_settle failed:', error.message);
}

/**
 * Charge for messages sent without a prior hold (a resumed broadcast).
 * Never blocks: the send already happened.
 */
export async function chargeSentMessages(input: {
  accountId: string;
  userId: string | null;
  sentPhones: string[];
  category: RateCategory;
  refId: string;
}): Promise<void> {
  if (billingMode() === 'off' || input.sentPhones.length === 0) return;
  const currency = billingCurrency();
  const rates = await loadRates(currency);
  const cost = estimateCost(rates, input.sentPhones, input.category, {
    currency,
    markupPercent: markupPercent(),
  });
  const { error } = await supabaseAdmin().rpc('wallet_charge', {
    p_account_id: input.accountId,
    p_amount: cost.total,
    p_quantity: cost.quantity,
    p_ref_type: 'broadcast',
    p_ref_id: input.refId,
    p_user_id: input.userId,
  });
  if (error) console.error('[billing] wallet_charge failed:', error.message);
}
