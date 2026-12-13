import type { SupabaseClient } from '@supabase/supabase-js';

// ============================================================
// Reports & insights (migration 071): per-agent performance, lead
// source attribution, and rule-based insights derived from both.
// Pure helpers here are unit-tested in reports.test.ts.
// ============================================================

export const REPORT_RANGES = [7, 30, 90] as const;
export type ReportRange = (typeof REPORT_RANGES)[number];
export const DEFAULT_REPORT_RANGE: ReportRange = 30;

export function parseReportRange(value: string | null): ReportRange {
  const n = Number(value);
  return (REPORT_RANGES as readonly number[]).includes(n)
    ? (n as ReportRange)
    : DEFAULT_REPORT_RANGE;
}

export interface AgentReportRow {
  userId: string;
  name: string | null;
  avatarUrl: string | null;
  role: string;
  assigned: number;
  autoRouted: number;
  handoffsReceived: number;
  closed: number;
  reopened: number;
  replies: number;
  threadsReplied: number;
  openNow: number;
  medianPickupMinutes: number | null;
  medianResolutionMinutes: number | null;
  dealsWon: number;
  revenue: number;
}

export interface AiReport {
  replies: number;
  conversations: number;
  handoffs: number;
  resolvedWithoutHuman: number;
}

export interface AgentReport {
  agents: AgentReportRow[];
  ai: AiReport;
}

export interface ChannelRow {
  channel: string;
  leads: number;
  leadsWithDeal: number;
  dealsWon: number;
  revenue: number;
  clicks: number;
}

export interface LinkRow {
  id: string;
  name: string;
  slug: string;
  channel: string;
  campaign: string | null;
  clicks: number;
  leads: number;
  dealsWon: number;
  revenue: number;
}

export interface CampaignRow {
  channel: string;
  campaign: string;
  leads: number;
  dealsWon: number;
  revenue: number;
}

export interface AttributionReport {
  channels: ChannelRow[];
  links: LinkRow[];
  campaigns: CampaignRow[];
}

export function reportWindow(
  days: ReportRange,
  now = new Date()
): { from: string; to: string } {
  const to = new Date(now.getTime());
  const from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return { from: from.toISOString(), to: to.toISOString() };
}

const num = (v: unknown): number =>
  typeof v === 'number' ? v : Number(v ?? 0) || 0;
const numOrNull = (v: unknown): number | null =>
  v === null || v === undefined ? null : num(v);

export function normalizeAgentReport(raw: unknown): AgentReport {
  const r = (raw ?? {}) as {
    agents?: Record<string, unknown>[];
    ai?: Record<string, unknown>;
  };
  return {
    agents: (r.agents ?? []).map((a) => ({
      userId: String(a.userId),
      name: (a.name as string | null) ?? null,
      avatarUrl: (a.avatarUrl as string | null) ?? null,
      role: String(a.role ?? ''),
      assigned: num(a.assigned),
      autoRouted: num(a.autoRouted),
      handoffsReceived: num(a.handoffsReceived),
      closed: num(a.closed),
      reopened: num(a.reopened),
      replies: num(a.replies),
      threadsReplied: num(a.threadsReplied),
      openNow: num(a.openNow),
      medianPickupMinutes: numOrNull(a.medianPickupMinutes),
      medianResolutionMinutes: numOrNull(a.medianResolutionMinutes),
      dealsWon: num(a.dealsWon),
      revenue: num(a.revenue),
    })),
    ai: {
      replies: num(r.ai?.replies),
      conversations: num(r.ai?.conversations),
      handoffs: num(r.ai?.handoffs),
      resolvedWithoutHuman: num(r.ai?.resolvedWithoutHuman),
    },
  };
}

