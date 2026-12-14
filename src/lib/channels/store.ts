import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { googleClient, tiktokApp } from './config'
import { refreshGoogleToken } from './providers/youtube'
import { refreshTiktokToken } from './providers/tiktok'
import type { ChannelRow } from './inbound'
import type { ChannelType } from './types'

// Service-role access to `channels` (tokens never leave the server).

export const CHANNEL_PUBLIC_COLUMNS =
  'id, account_id, type, external_id, name, username, config, status, last_error, last_polled_at, created_at, updated_at'

export interface ChannelWithSecrets extends ChannelRow {
  username: string | null
  status: string
  access_token: string | null
  refresh_token: string | null
  token_expires_at: string | null
  last_polled_at: string | null
  poll_cursor: string | null
}

export async function loadChannelById(
  db: SupabaseClient,
  id: string,
): Promise<ChannelWithSecrets | null> {
  const { data } = await db.from('channels').select('*').eq('id', id).maybeSingle()
  return (data as ChannelWithSecrets | null) ?? null
}

export async function loadChannelByExternal(
  db: SupabaseClient,
  type: ChannelType,
  externalId: string,
): Promise<ChannelWithSecrets | null> {
  const { data } = await db
    .from('channels')
    .select('*')
    .eq('type', type)
    .eq('external_id', externalId)
    .maybeSingle()
  return (data as ChannelWithSecrets | null) ?? null
}

export function decryptToken(value: string | null): string | null {
  if (!value) return null
  try {
    return decrypt(value)
  } catch (err) {
    console.error('[channels] token decrypt failed:', err)
    return null
  }
}

export async function markChannelError(
  db: SupabaseClient,
  channelId: string,
  message: string,
): Promise<void> {
  await db
    .from('channels')
    .update({
      status: 'error',
      last_error: message.slice(0, 1000),
      updated_at: new Date().toISOString(),
    })
    .eq('id', channelId)
}

/**
 * A usable access token for the channel, refreshing it first when it
 * expires within two minutes (YouTube ~1h, TikTok ~24h tokens). Meta
 * Page tokens derived from a long-lived user token don't expire.
 */
export async function getAccessToken(
  db: SupabaseClient,
  channel: ChannelWithSecrets,
): Promise<string> {
  const current = decryptToken(channel.access_token)
  const expiresAt = channel.token_expires_at ? Date.parse(channel.token_expires_at) : null
  const fresh = !expiresAt || expiresAt - Date.now() > 120_000
  if (current && fresh) return current

  const refresh = decryptToken(channel.refresh_token)
  if (!refresh) {
    if (current) return current
    throw new Error('Channel has no token; reconnect it in Settings → Channels')
  }

  let accessToken: string
  let expiresIn: number
  let newRefresh: string | undefined
  if (channel.type === 'youtube') {
    const client = googleClient()
    if (!client) throw new Error('GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set')
    const t = await refreshGoogleToken({
      clientId: client.id,
      clientSecret: client.secret,
      refreshToken: refresh,
    })
    accessToken = t.access_token
    expiresIn = t.expires_in
    newRefresh = t.refresh_token
  } else if (channel.type === 'tiktok') {
    const app = tiktokApp()
    if (!app) throw new Error('TIKTOK_APP_ID / TIKTOK_APP_SECRET not set')
    const t = await refreshTiktokToken({
      appId: app.id,
      appSecret: app.secret,
      refreshToken: refresh,
    })
    accessToken = t.access_token
    expiresIn = t.expires_in
    newRefresh = t.refresh_token
  } else {
    if (current) return current
    throw new Error('Channel token missing')
  }

  const update: Record<string, unknown> = {
    access_token: encrypt(accessToken),
    token_expires_at: new Date(Date.now() + expiresIn * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  }
  if (newRefresh) update.refresh_token = encrypt(newRefresh)
  await db.from('channels').update(update).eq('id', channel.id)
  channel.access_token = update.access_token as string
  channel.token_expires_at = update.token_expires_at as string
  return accessToken
}
