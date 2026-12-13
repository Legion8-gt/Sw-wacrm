import { afterEach, describe, expect, it, vi } from 'vitest';
import { createXenditInvoice, topupOutcome, verifyXenditCallback } from './xendit';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('verifyXenditCallback', () => {
  it('accepts only the configured token', () => {
    vi.stubEnv('XENDIT_CALLBACK_TOKEN', 'secret-token');
    expect(verifyXenditCallback('secret-token')).toBe(true);
    expect(verifyXenditCallback('secret-tokeX')).toBe(false);
    expect(verifyXenditCallback('short')).toBe(false);
    expect(verifyXenditCallback(null)).toBe(false);
  });
  it('rejects everything when no token is configured', () => {
    vi.stubEnv('XENDIT_CALLBACK_TOKEN', '');
    expect(verifyXenditCallback('')).toBe(false);
  });
});

describe('topupOutcome', () => {
  it('maps invoice statuses', () => {
    expect(topupOutcome('PAID')).toBe('paid');
    expect(topupOutcome('SETTLED')).toBe('paid');
    expect(topupOutcome('EXPIRED')).toBe('expired');
    expect(topupOutcome('PENDING')).toBe('ignore');
    expect(topupOutcome(undefined)).toBe('ignore');
  });
});

describe('createXenditInvoice', () => {
  it('posts the invoice with basic auth and returns the checkout url', async () => {
    vi.stubEnv('XENDIT_SECRET_KEY', 'xnd_test');
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'inv_1', invoice_url: 'https://checkout.xendit.co/x', status: 'PENDING' }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);
    const inv = await createXenditInvoice({ externalId: 'topup-1', amount: 100000, currency: 'IDR', description: 'Top-up' });
    expect(inv.invoice_url).toBe('https://checkout.xendit.co/x');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.xendit.co/v2/invoices');
    expect(init.headers.authorization).toBe(`Basic ${Buffer.from('xnd_test:').toString('base64')}`);
    expect(JSON.parse(init.body)).toMatchObject({ external_id: 'topup-1', amount: 100000, currency: 'IDR' });
  });

  it('throws with Xendit’s message on failure', async () => {
    vi.stubEnv('XENDIT_SECRET_KEY', 'xnd_test');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: 'API key invalid' }), { status: 401 })));
    await expect(
      createXenditInvoice({ externalId: 'x', amount: 1, currency: 'IDR', description: 'd' })
    ).rejects.toThrow(/401.*API key invalid/);
  });
});
