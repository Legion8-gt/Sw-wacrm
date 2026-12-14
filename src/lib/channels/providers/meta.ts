import { metaApiBase } from '@/lib/whatsapp/meta-version'
import { fetchJson } from './http'

// ============================================================
// Meta (Facebook Page + Instagram professional account) via the Graph
// API with Facebook Login. One Meta App serves WhatsApp, Messenger and
// Instagram; see docs/omnichannel.md for the one-time app setup.
// ============================================================

export const META_SCOPES = [
  'pages_show_list',
  'pages_manage_metadata',
  'pages_messaging',
  'pages_read_engagement',
  'pages_read_user_content',
  'pages_manage_engagement',
  'instagram_basic',
  'instagram_manage_messages',
  'instagram_manage_comments',
  'business_management',
]

/** Page webhook fields subscribed for each connected Page. */
export const PAGE_SUBSCRIBED_FIELDS = ['messages', 'messaging_postbacks', 'feed']

export function metaAuthorizeUrl(args: {
  appId: string
  redirectUri: string
  state: string
}): string {
  const version = metaApiBase().split('/').pop()
  const u = new URL(`https://www.facebook.com/${version}/dialog/oauth`)
  u.searchParams.set('client_id', args.appId)
  u.searchParams.set('redirect_uri', args.redirectUri)
  u.searchParams.set('state', args.state)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('scope', META_SCOPES.join(','))
  return u.toString()
}

export async function exchangeMetaCode(args: {
  appId: string
  appSecret: string
  redirectUri: string
  code: string
}): Promise<string> {
  const u = new URL(`${metaApiBase()}/oauth/access_token`)
  u.searchParams.set('client_id', args.appId)
  u.searchParams.set('client_secret', args.appSecret)
  u.searchParams.set('redirect_uri', args.redirectUri)
  u.searchParams.set('code', args.code)
  const short = await fetchJson<{ access_token: string }>('meta', u.toString())

  // Long-lived user token → Page tokens derived from it don't expire.
  const l = new URL(`${metaApiBase()}/oauth/access_token`)
  l.searchParams.set('grant_type', 'fb_exchange_token')
  l.searchParams.set('client_id', args.appId)
  l.searchParams.set('client_secret', args.appSecret)
  l.searchParams.set('fb_exchange_token', short.access_token)
  const long = await fetchJson<{ access_token: string }>('meta', l.toString())
  return long.access_token
}

export interface MetaPage {
  id: string
  name: string
  access_token: string
  instagram_business_account?: { id: string; username?: string; name?: string }
}

export async function listMetaPages(userToken: string): Promise<MetaPage[]> {
  const u = new URL(`${metaApiBase()}/me/accounts`)
  u.searchParams.set(
    'fields',
    'id,name,access_token,instagram_business_account{id,username,name}',
  )
  u.searchParams.set('limit', '100')
  u.searchParams.set('access_token', userToken)
  const res = await fetchJson<{ data: MetaPage[] }>('meta', u.toString())
  return res.data ?? []
}

export async function subscribePage(pageId: string, pageToken: string): Promise<void> {
  const u = new URL(`${metaApiBase()}/${pageId}/subscribed_apps`)
  u.searchParams.set('subscribed_fields', PAGE_SUBSCRIBED_FIELDS.join(','))
  u.searchParams.set('access_token', pageToken)
  await fetchJson('meta', u.toString(), { method: 'POST' })
}

export async function unsubscribePage(pageId: string, pageToken: string): Promise<void> {
  const u = new URL(`${metaApiBase()}/${pageId}/subscribed_apps`)
  u.searchParams.set('access_token', pageToken)
  await fetchJson('meta', u.toString(), { method: 'DELETE' })
}

/**
 * Messenger or Instagram Direct message, sent through the Page that
 * owns the conversation (Messenger Platform for Instagram). Standard
 * messaging is limited to 24h after the customer's last message.
 */
export async function sendMetaDirectMessage(args: {
  pageId: string
  pageToken: string
  recipientId: string
  text: string
}): Promise<string> {
  const res = await fetchJson<{ message_id?: string }>(
    'meta',
    `${metaApiBase()}/${args.pageId}/messages`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${args.pageToken}`,
      },
      body: JSON.stringify({
        recipient: { id: args.recipientId },
        messaging_type: 'RESPONSE',
        message: { text: args.text },
      }),
    },
  )
  return res.message_id ?? `meta_${Date.now()}`
}

/** Public reply under a Facebook Page comment. */
export async function replyFacebookComment(args: {
  commentId: string
  pageToken: string
  text: string
}): Promise<string> {
  const res = await fetchJson<{ id: string }>(
    'meta',
    `${metaApiBase()}/${args.commentId}/comments`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${args.pageToken}`,
      },
      body: JSON.stringify({ message: args.text }),
    },
  )
  return res.id
}

/** Public reply under an Instagram comment. */
export async function replyInstagramComment(args: {
  commentId: string
  pageToken: string
  text: string
}): Promise<string> {
  const res = await fetchJson<{ id: string }>(
    'meta',
    `${metaApiBase()}/${args.commentId}/replies`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${args.pageToken}`,
      },
      body: JSON.stringify({ message: args.text }),
    },
  )
  return res.id
}
