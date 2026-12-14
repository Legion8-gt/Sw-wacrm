import crypto from 'node:crypto'

// Signed, short-lived OAuth `state`: binds the provider callback to the
// account + user that clicked "Hubungkan", so a forged callback can't
// attach someone's Page to another tenant.

const MAX_AGE_MS = 15 * 60 * 1000

function secret(): string {
  const s =
    process.env.CHANNELS_STATE_SECRET ||
    process.env.ENCRYPTION_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!s) throw new Error('No secret available to sign OAuth state')
  return s
}

export interface OAuthStatePayload {
  accountId: string
  userId: string
  provider: 'meta' | 'youtube' | 'tiktok'
}

function sign(body: string): string {
  return crypto.createHmac('sha256', secret()).update(body).digest('base64url')
}

export function createOAuthState(p: OAuthStatePayload, now = Date.now()): string {
  const body = Buffer.from(
    JSON.stringify({ a: p.accountId, u: p.userId, p: p.provider, t: now, n: crypto.randomBytes(8).toString('hex') }),
  ).toString('base64url')
  return `${body}.${sign(body)}`
}

export function verifyOAuthState(
  state: string | null,
  provider: OAuthStatePayload['provider'],
  now = Date.now(),
): OAuthStatePayload | null {
  if (!state) return null
  const [body, sig] = state.split('.')
  if (!body || !sig) return null
  const expected = sign(body)
  const a = Buffer.from(sig)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (parsed.p !== provider) return null
    if (typeof parsed.t !== 'number' || now - parsed.t > MAX_AGE_MS || parsed.t > now + 60_000) return null
    if (typeof parsed.a !== 'string' || typeof parsed.u !== 'string') return null
    return { accountId: parsed.a, userId: parsed.u, provider }
  } catch {
    return null
  }
}
