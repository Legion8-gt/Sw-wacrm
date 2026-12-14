import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { encrypt } from '@/lib/whatsapp/encryption'
import { googleClient, publicOrigin } from '@/lib/channels/config'
import { verifyOAuthState } from '@/lib/channels/oauth-state'
import { exchangeGoogleCode, listMyYoutubeChannels } from '@/lib/channels/providers/youtube'
import { upsertChannel } from '@/lib/channels/upsert'

export async function GET(request: Request) {
  const origin = publicOrigin(request)
  const back = (q: string) => NextResponse.redirect(`${origin}/settings?tab=channels&${q}`)
  const url = new URL(request.url)
  const state = verifyOAuthState(url.searchParams.get('state'), 'youtube')
  if (!state) return back('error=invalid_state')
  if (url.searchParams.get('error')) return back('error=cancelled')
  const code = url.searchParams.get('code')
  const client = googleClient()
  if (!code || !client) return back('error=youtube_not_configured')

  try {
    const tokens = await exchangeGoogleCode({
      clientId: client.id,
      clientSecret: client.secret,
      redirectUri: `${origin}/api/channels/youtube/callback`,
      code,
    })
    const channels = await listMyYoutubeChannels(tokens.access_token)
    if (channels.length === 0) return back('error=no_youtube_channel')

    const db = supabaseAdmin()
    let connected = 0
    const conflicts: string[] = []
    for (const ch of channels) {
      const r = await upsertChannel(db, {
        accountId: state.accountId,
        userId: state.userId,
        type: 'youtube',
        externalId: ch.id,
        name: ch.title,
        username: ch.customUrl ?? null,
        accessToken: encrypt(tokens.access_token),
        refreshToken: tokens.refresh_token ? encrypt(tokens.refresh_token) : null,
        tokenExpiresAt: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
        config: { comments: true, channel_url: `https://www.youtube.com/channel/${ch.id}` },
      })
      if (r === 'conflict') conflicts.push(ch.title)
      else connected++
    }
    const q = new URLSearchParams({ connected: String(connected) })
    if (conflicts.length) q.set('conflicts', conflicts.join(', ').slice(0, 300))
    return back(q.toString())
  } catch (err) {
    console.error('[channels/youtube] callback failed:', err)
    return back('error=youtube_failed')
  }
}
