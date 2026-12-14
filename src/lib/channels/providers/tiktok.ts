import { fetchJson, ProviderError } from './http'

// ============================================================
// TikTok — the most limited channel.
//
// * Comments on the business account's own videos: TikTok API for
//   Business, "TikTok Accounts" product (organic). Read + reply. No
//   webhooks for comments, so they are POLLED like YouTube.
// * Direct messages: "Business Messaging API" — invite/approval only,
//   not available for accounts registered in the EEA, Switzerland or
//   the UK, business accounts only. Not wired here yet; the structure
//   below is ready for it once the app is approved.
//
// Endpoint paths follow the TikTok API for Business v1.3 docs; they are
// NOT verified against a live app (no approved credentials were
// available while building this). Override the base with
// TIKTOK_API_BASE if TikTok moves them. See docs/omnichannel.md.
// ============================================================

export const TIKTOK_SCOPES = [
  'user.info.basic',
  'user.info.username',
  'video.list',
  'comment.list',
  'comment.list.manage',
]

function apiBase(): string {
  return (process.env.TIKTOK_API_BASE?.trim() || 'https://business-api.tiktok.com/open_api/v1.3').replace(/\/+$/, '')
}

export function tiktokAuthorizeUrl(args: {
  appId: string
  redirectUri: string
  state: string
}): string {
  const base = process.env.TIKTOK_AUTH_URL?.trim() || 'https://www.tiktok.com/v2/auth/authorize/'
  const u = new URL(base)
  u.searchParams.set('client_key', args.appId)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('scope', TIKTOK_SCOPES.join(','))
  u.searchParams.set('redirect_uri', args.redirectUri)
  u.searchParams.set('state', args.state)
  return u.toString()
}

interface TiktokEnvelope<T> {
  code: number
  message: string
  data?: T
}

function unwrap<T>(res: TiktokEnvelope<T>): T {
  if (res.code !== 0 || !res.data) {
    throw new ProviderError('tiktok', 400, res.message || `TikTok error ${res.code}`)
  }
  return res.data
}

export interface TiktokTokens {
  open_id: string
  access_token: string
  refresh_token: string
  expires_in: number
  refresh_token_expires_in?: number
}

export async function exchangeTiktokCode(args: {
  appId: string
  appSecret: string
  redirectUri: string
  code: string
}): Promise<TiktokTokens> {
  return unwrap(
    await fetchJson<TiktokEnvelope<TiktokTokens>>('tiktok', `${apiBase()}/tt_user/oauth2/token/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: args.appId,
        client_secret: args.appSecret,
        grant_type: 'authorization_code',
        auth_code: args.code,
        redirect_uri: args.redirectUri,
      }),
    }),
  )
}

export async function refreshTiktokToken(args: {
  appId: string
  appSecret: string
  refreshToken: string
}): Promise<TiktokTokens> {
  return unwrap(
    await fetchJson<TiktokEnvelope<TiktokTokens>>(
      'tiktok',
      `${apiBase()}/tt_user/oauth2/refresh_token/`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: args.appId,
          client_secret: args.appSecret,
          grant_type: 'refresh_token',
          refresh_token: args.refreshToken,
        }),
      },
    ),
  )
}

export async function getTiktokProfile(args: {
  accessToken: string
  businessId: string
}): Promise<{ username: string | null; displayName: string | null }> {
  const u = new URL(`${apiBase()}/business/get/`)
  u.searchParams.set('business_id', args.businessId)
  u.searchParams.set('fields', JSON.stringify(['username', 'display_name']))
  try {
    const data = unwrap(
      await fetchJson<TiktokEnvelope<{ username?: string; display_name?: string }>>(
        'tiktok',
        u.toString(),
        { headers: { 'Access-Token': args.accessToken } },
      ),
    )
    return { username: data.username ?? null, displayName: data.display_name ?? null }
  } catch {
    return { username: null, displayName: null }
  }
}

export interface TiktokVideo {
  item_id: string
  caption?: string
  create_time?: number
}

export async function listTiktokVideos(args: {
  accessToken: string
  businessId: string
  max?: number
}): Promise<TiktokVideo[]> {
  const u = new URL(`${apiBase()}/business/video/list/`)
  u.searchParams.set('business_id', args.businessId)
  u.searchParams.set('fields', JSON.stringify(['item_id', 'caption', 'create_time']))
  u.searchParams.set('max_count', String(args.max ?? 10))
  const data = unwrap(
    await fetchJson<TiktokEnvelope<{ videos?: TiktokVideo[] }>>('tiktok', u.toString(), {
      headers: { 'Access-Token': args.accessToken },
    }),
  )
  return data.videos ?? []
}

export interface TiktokComment {
  comment_id: string
  video_id: string
  user_id: string
  username?: string
  display_name?: string
  text: string
  create_time: number
  owner?: boolean
}

export async function listTiktokComments(args: {
  accessToken: string
  businessId: string
  videoId: string
}): Promise<TiktokComment[]> {
  const u = new URL(`${apiBase()}/business/comment/list/`)
  u.searchParams.set('business_id', args.businessId)
  u.searchParams.set('video_id', args.videoId)
  u.searchParams.set('sort_field', 'create_time')
  u.searchParams.set('sort_order', 'desc')
  u.searchParams.set('max_count', '30')
  const data = unwrap(
    await fetchJson<TiktokEnvelope<{ comments?: TiktokComment[] }>>('tiktok', u.toString(), {
      headers: { 'Access-Token': args.accessToken },
    }),
  )
  return data.comments ?? []
}

export async function replyTiktokComment(args: {
  accessToken: string
  businessId: string
  videoId: string
  commentId: string
  text: string
}): Promise<string> {
  const data = unwrap(
    await fetchJson<TiktokEnvelope<{ comment_id?: string }>>(
      'tiktok',
      `${apiBase()}/business/comment/reply/create/`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Access-Token': args.accessToken },
        body: JSON.stringify({
          business_id: args.businessId,
          video_id: args.videoId,
          comment_id: args.commentId,
          text: args.text,
        }),
      },
    ),
  )
  return data.comment_id ?? `tt_${Date.now()}`
}
