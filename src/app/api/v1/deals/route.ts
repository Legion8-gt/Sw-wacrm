// ============================================================
// GET  /api/v1/deals — list deals (scope: pipelines:read)
//   filters: ?pipeline_id= &stage_id= &status=open|won|lost &contact_id=
//   keyset-paginated like every v1 list (?limit= &cursor=).
// POST /api/v1/deals — create a deal (scope: pipelines:write)
//   body: { pipeline_id, contact_id, title, stage_id?, value?,
//           currency?, notes?, expected_close_date?, conversation_id? }
//   stage_id defaults to the pipeline's first stage.
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { ok, okList, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import {
  parseListParams,
  keysetFilter,
  buildPage,
  isUuid,
} from '@/lib/api/v1/pagination';
import {
  DEAL_SELECT,
  DEAL_STATUSES,
  DealInputError,
  parseDealCreate,
  serializeDeal,
  type DealRow,
} from '@/lib/api/v1/deals';
import { resolveAuditUserId } from '@/lib/api/v1/contacts';

export async function GET(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'pipelines:read');
    const { limit, cursor } = parseListParams(request);
    const url = new URL(request.url);

    let query = ctx.supabase
      .from('deals')
      .select(DEAL_SELECT)
      .eq('account_id', ctx.accountId);

    for (const key of ['pipeline_id', 'stage_id', 'contact_id'] as const) {
      const v = url.searchParams.get(key);
      if (v === null) continue;
      if (!isUuid(v))
        return fail('bad_request', `'${key}' must be a UUID`, 400);
      query = query.eq(key, v);
    }
    const status = url.searchParams.get('status');
    if (status !== null) {
      if (!(DEAL_STATUSES as readonly string[]).includes(status)) {
        return fail(
          'bad_request',
          `'status' must be one of: ${DEAL_STATUSES.join(', ')}`,
          400
        );
      }
      query = query.eq('status', status);
    }

    query = query
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit + 1);
    const kf = keysetFilter(cursor);
    if (kf) query = query.or(kf);

    const { data, error } = await query;
    if (error) {
      console.error('[api/v1/deals] list error:', error);
      return fail('internal', 'Failed to list deals', 500);
    }
    const { items, nextCursor } = buildPage((data ?? []) as DealRow[], limit);
    return okList(items.map(serializeDeal), nextCursor);
  } catch (err) {
    return toApiErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'pipelines:write');
    let input;
    try {
      input = parseDealCreate(await request.json());
    } catch (err) {
      if (err instanceof DealInputError)
        return fail('bad_request', err.message, 400);
      return fail('bad_request', 'Body must be valid JSON', 400);
    }
    const db = ctx.supabase;

    const { data: pipeline } = await db
      .from('pipelines')
      .select('id, pipeline_stages(id, position)')
      .eq('id', input.pipeline_id)
      .eq('account_id', ctx.accountId)
      .maybeSingle();
    if (!pipeline) return fail('not_found', 'Pipeline not found', 404);
    const stages = (
      (pipeline.pipeline_stages ?? []) as { id: string; position: number }[]
    ).sort((a, b) => a.position - b.position);
    const stageId = input.stage_id ?? stages[0]?.id;
    if (!stageId) return fail('bad_request', 'Pipeline has no stages', 400);
    if (!stages.some((s) => s.id === stageId)) {
      return fail(
        'bad_request',
        "'stage_id' does not belong to this pipeline",
        400
      );
    }

    const { data: contact } = await db
      .from('contacts')
      .select('id')
      .eq('id', input.contact_id)
      .eq('account_id', ctx.accountId)
      .maybeSingle();
    if (!contact) return fail('not_found', 'Contact not found', 404);

    if (input.conversation_id) {
      const { data: conv } = await db
        .from('conversations')
        .select('id')
        .eq('id', input.conversation_id)
        .eq('account_id', ctx.accountId)
        .maybeSingle();
      if (!conv) return fail('not_found', 'Conversation not found', 404);
    }

    let currency = input.currency;
    if (!currency) {
      const { data: account } = await db
        .from('accounts')
        .select('default_currency')
        .eq('id', ctx.accountId)
        .maybeSingle();
      currency = (account?.default_currency as string | undefined) ?? 'USD';
    }

    const userId =
      ctx.createdBy ?? (await resolveAuditUserId(db, ctx.accountId));
    const { data, error } = await db
      .from('deals')
      .insert({
        account_id: ctx.accountId,
        user_id: userId,
        pipeline_id: input.pipeline_id,
        stage_id: stageId,
        contact_id: input.contact_id,
        conversation_id: input.conversation_id ?? null,
        title: input.title,
        value: input.value ?? 0,
        currency,
        notes: input.notes ?? null,
        expected_close_date: input.expected_close_date ?? null,
        status: input.status ?? 'open',
      })
      .select(DEAL_SELECT)
      .single();
    if (error || !data) {
      console.error('[api/v1/deals] create error:', error);
      return fail('internal', 'Failed to create deal', 500);
    }
    return ok(serializeDeal(data as DealRow), 201);
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
