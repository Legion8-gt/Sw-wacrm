// ============================================================
// GET   /api/v1/deals/{id} — read one deal (scope: pipelines:read)
// PATCH /api/v1/deals/{id} — update a deal (scope: pipelines:write)
//   body (all optional): { stage_id, status, title, value, currency,
//   notes, expected_close_date }. stage_id must belong to the deal's
//   pipeline. Moving a deal fires the `deal.stage_changed` webhook;
//   status won/lost fires `deal.won` / `deal.lost`.
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import { isUuid } from '@/lib/api/v1/pagination';
import {
  DEAL_SELECT,
  DealInputError,
  parseDealPatch,
  serializeDeal,
  type DealRow,
} from '@/lib/api/v1/deals';

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  try {
    const ctx = await requireApiKey(request, 'pipelines:read');
    const { id } = await params;
    if (!isUuid(id)) return fail('not_found', 'Deal not found', 404);
    const { data, error } = await ctx.supabase
      .from('deals')
      .select(DEAL_SELECT)
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle();
    if (error) {
      console.error('[api/v1/deals] read error:', error);
      return fail('internal', 'Failed to read deal', 500);
    }
    if (!data) return fail('not_found', 'Deal not found', 404);
    return ok(serializeDeal(data as DealRow));
  } catch (err) {
    return toApiErrorResponse(err);
  }
}

export async function PATCH(request: Request, { params }: Params) {
  try {
    const ctx = await requireApiKey(request, 'pipelines:write');
    const { id } = await params;
    if (!isUuid(id)) return fail('not_found', 'Deal not found', 404);

    let patch;
    try {
      patch = parseDealPatch(await request.json());
    } catch (err) {
      if (err instanceof DealInputError)
        return fail('bad_request', err.message, 400);
      return fail('bad_request', 'Body must be valid JSON', 400);
    }
    if (Object.keys(patch).length === 0) {
      return fail('bad_request', 'Nothing to update', 400);
    }

    const db = ctx.supabase;
    const { data: existing } = await db
      .from('deals')
      .select('id, pipeline_id')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle();
    if (!existing) return fail('not_found', 'Deal not found', 404);

    if (patch.stage_id) {
      const { data: stage } = await db
        .from('pipeline_stages')
        .select('id')
        .eq('id', patch.stage_id)
        .eq('pipeline_id', existing.pipeline_id as string)
        .maybeSingle();
      if (!stage)
        return fail(
          'bad_request',
          "'stage_id' does not belong to this deal's pipeline",
          400
        );
    }

    const { data, error } = await db
      .from('deals')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select(DEAL_SELECT)
      .single();
    if (error || !data) {
      console.error('[api/v1/deals] update error:', error);
      return fail('internal', 'Failed to update deal', 500);
    }
    return ok(serializeDeal(data as DealRow));
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
