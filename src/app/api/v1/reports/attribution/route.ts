// ============================================================
// GET /api/v1/reports/attribution?days=7|30|90 (scope: reports:read)
// Same numbers as the dashboard Reports page: lead sources: channels, tracking links and campaigns with leads, won deals and revenue.
// Window: the last `days` days up to now (default 30).
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import {
  normalizeAttributionReport,
  parseReportRange,
  reportWindow,
} from '@/lib/reports/reports';

export async function GET(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'reports:read');
    const days = parseReportRange(
      new URL(request.url).searchParams.get('days')
    );
    const { from, to } = reportWindow(days);
    const { data, error } = await ctx.supabase.rpc(
      'attribution_report_for_account',
      {
        p_account: ctx.accountId,
        p_from: from,
        p_to: to,
      }
    );
    if (error) {
      console.error('[api/v1/reports/attribution] error:', error);
      return fail('internal', 'Failed to build report', 500);
    }
    return ok({ days, from, to, ...normalizeAttributionReport(data) });
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