export function normalizeAttributionReport(raw: unknown): AttributionReport {
  const r = (raw ?? {}) as Record<
    string,
    Record<string, unknown>[] | undefined
  >;
  return {
    channels: (r.channels ?? []).map((c) => ({
      channel: String(c.channel),
      leads: num(c.leads),
      leadsWithDeal: num(c.leadsWithDeal),
      dealsWon: num(c.dealsWon),
      revenue: num(c.revenue),
      clicks: num(c.clicks),
    })),
    links: (r.links ?? []).map((l) => ({
      id: String(l.id),
      name: String(l.name),
      slug: String(l.slug),
      channel: String(l.channel),
      campaign: (l.campaign as string | null) ?? null,
      clicks: num(l.clicks),
      leads: num(l.leads),
      dealsWon: num(l.dealsWon),
      revenue: num(l.revenue),
    })),
    campaigns: (r.campaigns ?? []).map((c) => ({
      channel: String(c.channel),
      campaign: String(c.campaign),
      leads: num(c.leads),
      dealsWon: num(c.dealsWon),
      revenue: num(c.revenue),
    })),
  };
}

export interface TrendPoint {
  /** Local calendar day, YYYY-MM-DD. */
  day: string;
  leads: number;
  aiReplies: number;
  handoffs: number;
  closed: number;
}

export function normalizeTrend(raw: unknown): TrendPoint[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((r: Record<string, unknown>) => ({
    day: String(r.day ?? ''),
    leads: num(r.leads),
    aiReplies: num(r.aiReplies),
    handoffs: num(r.handoffs),
    closed: num(r.closed),
  }));
}

/** Sum a trend metric over the first and second half of the window. */
export function trendChange(
  trend: TrendPoint[],
  key: Exclude<keyof TrendPoint, 'day'>
): number | null {
  if (trend.length < 2) return null;
  const mid = Math.floor(trend.length / 2);
  const before = trend.slice(0, mid).reduce((s, p) => s + p[key], 0);
  const after = trend.slice(trend.length - mid).reduce((s, p) => s + p[key], 0);
  if (before === 0) return after > 0 ? null : 0;
  return Math.round(((after - before) / before) * 100);
}

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export async function loadReports(
  db: SupabaseClient,
  days: ReportRange
): Promise<{ agents: AgentReport; attribution: AttributionReport; trend: TrendPoint[] }> {
  const { from, to } = reportWindow(days);
  const [agents, attribution, trend] = await Promise.all([
    db.rpc('agent_performance_report', { p_from: from, p_to: to }),
    db.rpc('attribution_report', { p_from: from, p_to: to }),
    db.rpc('report_daily_trend', { p_from: from, p_to: to, p_tz: browserTimeZone() }),
  ]);
  if (agents.error) throw agents.error;
  if (attribution.error) throw attribution.error;
  // The trend chart is extra: an older database without migration 074
  // still gets the rest of the page.
  if (trend.error) console.warn('[reports] trend unavailable:', trend.error.message);
  return {
    agents: normalizeAgentReport(agents.data),
    attribution: normalizeAttributionReport(attribution.data),
    trend: trend.error ? [] : normalizeTrend(trend.data),
  };
}

// ---- insights ----------------------------------------------

export type InsightTone = 'good' | 'warn' | 'info';

