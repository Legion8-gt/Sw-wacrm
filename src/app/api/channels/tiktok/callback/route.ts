import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { encrypt } from '@/lib/whatsapp/encryption'
import { publicOrigin, tiktokApp } from '@/lib/channels/config'
import { verifyOAuthState } from '@/lib/channels/oauth-state'
import { exchangeTiktokCode, getTiktokProfile } from '@/lib/channels/providers/tiktok'
import { upsertChannel } from '@/lib/channels/upsert'

export async function GET(request: Request) {
  const origin = publicOrigin(request)
  const back = (q: string) => NextResponse.redirect(`${origin}/settings?tab=channels&${q}`)
  const url = new URL(request.url)
  const state = verifyOAuthState(url.searchParams.get('state'), 'tiktok')
  if (!state) return back('error=invalid_state')
  if (url.searchParams.get('error')) return back('error=cancelled')
  // TikTok's Accounts API calls the parameter `auth_code`; Login Kit uses `code`.
  const code = url.searchParams.get('auth_code') ?? url.searchParams.get('code')
  const app = tiktokApp()
  if (!code || !app) return back('error=tiktok_not_configured')

  try {
    const tokens = await exchangeTiktokCode({
      appId: app.id,
      appSecret: app.secret,
      redirectUri: `${origin}/api/channels/tiktok/callback`,
      code,
    })
    const profile = await getTiktokProfile({
      accessToken: tokens.access_token,
      businessId: tokens.open_id,
    })
    const r = await upsertChannel(supabaseAdmin(), {
      accountId: state.accountId,
      userId: state.userId,
      type: 'tiktok',
      externalId: tokens.open_id,
      name: profile.displayName || (profile.username ? `@${profile.username}` : 'TikTok'),
      username: profile.username,
      accessToken: encrypt(tokens.access_token),
      refreshToken: encrypt(tokens.refresh_token),
      tokenExpiresAt: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
      // DMs need TikTok's separate Business Messaging approval.
      config: { comments: true, dm: false },
    })
    return back(r === 'conflict' ? 'error=already_connected' : 'connected=1')
  } catch (err) {
    console.error('[channels/tiktok] callback failed:', err)
    return back('error=tiktok_failed')
  }
}
