import { describe, expect, it } from 'vitest';
import { currentRates, estimateCost, priceFor, rateCategory, type MessageRate } from './rates';

const R = (calling_prefix: string, category: MessageRate['category'], price: number, effective_from = '2026-01-12'): MessageRate =>
  ({ calling_prefix, category, price, currency: 'IDR', effective_from });

const rates = [
  R('62', 'marketing', 627.33),
  R('62', 'utility', 366.65),
  R('*', 'marketing', 1000),
  R('1', 'marketing', 400),
  R('1876', 'marketing', 900),
];

describe('rateCategory', () => {
  it('normalises Meta and local spellings', () => {
    expect(rateCategory('Marketing')).toBe('marketing');
    expect(rateCategory('UTILITY')).toBe('utility');
    expect(rateCategory('Authentication')).toBe('authentication');
  });
  it('falls back to marketing (the most expensive) when unknown', () => {
    expect(rateCategory(undefined)).toBe('marketing');
    expect(rateCategory('weird')).toBe('marketing');
  });
});

describe('priceFor', () => {
  it('matches the calling code', () => {
    expect(priceFor(rates, '+6281234567890', 'marketing')).toBe(627.33);
    expect(priceFor(rates, '6281234567890', 'utility')).toBe(366.65);
  });
  it('prefers the longest prefix', () => {
    expect(priceFor(rates, '+18765550000', 'marketing')).toBe(900);
    expect(priceFor(rates, '+14155550000', 'marketing')).toBe(400);
  });
  it('falls back to *', () => {
    expect(priceFor(rates, '+447700900000', 'marketing')).toBe(1000);
  });
  it('returns null when nothing matches', () => {
    expect(priceFor(rates, '+447700900000', 'utility')).toBeNull();
  });
});

describe('currentRates', () => {
  it('keeps the newest rate already in effect', () => {
    const list = [R('62', 'marketing', 500, '2025-07-01'), R('62', 'marketing', 627.33, '2026-01-12'), R('62', 'marketing', 700, '2027-01-01')];
    expect(currentRates(list, '2026-12-13')).toEqual([R('62', 'marketing', 627.33, '2026-01-12')]);
  });
});

describe('estimateCost', () => {
  it('sums per recipient and rounds to cents', () => {
    const e = estimateCost(rates, ['+6281', '+6282', '+6283'], 'marketing');
    expect(e).toEqual({ quantity: 3, total: 1881.99, currency: 'IDR', unpriced: 0 });
  });
  it('applies the markup', () => {
    expect(estimateCost(rates, ['+6281'], 'utility', { markupPercent: 10 }).total).toBe(403.32);
  });
  it('counts unpriced phones', () => {
    const e = estimateCost(rates, ['+6281', '+4477'], 'utility');
    expect(e.total).toBe(366.65);
    expect(e.unpriced).toBe(1);
  });
});