/** A finding, keyed for translation (`Reports.insights.<id>`). */
export interface Insight {
  id:
    | 'topChannel'
    | 'bestConverting'
    | 'clicksNoLeads'
    | 'aiDeflection'
    | 'highHandoff'
    | 'slowPickup'
    | 'topCloser'
    | 'overloaded'
    | 'noData';
  tone: InsightTone;
  values: Record<string, string | number>;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const pct = (part: number, whole: number) =>
  whole > 0 ? Math.round((part / whole) * 100) : 0;

/**
 * Turn the two reports into a short list of plain-language findings,
 * most actionable first. Thresholds are deliberately conservative so a
 * small account doesn't get noise from a handful of chats.
 */
export function buildInsights(
  agents: AgentReport,
  attribution: AttributionReport
): Insight[] {
  const out: Insight[] = [];
  const totalLeads = attribution.channels.reduce((s, c) => s + c.leads, 0);

  // Links that draw clicks but no chats: the prefill/landing is leaking.
  for (const link of attribution.links) {
    if (link.clicks >= 20 && link.leads === 0) {
      out.push({
        id: 'clicksNoLeads',
        tone: 'warn',
        values: { name: link.name, clicks: link.clicks },
      });
    }
  }

  // Agent with a pickup far slower than the team's.
  const pickups = agents.agents
    .filter((a) => a.medianPickupMinutes !== null && a.assigned >= 5)
    .map((a) => ({ a, m: a.medianPickupMinutes as number }));
  const teamPickup = median(pickups.map((p) => p.m));
  if (teamPickup !== null && pickups.length >= 2) {
    const slow = pickups
      .filter((p) => p.m > Math.max(teamPickup * 2, teamPickup + 5))
      .sort((x, y) => y.m - x.m)[0];
    if (slow) {
      out.push({
        id: 'slowPickup',
        tone: 'warn',
        values: {
          name: slow.a.name ?? '—',
          minutes: Math.round(slow.m),
          team: Math.round(teamPickup),
        },
      });
    }
  }

  // Load imbalance right now.
  const open = agents.agents.map((a) => a.openNow);
  const avgOpen = open.length
    ? open.reduce((s, n) => s + n, 0) / open.length
    : 0;
  const busiest = [...agents.agents].sort((x, y) => y.openNow - x.openNow)[0];
  if (
    busiest &&
    agents.agents.length >= 2 &&
    busiest.openNow >= 10 &&
    busiest.openNow > avgOpen * 2
  ) {
    out.push({
      id: 'overloaded',
      tone: 'warn',
      values: { name: busiest.name ?? '—', open: busiest.openNow },
    });
  }

  // AI handing off most of what it touches → knowledge base gap.
  if (agents.ai.conversations >= 10) {
    const handoffRate = pct(agents.ai.handoffs, agents.ai.conversations);
    if (handoffRate >= 50) {
      out.push({
        id: 'highHandoff',
        tone: 'warn',
        values: { pct: handoffRate },
      });
    }
    const deflection = pct(
      agents.ai.resolvedWithoutHuman,
      agents.ai.conversations
    );
    if (deflection >= 20) {
      out.push({
        id: 'aiDeflection',
        tone: 'good',
        values: { pct: deflection, count: agents.ai.resolvedWithoutHuman },
      });
    }
  }

  // Where leads come from, and which source actually converts.
  const ranked = [...attribution.channels]
    .filter((c) => c.leads > 0)
    .sort((a, b) => b.leads - a.leads);
  if (ranked[0] && totalLeads >= 10) {
    out.push({
      id: 'topChannel',
      tone: 'info',
      values: {
        channel: ranked[0].channel,
        pct: pct(ranked[0].leads, totalLeads),
        leads: ranked[0].leads,
      },
    });
  }
  const converting = ranked
    .filter((c) => c.leads >= 10 && c.dealsWon > 0)
    .map((c) => ({ c, rate: c.dealsWon / c.leads }))
    .sort((a, b) => b.rate - a.rate)[0];
  if (converting) {
    out.push({
      id: 'bestConverting',
      tone: 'good',
      values: {
        channel: converting.c.channel,
        pct: Math.round(converting.rate * 100),
      },
    });
  }

  const closer = [...agents.agents].sort((x, y) => y.closed - x.closed)[0];
  if (closer && closer.closed >= 5) {
    out.push({
      id: 'topCloser',
      tone: 'good',
      values: { name: closer.name ?? '—', closed: closer.closed },
    });
  }

  if (out.length === 0) out.push({ id: 'noData', tone: 'info', values: {} });
  return out;
}

// ---- CSV ----------------------------------------------------

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  // Neutralize spreadsheet formula injection from names.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

export function agentReportCsv(
  rows: AgentReportRow[],
  headers: string[]
): string {
  return toCsv(
    headers,
    rows.map((a) => [
      a.name ?? a.userId,
      a.assigned,
      a.autoRouted,
      a.closed,
      a.replies,
      a.openNow,
      a.medianPickupMinutes === null ? '' : a.medianPickupMinutes.toFixed(1),
      a.medianResolutionMinutes === null
        ? ''
        : a.medianResolutionMinutes.toFixed(1),
      a.dealsWon,
      a.revenue,
    ])
  );
}
