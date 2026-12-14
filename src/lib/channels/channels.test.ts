import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createOAuthState, verifyOAuthState } from './oauth-state'
import { isOriginAllowed, sanitizeWidgetConfig, VISITOR_ID } from './web-widget'
import { acquisitionChannelFor, channelTypeOf, isCommentChannel } from './types'
import { menuAsText } from './engine-route'

describe('oauth state', () => {
  const prev = process.env.CHANNELS_STATE_SECRET
  beforeEach(() => {
    process.env.CHANNELS_STATE_SECRET = 'test-secret'
  })
  afterEach(() => {
    process.env.CHANNELS_STATE_SECRET = prev
  })

  it('round-trips and binds the provider', () => {
    const s = createOAuthState({ accountId: 'a1', userId: 'u1', provider: 'meta' })
    expect(verifyOAuthState(s, 'meta')).toEqual({ accountId: 'a1', userId: 'u1', provider: 'meta' })
    expect(verifyOAuthState(s, 'youtube')).toBeNull()
  })

  it('rejects tampering and expiry', () => {
    const s = createOAuthState({ accountId: 'a1', userId: 'u1', provider: 'meta' }, 1_000)
    expect(verifyOAuthState(s, 'meta', 1_000 + 16 * 60_000)).toBeNull()
    const [body, sig] = createOAuthState({ accountId: 'a1', userId: 'u1', provider: 'meta' }).split('.')
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), a: 'victim' }),
    ).toString('base64url')
    expect(verifyOAuthState(`${forged}.${sig}`, 'meta')).toBeNull()
    expect(verifyOAuthState('garbage', 'meta')).toBeNull()
    expect(verifyOAuthState(null, 'meta')).toBeNull()
  })
})

describe('web widget config', () => {
  it('fills defaults and drops junk', () => {
    const c = sanitizeWidgetConfig({ color: 'red', title: '  ', allowed_origins: ['tokoku.com', 'javascript:alert(1)', 5] })
    expect(c.color).toBe('#f97316')
    expect(c.title).toBe('Chat dengan kami')
    expect(c.allowed_origins).toEqual(['https://tokoku.com'])
  })

  it('enforces the origin allow-list only when set', () => {
    const open = sanitizeWidgetConfig({})
    expect(isOriginAllowed(open, null)).toBe(true)
    const locked = sanitizeWidgetConfig({ allowed_origins: ['https://tokoku.com'] })
    expect(isOriginAllowed(locked, 'https://tokoku.com')).toBe(true)
    expect(isOriginAllowed(locked, 'https://evil.com')).toBe(false)
    expect(isOriginAllowed(locked, null)).toBe(false)
  })

  it('accepts only long random visitor ids', () => {
    expect(VISITOR_ID.test('v_' + 'a'.repeat(48))).toBe(true)
    expect(VISITOR_ID.test('v_short')).toBe(false)
    expect(VISITOR_ID.test('abc')).toBe(false)
  })
})

describe('channel vocabulary', () => {
  it('maps threads to connected channel types and lead sources', () => {
    expect(channelTypeOf('instagram_comment')).toBe('instagram')
    expect(channelTypeOf('youtube_comment')).toBe('youtube')
    expect(channelTypeOf('whatsapp')).toBeNull()
    expect(acquisitionChannelFor('web')).toBe('website')
    expect(acquisitionChannelFor('facebook_comment')).toBe('facebook')
    expect(isCommentChannel('tiktok')).toBe(true)
    expect(isCommentChannel('instagram')).toBe(false)
  })

  it('renders menus as numbered text for non-WhatsApp channels', () => {
    expect(menuAsText('Pilih:', ['Harga', 'Lokasi'])).toBe('Pilih:\n\n1. Harga\n2. Lokasi')
    expect(menuAsText('Halo', [])).toBe('Halo')
  })
})
