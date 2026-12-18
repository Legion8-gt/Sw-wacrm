// ============================================================
// GET /api/v1/tags — list the account's contact tags
// (scope: contacts:read). Use the ids with `/contacts?tag=` and the
// contact create/update `tags` field.
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';

export async function GET(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'contacts:read');
    const { data, error } = await ctx.supabase
      .from('tags')
      .select('id, name, color, created_at')
      .eq('account_id', ctx.accountId)
      .order('name', { ascending: true })
      .limit(1000);
    if (error) {
      console.error('[api/v1/tags] list error:', error);
      return fail('internal', 'Failed to list tags', 500);
    }
    return ok(data ?? []);
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
