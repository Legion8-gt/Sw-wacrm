import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { metaAppId, metaAppSecret, publicOrigin } from '@/lib/channels/config'
import { createOAuthState } from '@/lib/channels/oauth-state'
import { metaAuthorizeUrl } from '@/lib/channels/providers/meta'

// "Hubungkan Meta": send the admin to Facebook Login, where they pick
// the Pages (and the Instagram accounts linked to them) to connect.
export async function GET(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const appId = metaAppId()
    if (!appId || !metaAppSecret()) {
      return NextResponse.redirect(
        `${publicOrigin(request)}/settings?tab=channels&error=meta_not_configured`,
      )
    }
    const state = createOAuthState({ accountId, userId, provider: 'meta' })
    return NextResponse.redirect(
      metaAuthorizeUrl({
        appId,
        redirectUri: `${publicOrigin(request)}/api/channels/meta/callback`,
        state,
      }),
    )
  } catch (err) {
    return toErrorResponse(err)
  }
}
