import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { publicOrigin, tiktokApp } from '@/lib/channels/config'
import { createOAuthState } from '@/lib/channels/oauth-state'
import { tiktokAuthorizeUrl } from '@/lib/channels/providers/tiktok'

export async function GET(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const app = tiktokApp()
    if (!app) {
      return NextResponse.redirect(
        `${publicOrigin(request)}/settings?tab=channels&error=tiktok_not_configured`,
      )
    }
    return NextResponse.redirect(
      tiktokAuthorizeUrl({
        appId: app.id,
        redirectUri: `${publicOrigin(request)}/api/channels/tiktok/callback`,
        state: createOAuthState({ accountId, userId, provider: 'tiktok' }),
      }),
    )
  } catch (err) {
    return toErrorResponse(err)
  }
}
