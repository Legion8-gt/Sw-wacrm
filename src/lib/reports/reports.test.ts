import { describe, expect, it } from 'vitest';
import {
  agentReportCsv,
  buildInsights,
  normalizeAgentReport,
  normalizeAttributionReport,
  parseReportRange,
  reportWindow,
  toCsv,
  type AgentReport,
  type AgentReportRow,
  type AttributionReport,
} from './reports';

const agent = (over: Partial<AgentReportRow>): AgentReportRow => ({
  userId: 'u',
  name: 'A',
  avatarUrl: null,
  role: 'agent',
  assigned: 0,
  autoRouted: 0,
  handoffsReceived: 0,
  closed: 0,
  reopened: 0,
  replies: 0,
  threadsReplied: 0,
  openNow: 0,
  medianPickupMinutes: null,
  medianResolutionMinutes: null,
  dealsWon: 0,
  revenue: 0,
  ...over,
});

const emptyAgents: AgentReport = {
  agents: [],
  ai: { replies: 0, conversations: 0, handoffs: 0, resolvedWithoutHuman: 0 },
};
const emptyAttr: AttributionReport = { channels: [], links: [], campaigns: [] };

describe('ranges', () => {
  it('parses and falls back to 30 days', () => {
    expect(parseReportRange('7')).toBe(7);
    expect(parseReportRange('5')).toBe(30);
    expect(parseReportRange(null)).toBe(30);
  });

  it('builds a window ending now', () => {
    const now = new Date('2026-12-13T00:00:00Z');
    expect(reportWindow(7, now)).toEqual({
      from: '2026-12-06T00:00:00.000Z',
      to: '2026-12-13T00:00:00.000Z',
    });
  });
});

describe('normalize', () => {
  it('coerces numeric strings and keeps null medians', () => {
    const r = normalizeAgentReport({
      agents: [
        {
          userId: 'u1',
          name: 'Sari',
          assigned: '3',
          medianPickupMinutes: null,
          revenue: '1500.50',
        },
      ],
      ai: { replies: 4 },
    });
    expect(r.agents[0]).toMatchObject({
      assigned: 3,
      medianPickupMinutes: null,
      revenue: 1500.5,
    });
    expect(r.ai).toEqual({
      replies: 4,
      conversations: 0,
      handoffs: 0,
      resolvedWithoutHuman: 0,
    });
    expect(normalizeAttributionReport(null)).toEqual(emptyAttr);
  });
});

describe('buildInsights', () => {
  it('says there is not enough data yet for an empty account', () => {
    expect(buildInsights(emptyAgents, emptyAttr).map((i) => i.id)).toEqual([
      'noData',
    ]);
  });

  it('flags a leaking link, a slow agent and an AI knowledge gap', () => {
    const ids = buildInsights(
      {
        agents: [
          agent({
            userId: 'a',
            name: 'Budi',
            assigned: 10,
            medianPickupMinutes: 30,
          }),
          agent({
            userId: 'b',
            name: 'Sari',
            assigned: 10,
            medianPickupMinutes: 3,
          }),
          agent({
            userId: 'c',
            name: 'Tono',
            assigned: 10,
            medianPickupMinutes: 4,
          }),
        ],
        ai: {
          replies: 50,
          conversations: 20,
          handoffs: 12,
          resolvedWithoutHuman: 5,
        },
      },
      {
        ...emptyAttr,
        links: [
          {
            id: 'l',
            name: 'TikTok bio',
            slug: 'tt',
            channel: 'tiktok',
            campaign: null,
            clicks: 40,
            leads: 0,
            dealsWon: 0,
            revenue: 0,
          },
        ],
      }
    );
    expect(ids.map((i) => i.id)).toEqual([
      'clicksNoLeads',
      'slowPickup',
      'highHandoff',
      'aiDeflection',
    ]);
    expect(ids[1].values).toMatchObject({ name: 'Budi', minutes: 30, team: 4 });
  });

  it('names the top lead source and the best converter separately', () => {
    const insights = buildInsights(emptyAgents, {
      ...emptyAttr,
      channels: [
        {
          channel: 'instagram',
          leads: 60,
          leadsWithDeal: 5,
          dealsWon: 3,
          revenue: 0,
          clicks: 0,
        },
        {
          channel: 'tiktok',
          leads: 20,
          leadsWithDeal: 6,
          dealsWon: 5,
          revenue: 0,
          clicks: 0,
        },
        {
          channel: 'direct',
          leads: 20,
          leadsWithDeal: 0,
          dealsWon: 0,
          revenue: 0,
          clicks: 0,
        },
      ],
    });
    expect(insights.find((i) => i.id === 'topChannel')?.values).toMatchObject({
      channel: 'instagram',
      pct: 60,
    });
    expect(
      insights.find((i) => i.id === 'bestConverting')?.values
    ).toMatchObject({ channel: 'tiktok', pct: 25 });
  });
});

describe('csv', () => {
  it('quotes, escapes and defuses formulas', () => {
    expect(
      toCsv(
        ['a', 'b'],
        [
          ['x,y', '=SUM(A1)'],
          ['say "hi"', -5],
        ]
      )
    ).toBe('a,b\r\n"x,y",\'=SUM(A1)\r\n"say ""hi""",-5');
  });

  it('writes one row per agent', () => {
    const csv = agentReportCsv(
      [agent({ name: 'Sari', medianPickupMinutes: 2.345 })],
      ['h']
    );
    expect(csv.split('\r\n')[1]).toBe('Sari,0,0,0,0,0,2.3,,0,0');
  });
});

describe('trend helpers', () => {
  const pt = (day: string, leads: number) => ({ day, leads, aiReplies: 0, handoffs: 0, closed: 0 });

  it('normalizeTrend coerces numbers and tolerates junk', async () => {
    const { normalizeTrend } = await import('./reports');
    expect(normalizeTrend(null)).toEqual([]);
    expect(normalizeTrend([{ day: '2026-12-01', leads: '3' }])).toEqual([pt('2026-12-01', 3)]);
  });

  it('trendChange compares the second half with the first', async () => {
    const { trendChange } = await import('./reports');
    expect(trendChange([pt('a', 2), pt('b', 2), pt('c', 3), pt('d', 3)], 'leads')).toBe(50);
    expect(trendChange([pt('a', 4), pt('b', 2)], 'leads')).toBe(-50);
    expect(trendChange([pt('a', 0), pt('b', 5)], 'leads')).toBeNull();
    expect(trendChange([pt('a', 0), pt('b', 0)], 'leads')).toBe(0);
    expect(trendChange([pt('a', 1)], 'leads')).toBeNull();
  });
});
