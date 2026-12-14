import { parseAppSecrets } from '@/lib/whatsapp/webhook-signature'

// Operator-level app credentials (set once by whoever runs this CRM,
// not by each client). See docs/omnichannel.md.

export interface ProviderStatus {
  meta: boolean
  youtube: boolean
  tiktok: boolean
}

export function metaAppId(): string | null {
  return process.env.META_APP_ID?.trim() || null
}

/** The secret of the app that owns META_APP_ID (first entry of the list). */
export function metaAppSecret(): string | null {
  return (
    process.env.META_CHANNELS_APP_SECRET?.trim() ||
    parseAppSecrets(process.env.META_APP_SECRET)[0] ||
    null
  )
}

export function metaChannelsVerifyToken(): string | null {
  return process.env.META_CHANNELS_VERIFY_TOKEN?.trim() || null
}

export function googleClient(): { id: string; secret: string } | null {
  const id = process.env.GOOGLE_CLIENT_ID?.trim()
  const secret = process.env.GOOGLE_CLIENT_SECRET?.trim()
  return id && secret ? { id, secret } : null
}

export function tiktokApp(): { id: string; secret: string } | null {
  const id = process.env.TIKTOK_APP_ID?.trim()
  const secret = process.env.TIKTOK_APP_SECRET?.trim()
  return id && secret ? { id, secret } : null
}

export function providerStatus(): ProviderStatus {
  return {
    meta: !!(metaAppId() && metaAppSecret()),
    youtube: !!googleClient(),
    tiktok: !!tiktokApp(),
  }
}

/**
 * Public origin used in OAuth redirect URIs and the widget snippet.
 * Must match exactly what is registered with Meta/Google/TikTok, so the
 * configured site URL wins over the request's own origin.
 */
export function publicOrigin(request?: Request): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, '')
  if (configured) return configured
  if (request) return new URL(request.url).origin
  return 'http://localhost:3000'
}
