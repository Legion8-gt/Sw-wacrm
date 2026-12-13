// GET /api/billing/wallet — balance, recent ledger, top-ups and the
// current rate card for the signed-in user's account (any member).

import { NextResponse } from 'next/server';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { billingCurrency, billingMode, markupPercent, TOPUP_MAX, TOPUP_MIN, xenditConfigured } from '@/lib/billing/config';
import { loadRates } from '@/lib/billing/wallet';

export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const currency = billingCurrency();

    const [wallet, ledger, topups, rates] = await Promise.all([
      supabase
        .from('billing_wallets')
        .select('balance, currency, low_balance_threshold, updated_at')
        .eq('account_id', accountId)
        .maybeSingle(),
      supabase
        .from('wallet_transactions')
        .select('id, kind, status, amount, balance_after, ref_type, ref_id, quantity, note, created_at')
        .eq('account_id', accountId)
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('wallet_topups')
        .select('id, provider, amount, currency, status, checkout_url, paid_at, expires_at, created_at')
        .eq('account_id', accountId)
        .order('created_at', { ascending: false })
        .limit(10),
      loadRates(currency),
    ]);

    const markup = markupPercent();
    return NextResponse.json({
      mode: billingMode(),
      currency,
      balance: wallet.data ? Number(wallet.data.balance) : 0,
      lowBalanceThreshold: wallet.data ? Number(wallet.data.low_balance_threshold) : 50000,
      transactions: (ledger.data ?? []).map((r) => ({
        ...r,
        amount: Number(r.amount),
        balance_after: Number(r.balance_after),
      })),
      topups: (topups.data ?? []).map((r) => ({ ...r, amount: Number(r.amount) })),
      rates: rates
        .map((r) => ({ ...r, price: Math.round(r.price * (1 + markup / 100) * 100) / 100 }))
        .sort((a, b) => (a.calling_prefix === '*' ? 1 : b.calling_prefix === '*' ? -1 : a.calling_prefix.localeCompare(b.calling_prefix))),
      topup: { enabled: xenditConfigured(), min: TOPUP_MIN, max: TOPUP_MAX },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
