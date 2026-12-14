import type { SupabaseClient } from '@supabase/supabase-js'
import type { ChannelType } from './types'

/**
 * Create or refresh a connected channel. A page/account already owned
 * by ANOTHER CRM account is not taken over ('conflict'): webhooks must
 * resolve to exactly one tenant, and silently moving it would hijack
 * someone else's inbox.
 */
export async function upsertChannel(
  db: SupabaseClient,
  args: {
    accountId: string
    userId: string
    type: ChannelType
    externalId: string
    name: string
    username: string | null
    accessToken: string | null
    refreshToken?: string | null
    tokenExpiresAt?: string | null
    config: Record<string, unknown>
    lastError?: string | null
  },
): Promise<'created' | 'updated' | 'conflict'> {
  const { data: existing } = await db
    .from('channels')
    .select('id, account_id, config')
    .eq('type', args.type)
    .eq('external_id', args.externalId)
    .maybeSingle()

  const now = new Date().toISOString()
  if (existing) {
    if (existing.account_id !== args.accountId) return 'conflict'
    const update: Record<string, unknown> = {
      name: args.name,
      username: args.username,
      access_token: args.accessToken,
      token_expires_at: args.tokenExpiresAt ?? null,
      // Keep the client's on/off choices, refresh platform facts.
      config: { ...args.config, ...((existing.config as Record<string, unknown>) ?? {}), ...pickFacts(args.config) },
      status: args.lastError ? 'error' : 'active',
      last_error: args.lastError ?? null,
      connected_by: args.userId,
      updated_at: now,
    }
    if (args.refreshToken) update.refresh_token = args.refreshToken
    await db.from('channels').update(update).eq('id', existing.id)
    return 'updated'
  }

  const { error } = await db.from('channels').insert({
    account_id: args.accountId,
    type: args.type,
    external_id: args.externalId,
    name: args.name,
    username: args.username,
    access_token: args.accessToken,
    refresh_token: args.refreshToken ?? null,
    token_expires_at: args.tokenExpiresAt ?? null,
    config: args.config,
    status: args.lastError ? 'error' : 'active',
    last_error: args.lastError ?? null,
    connected_by: args.userId,
  })
  if (error) {
    console.error('[channels] insert failed:', error.message)
    return 'conflict'
  }
  return 'created'
}

/** Platform facts that always follow the latest connect (not user choices). */
function pickFacts(config: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of ['page_id', 'channel_url']) if (k in config) out[k] = config[k]
  return out
}
