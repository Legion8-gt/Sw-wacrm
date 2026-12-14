import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { encrypt } from '@/lib/whatsapp/encryption'
import { metaAppId, metaAppSecret, publicOrigin } from '@/lib/channels/config'
import { verifyOAuthState } from '@/lib/channels/oauth-state'
import { exchangeMetaCode, listMetaPages, subscribePage } from '@/lib/channels/providers/meta'
import { upsertChannel } from '@/lib/channels/upsert'

export async function GET(request: Request) {
  const origin = publicOrigin(request)
  const back = (q: string) => NextResponse.redirect(`${origin}/settings?tab=channels&${q}`)
  const url = new URL(request.url)
  const state = verifyOAuthState(url.searchParams.get('state'), 'meta')
  if (!state) return back('error=invalid_state')
  if (url.searchParams.get('error')) return back('error=cancelled')
  const code = url.searchParams.get('code')
  const appId = metaAppId()
  const appSecret = metaAppSecret()
  if (!code || !appId || !appSecret) return back('error=meta_not_configured')

  try {
    const userToken = await exchangeMetaCode({
      appId,
      appSecret,
      redirectUri: `${origin}/api/channels/meta/callback`,
      code,
    })
    const pages = await listMetaPages(userToken)
    if (pages.length === 0) return back('error=no_pages')

    const db = supabaseAdmin()
    let connected = 0
    const conflicts: string[] = []
    for (const page of pages) {
      // Webhooks for this Page start flowing to our app.
      let subscribeError: string | null = null
      try {
        await subscribePage(page.id, page.access_token)
      } catch (err) {
        subscribeError = err instanceof Error ? err.message : String(err)
      }
      const fb = await upsertChannel(db, {
        accountId: state.accountId,
        userId: state.userId,
        type: 'facebook',
        externalId: page.id,
        name: page.name,
        username: null,
        accessToken: encrypt(page.access_token),
        config: { dm: true, comments: true },
        lastError: subscribeError,
      })
      if (fb === 'conflict') conflicts.push(page.name)
      else connected++

      const ig = page.instagram_business_account
      if (ig?.id) {
        const r = await upsertChannel(db, {
          accountId: state.accountId,
          userId: state.userId,
          type: 'instagram',
          externalId: ig.id,
          name: ig.name || ig.username || page.name,
          username: ig.username ?? null,
          accessToken: encrypt(page.access_token),
          config: { dm: true, comments: true, page_id: page.id },
          lastError: subscribeError,
        })
        if (r === 'conflict') conflicts.push(ig.username ?? ig.id)
        else connected++
      }
    }
    const q = new URLSearchParams({ connected: String(connected) })
    if (conflicts.length) q.set('conflicts', conflicts.join(', ').slice(0, 300))
    return back(q.toString())
  } catch (err) {
    console.error('[channels/meta] callback failed:', err)
    return back('error=meta_failed')
  }
}
