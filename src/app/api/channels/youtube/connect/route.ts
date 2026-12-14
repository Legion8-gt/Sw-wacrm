import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { googleClient, publicOrigin } from '@/lib/channels/config'
import { createOAuthState } from '@/lib/channels/oauth-state'
import { googleAuthorizeUrl } from '@/lib/channels/providers/youtube'

export async function GET(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const client = googleClient()
    if (!client) {
      return NextResponse.redirect(
        `${publicOrigin(request)}/settings?tab=channels&error=youtube_not_configured`,
      )
    }
    return NextResponse.redirect(
      googleAuthorizeUrl({
        clientId: client.id,
        redirectUri: `${publicOrigin(request)}/api/channels/youtube/callback`,
        state: createOAuthState({ accountId, userId, provider: 'youtube' }),
      }),
    )
  } catch (err) {
    return toErrorResponse(err)
  }
}
