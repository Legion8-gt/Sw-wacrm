import { describe, expect, it, vi } from 'vitest';
import {
  acquisitionFromReferral,
  buildPrefill,
  buildWaUrl,
  captureAcquisition,
  extractRefCode,
  generateRefCode,
  isValidSlug,
  normalizeWaPhone,
  referrerHost,
  slugify,
} from './tracking';

describe('ref codes', () => {
  it('generates six unambiguous characters', () => {
    const code = generateRefCode();
    expect(code).toMatch(/^[A-Z2-9]{6}$/);
    expect(code).not.toMatch(/[01OI]/);
  });

  it('finds the code wherever the customer left it, case-insensitively', () => {
    expect(extractRefCode('Halo kak mau tanya (ref:AB12CD)')).toBe('AB12CD');
    expect(extractRefCode('ref: ab12cd')).toBe('AB12CD');
    expect(extractRefCode('REF#XY34ZW promo')).toBe('XY34ZW');
    expect(extractRefCode('preferensi saya')).toBeNull();
    expect(extractRefCode('ref:ABC')).toBeNull();
    expect(extractRefCode(null)).toBeNull();
  });

  it('round-trips through the prefilled message', () => {
    expect(extractRefCode(buildPrefill('Mau order', 'QW34ER'))).toBe('QW34ER');
    expect(extractRefCode(buildPrefill('', 'QW34ER'))).toBe('QW34ER');
  });

  it('builds an encoded wa.me URL', () => {
    expect(buildWaUrl('6281234567890', 'Halo & salam', 'AB12CD')).toBe(
      'https://wa.me/6281234567890?text=Halo%20%26%20salam%20(ref%3AAB12CD)'
    );
  });
});

describe('slugs and phones', () => {
  it('slugifies names', () => {
    expect(slugify('Promo Instagram Désember!')).toBe(
      'promo-instagram-desember'
    );
    expect(isValidSlug('ig-bio')).toBe(true);
    expect(isValidSlug('-bad')).toBe(false);
    expect(isValidSlug('a')).toBe(false);
  });

  it('normalizes Indonesian local numbers', () => {
    expect(normalizeWaPhone('0812-3456-7890')).toBe('6281234567890');
    expect(normalizeWaPhone('+62 812 3456 7890')).toBe('6281234567890');
    expect(normalizeWaPhone('123')).toBeNull();
  });

  it('keeps only the referrer host', () => {
    expect(referrerHost('https://l.instagram.com/?u=x')).toBe(
      'l.instagram.com'
    );
    expect(referrerHost('nonsense')).toBeNull();
    expect(referrerHost(null)).toBeNull();
  });
});

describe('Click-to-WhatsApp referrals', () => {
  it('maps ads to meta_ads with the headline as campaign', () => {
    expect(
      acquisitionFromReferral({
        source_type: 'ad',
        source_id: '123',
        headline: 'Diskon 50%',
      })
    ).toEqual({
      channel: 'meta_ads',
      campaign: 'Diskon 50%',
      trackingLinkId: null,
    });
  });

  it('maps organic posts by URL', () => {
    expect(
      acquisitionFromReferral({
        source_type: 'post',
        source_url: 'https://www.instagram.com/p/x',
      })?.channel
    ).toBe('instagram');
    expect(
      acquisitionFromReferral({
        source_type: 'post',
        source_url: 'https://fb.me/x',
      })?.channel
    ).toBe('facebook');
    expect(acquisitionFromReferral(null)).toBeNull();
  });
});

function fakeDb(link: Record<string, unknown> | null) {
  const updates: Array<{ values: Record<string, unknown>; guards: string[] }> =
    [];
  const db = {
    from(table: string) {
      if (table === 'tracking_links') {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({ data: link, error: null }),
        };
        return q;
      }
      const entry = {
        values: {} as Record<string, unknown>,
        guards: [] as string[],
      };
      const q = {
        update(values: Record<string, unknown>) {
          entry.values = values;
          updates.push(entry);
          return q;
        },
        eq: () => q,
        is(col: string) {
          entry.guards.push(col);
          return Promise.resolve({ error: null });
        },
      };
      return q;
    },
  };
  return { db: db as never, updates };
}

describe('captureAcquisition', () => {
  const base = {
    accountId: 'acc',
    contactId: 'ct',
    receivedAt: '2026-12-13T00:00:00.000Z',
  };

  it('attributes a ref code to its link, first touch only', async () => {
    const { db, updates } = fakeDb({
      id: 'link-1',
      channel: 'tiktok',
      campaign: 'des',
    });
    const result = await captureAcquisition(db, {
      ...base,
      text: 'halo (ref:AB12CD)',
      referral: undefined,
    });
    expect(result).toEqual({
      channel: 'tiktok',
      campaign: 'des',
      trackingLinkId: 'link-1',
    });
    expect(updates[0].values).toMatchObject({
      acquisition_channel: 'tiktok',
      tracking_link_id: 'link-1',
    });
    expect(updates[0].guards).toEqual(['acquisition_channel']);
  });

  it('falls back to the CTWA referral, then to nothing', async () => {
    const { db, updates } = fakeDb(null);
    const viaAd = await captureAcquisition(db, {
      ...base,
      text: 'halo (ref:ZZZZZZ)',
      referral: { source_type: 'ad', headline: 'Promo' },
    });
    expect(viaAd?.channel).toBe('meta_ads');
    const none = await captureAcquisition(db, {
      ...base,
      text: 'halo',
      referral: undefined,
    });
    expect(none).toBeNull();
    expect(updates).toHaveLength(1);
  });

  it('never throws', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = {
      from: () => {
        throw new Error('boom');
      },
    } as never;
    await expect(
      captureAcquisition(db, {
        ...base,
        text: 'ref:AB12CD',
        referral: undefined,
      })
    ).resolves.toBeNull();
    spy.mockRestore();
  });
});
