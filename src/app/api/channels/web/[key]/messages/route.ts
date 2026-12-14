import { NextResponse, after } from 'next/server'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { checkRateLimit, getClientIp } from '@/lib/rate-limit'
import { ingestChannelMessage } from '@/lib/channels/inbound'
import { loadChannelByExternal } from '@/lib/channels/store'
import {
  VISITOR_ID,
  corsHeaders,
  isOriginAllowed,
  publicWidgetConfig,
  sanitizeWidgetConfig,
} from '@/lib/channels/web-widget'

// Public endpoint used by /chat-widget.js on the client's website.
//   GET  ?visitor=v_…&after=ISO → widget settings + this visitor's messages
//   POST { visitor, text, name?, email?, phone?, page_url?, referrer?, utm? }
// The visitor id is a random secret kept in the visitor's browser;
// knowing it is what lets a browser read that one chat.

type Ctx = { params: Promise<{ key: string }> }

const MAX_TEXT = 4000

async function resolve(request: Request, key: string) {
  const origin = request.headers.get('origin')
  if (!/^wk_[A-Za-z0-9_-]{8,40}$/.test(key)) return { error: 'not_found' as const, origin }
  const channel = await loadChannelByExternal(supabaseAdmin(), 'web', key)
  if (!channel || channel.status === 'disconnected') return { error: 'not_found' as const, origin }
  const config = sanitizeWidgetConfig(channel.config ?? {})
  if (!config.dm) return { error: 'not_found' as const, origin }
  if (!isOriginAllowed(config, origin)) return { error: 'forbidden' as const, origin }
  return { channel, config, origin }
}

function json(body: unknown, status: number, origin: string | null) {
  return NextResponse.json(body, { status, headers: corsHeaders(origin) })
}

export const maxDuration = 60

export async function OPTIONS(request: Request) {
  return new Response(null, { status: 204, headers: corsHeaders(request.headers.get('origin')) })
}

export async function GET(request: Request, { params }: Ctx) {
  const { key } = await params
  const r = await resolve(request, key)
  if ('error' in r) return json({ error: r.error }, r.error === 'forbidden' ? 403 : 404, r.origin)

  const ip = getClientIp(request)
  if (!checkRateLimit(`webchat-get:${ip}`, { limit: 120, windowMs: 60_000 }).success) {
    return json({ error: 'rate_limited' }, 429, r.origin)
  }

  const url = new URL(request.url)
  const visitor = url.searchParams.get('visitor') ?? ''
  const after = url.searchParams.get('after')
  const base = { config: publicWidgetConfig(r.config), messages: [] as unknown[] }
  if (!VISITOR_ID.test(visitor)) return json(base, 200, r.origin)

  const db = supabaseAdmin()
  const { data: identity } = await db
    .from('contact_identities')
    .select('contact_id')
    .eq('account_id', r.channel.account_id)
    .eq('channel_type', 'web')
    .eq('external_id', visitor)
    .maybeSingle()
  if (!identity) return json(base, 200, r.origin)

  const { data: conv } = await db
    .from('conversations')
    .select('id')
    .eq('account_id', r.channel.account_id)
    .eq('contact_id', identity.contact_id)
    .eq('channel', 'web')
    .maybeSingle()
  if (!conv) return json(base, 200, r.origin)

  let q = db
    .from('messages')
    .select('id, sender_type, content_text, created_at')
    .eq('conversation_id', conv.id)
    .in('sender_type', ['customer', 'agent', 'bot'])
    .order('created_at', { ascending: true })
    .limit(200)
  if (after && Number.isFinite(Date.parse(after))) q = q.gt('created_at', after)
  const { data: rows } = await q
  return json(
    {
      ...base,
      messages: (rows ?? []).map((m) => ({
        id: m.id,
        from: m.sender_type === 'customer' ? 'me' : 'agent',
        text: m.content_text ?? '',
        at: m.created_at,
      })),
    },
    200,
    r.origin,
  )
}

export async function POST(request: Request, { params }: Ctx) {
  const { key } = await params
  const r = await resolve(request, key)
  if ('error' in r) return json({ error: r.error }, r.error === 'forbidden' ? 403 : 404, r.origin)

  const ip = getClientIp(request)
  if (!checkRateLimit(`webchat-post:${ip}`, { limit: 20, windowMs: 60_000 }).success) {
    return json({ error: 'rate_limited' }, 429, r.origin)
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return json({ error: 'bad_request' }, 400, r.origin)
  const visitor = typeof body.visitor === 'string' ? body.visitor : ''
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!VISITOR_ID.test(visitor) || !text) return json({ error: 'bad_request' }, 400, r.origin)
  if (!checkRateLimit(`webchat-visitor:${visitor}`, { limit: 10, windowMs: 60_000 }).success) {
    return json({ error: 'rate_limited' }, 429, r.origin)
  }

  const s = (v: unknown, max: number) =>
    typeof v === 'string' && v.trim() ? Array.from(v.trim()).slice(0, max).join('') : null
  const utm = (body.utm && typeof body.utm === 'object' ? body.utm : {}) as Record<string, unknown>
  const email = s(body.email, 200)
  const channel = r.channel
  // The AI first reply can take a few seconds; answer the browser now
  // and let the widget's poll pick the reply up.
  after(async () => {
    const result = await ingestChannelMessage({
      channel,
      conversationChannel: 'web',
      sender: {
        externalId: visitor,
        name: s(body.name, 120) ?? `Visitor ${visitor.slice(2, 8)}`,
        email: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null,
        phone: s(body.phone, 30),
      },
      message: {
        externalId: `web_in_${crypto.randomUUID()}`,
        text: Array.from(text).slice(0, MAX_TEXT).join(''),
        campaign: s(utm.utm_campaign, 200) ?? s(utm.utm_source, 200),
        metadata: {
          page_url: s(body.page_url, 1000),
          referrer: s(body.referrer, 1000),
          utm_source: s(utm.utm_source, 200),
          utm_medium: s(utm.utm_medium, 200),
          utm_campaign: s(utm.utm_campaign, 200),
        },
      },
    })
    if (result.status === 'error') console.error('[webchat] ingest failed for', channel.id)
  })
  return json({ ok: true }, 200, r.origin)
}
