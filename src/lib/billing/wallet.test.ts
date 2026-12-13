import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
const rates = [
  { market: 'ID', calling_prefix: '62', category: 'marketing', currency: 'IDR', price: '627.33', effective_from: '2026-01-12' },
];
let balance = 0;
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    rpc: (fn: string, args: unknown) => rpc(fn, args),
    from: (table: string) => ({
      select: () => ({
        eq: () =>
          table === 'message_rates'
            ? Promise.resolve({ data: rates, error: null })
            : { maybeSingle: () => Promise.resolve({ data: { balance }, error: null }) },
      }),
    }),
  }),
}));

const { startBroadcastCharge, finishBroadcastCharge, chargeSentMessages, InsufficientBalanceError } = await import('./wallet');

const input = {
  accountId: 'acct-1',
  userId: 'user-1',
  phones: ['+6281111', '+6282222'],
  category: 'marketing' as const,
  refType: 'broadcast_batch' as const,
  refId: 'b-1',
};

beforeEach(() => {
  rpc.mockReset();
  balance = 0;
});
afterEach(() => vi.unstubAllEnvs());

describe('startBroadcastCharge', () => {
  it('does nothing when billing is off', async () => {
    vi.stubEnv('BILLING_MODE', '');
    expect(await startBroadcastCharge(input)).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('holds the estimate in prepaid mode without allowing negative', async () => {
    vi.stubEnv('BILLING_MODE', 'prepaid');
    rpc.mockResolvedValue({ data: 'hold-1', error: null });
    const charge = await startBroadcastCharge(input);
    expect(charge?.holdId).toBe('hold-1');
    expect(rpc).toHaveBeenCalledWith('wallet_hold', expect.objectContaining({
      p_account_id: 'acct-1', p_amount: 1254.66, p_quantity: 2, p_allow_negative: false,
    }));
  });

  it('allows negative in track mode and applies the markup', async () => {
    vi.stubEnv('BILLING_MODE', 'track');
    vi.stubEnv('BILLING_MARKUP_PERCENT', '10');
    rpc.mockResolvedValue({ data: 'hold-2', error: null });
    await startBroadcastCharge(input);
    expect(rpc).toHaveBeenCalledWith('wallet_hold', expect.objectContaining({
      p_amount: 1380.13, p_allow_negative: true,
    }));
  });

  it('throws InsufficientBalanceError with the numbers', async () => {
    vi.stubEnv('BILLING_MODE', 'prepaid');
    balance = 500;
    rpc.mockResolvedValue({ data: null, error: { code: 'P0402', message: 'insufficient_balance' } });
    const err = await startBroadcastCharge(input).catch((e) => e);
    expect(err).toBeInstanceOf(InsufficientBalanceError);
    expect(err.required).toBe(1254.66);
    expect(err.balance).toBe(500);
  });
});

describe('finishBroadcastCharge', () => {
  it('settles to the phones actually sent', async () => {
    vi.stubEnv('BILLING_MODE', 'prepaid');
    rpc.mockResolvedValue({ data: 'hold-1', error: null });
    const charge = await startBroadcastCharge(input);
    rpc.mockClear();
    await finishBroadcastCharge(charge, ['+6281111']);
    expect(rpc).toHaveBeenCalledWith('wallet_settle', { p_hold_id: 'hold-1', p_actual: 627.33, p_quantity: 1 });
  });

  it('is a no-op without a charge', async () => {
    await finishBroadcastCharge(null, ['+6281111']);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('chargeSentMessages', () => {
  it('charges resumed sends directly', async () => {
    vi.stubEnv('BILLING_MODE', 'prepaid');
    rpc.mockResolvedValue({ data: 0, error: null });
    await chargeSentMessages({ accountId: 'acct-1', userId: null, sentPhones: ['+6281111'], category: 'marketing', refId: 'b-9' });
    expect(rpc).toHaveBeenCalledWith('wallet_charge', expect.objectContaining({ p_amount: 627.33, p_ref_id: 'b-9' }));
  });
});
