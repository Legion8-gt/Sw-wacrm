// ============================================================
// GET /api/v1/reports/agents?days=7|30|90 (scope: reports:read)
// Same numbers as the dashboard Reports page: per-agent performance (assigned, handoffs received, closed, replies, response times) plus AI assistant totals.
// Window: the last `days` days up to now (default 30).
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import {
  normalizeAgentReport,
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
      'agent_performance_report_for_account',
      {
        p_account: ctx.accountId,
        p_from: from,
        p_to: to,
      }
    );
    if (error) {
      console.error('[api/v1/reports/agents] error:', error);
      return fail('internal', 'Failed to build report', 500);
    }
    return ok({ days, from, to, ...normalizeAgentReport(data) });
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
