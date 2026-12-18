// ============================================================
// GET /api/v1/pipelines — list pipelines with their ordered stages
// (scope: pipelines:read).
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import { serializePipeline, type PipelineRow } from '@/lib/api/v1/deals';

export async function GET(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'pipelines:read');
    const { data, error } = await ctx.supabase
      .from('pipelines')
      .select(
        'id, name, created_at, pipeline_stages(id, name, position, color)'
      )
      .eq('account_id', ctx.accountId)
      .order('created_at', { ascending: true })
      .limit(200);
    if (error) {
      console.error('[api/v1/pipelines] list error:', error);
      return fail('internal', 'Failed to list pipelines', 500);
    }
    return ok(((data ?? []) as PipelineRow[]).map(serializePipeline));
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
