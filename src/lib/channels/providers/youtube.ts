import { fetchJson } from './http'

// ============================================================
// YouTube Data API v3. YouTube has no DMs and no comment webhooks, so
// comments are POLLED (see /api/channels/poll) and replies are posted
// as public replies to the comment thread.
//
// Quota: commentThreads.list costs 1 unit, comments.insert 50 units
// (default quota 10,000 units/day per Google Cloud project).
// ============================================================

export const YOUTUBE_SCOPES = ['https://www.googleapis.com/auth/youtube.force-ssl']

const API = 'https://www.googleapis.com/youtube/v3'

export function googleAuthorizeUrl(args: {
  clientId: string
  redirectUri: string
  state: string
}): string {
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  u.searchParams.set('client_id', args.clientId)
  u.searchParams.set('redirect_uri', args.redirectUri)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('scope', YOUTUBE_SCOPES.join(' '))
  u.searchParams.set('access_type', 'offline')
  u.searchParams.set('prompt', 'consent')
  u.searchParams.set('include_granted_scopes', 'true')
  u.searchParams.set('state', args.state)
  return u.toString()
}

export interface GoogleTokens {
  access_token: string
  refresh_token?: string
  expires_in: number
}

export async function exchangeGoogleCode(args: {
  clientId: string
  clientSecret: string
  redirectUri: string
  code: string
}): Promise<GoogleTokens> {
  return fetchJson<GoogleTokens>('youtube', 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: args.clientId,
      client_secret: args.clientSecret,
      redirect_uri: args.redirectUri,
      code: args.code,
      grant_type: 'authorization_code',
    }).toString(),
  })
}

export async function refreshGoogleToken(args: {
  clientId: string
  clientSecret: string
  refreshToken: string
}): Promise<GoogleTokens> {
  return fetchJson<GoogleTokens>('youtube', 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: args.clientId,
      client_secret: args.clientSecret,
      refresh_token: args.refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
  })
}

export interface YoutubeChannelInfo {
  id: string
  title: string
  customUrl?: string
}

export async function listMyYoutubeChannels(accessToken: string): Promise<YoutubeChannelInfo[]> {
  const res = await fetchJson<{
    items?: { id: string; snippet: { title: string; customUrl?: string } }[]
  }>('youtube', `${API}/channels?part=snippet&mine=true`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  return (res.items ?? []).map((i) => ({
    id: i.id,
    title: i.snippet.title,
    customUrl: i.snippet.customUrl,
  }))
}

export interface YoutubeComment {
  threadId: string
  commentId: string
  videoId: string | null
  authorChannelId: string | null
  authorName: string
  authorUrl: string | null
  text: string
  publishedAt: string
}

/** Newest-first top-level comments on all of the channel's videos. */
export async function listRecentYoutubeComments(args: {
  accessToken: string
  channelId: string
  maxResults?: number
}): Promise<YoutubeComment[]> {
  const u = new URL(`${API}/commentThreads`)
  u.searchParams.set('part', 'snippet')
  u.searchParams.set('allThreadsRelatedToChannelId', args.channelId)
  u.searchParams.set('order', 'time')
  u.searchParams.set('textFormat', 'plainText')
  u.searchParams.set('maxResults', String(args.maxResults ?? 50))
  const res = await fetchJson<{
    items?: {
      id: string
      snippet: {
        videoId?: string
        topLevelComment: {
          id: string
          snippet: {
            authorDisplayName: string
            authorChannelUrl?: string
            authorChannelId?: { value: string }
            textOriginal?: string
            textDisplay?: string
            publishedAt: string
          }
        }
      }
    }[]
  }>('youtube', u.toString(), { headers: { Authorization: `Bearer ${args.accessToken}` } })
  return (res.items ?? []).map((t) => {
    const s = t.snippet.topLevelComment.snippet
    return {
      threadId: t.id,
      commentId: t.snippet.topLevelComment.id,
      videoId: t.snippet.videoId ?? null,
      authorChannelId: s.authorChannelId?.value ?? null,
      authorName: s.authorDisplayName,
      authorUrl: s.authorChannelUrl ?? null,
      text: s.textOriginal ?? s.textDisplay ?? '',
      publishedAt: s.publishedAt,
    }
  })
}

export async function replyYoutubeComment(args: {
  accessToken: string
  parentId: string
  text: string
}): Promise<string> {
  const res = await fetchJson<{ id: string }>('youtube', `${API}/comments?part=snippet`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${args.accessToken}`,
    },
    body: JSON.stringify({ snippet: { parentId: args.parentId, textOriginal: args.text } }),
  })
  return res.id
}
