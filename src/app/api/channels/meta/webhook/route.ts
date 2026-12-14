import { NextResponse, after } from 'next/server'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import {
  verifyMetaWebhookSignature,
  verifyTokenMatches,
} from '@/lib/whatsapp/webhook-signature'
import { metaChannelsVerifyToken } from '@/lib/channels/config'
import { parseMetaWebhook, type ParsedMetaEvent } from '@/lib/channels/meta-webhook'
import { ingestChannelMessage } from '@/lib/channels/inbound'
import { decryptToken, loadChannelByExternal } from '@/lib/channels/store'
import { metaApiBase } from '@/lib/whatsapp/meta-version'

// Messenger + Instagram webhook (Page DMs, Page comments, IG DMs, IG
// comments). Configure this URL in the Meta App for the "Messenger"
// and "Instagram" products; WhatsApp keeps /api/whatsapp/webhook.

export const maxDuration = 60

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const mode = searchParams.get('hub.mode')
  const challenge = searchParams.get('hub.challenge')
  const token = searchParams.get('hub.verify_token')
  const expected = metaChannelsVerifyToken()
  if (mode === 'subscribe' && challenge && token && expected && verifyTokenMatches(expected, token)) {
    return new Response(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } })
  }
  return NextResponse.json({ error: 'Verification failed' }, { status: 403 })
}

export async function POST(request: Request) {
  const rawBody = await readCappedBody(request)
  if (rawBody === null) {
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  }
  const signer = verifyMetaWebhookSignature(rawBody, request.headers.get('x-hub-signature-256'))
  if (!signer) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }
  let body: unknown
  try {
    body = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const events = parseMetaWebhook(body)
  if (events.length > 0) {
    after(async () => {
      for (const ev of events) {
        try {
          await handleEvent(ev)
        } catch (err) {
          console.error('[channels/meta] event failed:', err)
        }
      }
    })
  }
  return NextResponse.json({ status: 'received' })
}

async function handleEvent(ev: ParsedMetaEvent): Promise<void> {
  const db = supabaseAdmin()
  const channel = await loadChannelByExternal(db, ev.channelType, ev.assetId)
  if (!channel || channel.status === 'disconnected') return

  const cfg = channel.config ?? {}
  const isComment = ev.conversationChannel.endsWith('_comment')
  if (isComment && cfg.comments === false) return
  if (!isComment && cfg.dm === false) return

  const sender = { ...ev.sender }
  if (!sender.name && !sender.username) {
    const profile = await fetchProfileIfNew(db, channel.account_id, ev, decryptToken(channel.access_token))
    if (profile) Object.assign(sender, profile)
  }

  await ingestChannelMessage({
    channel,
    conversationChannel: ev.conversationChannel,
    sender,
    message: { ...ev.message, campaign: null },
    db,
  })
}

/** Name/username for a first-time DM sender (Graph user profile API). */
async function fetchProfileIfNew(
  db: ReturnType<typeof supabaseAdmin>,
  accountId: string,
  ev: ParsedMetaEvent,
  token: string | null,
): Promise<{ name?: string | null; username?: string | null } | null> {
  if (!token) return null
  const { data } = await db
    .from('contact_identities')
    .select('id')
    .eq('account_id', accountId)
    .eq('channel_type', ev.channelType)
    .eq('external_id', ev.sender.externalId)
    .maybeSingle()
  if (data) return null
  try {
    const fields = ev.channelType === 'instagram' ? 'name,username' : 'first_name,last_name,name'
    const res = await fetch(
      `${metaApiBase()}/${encodeURIComponent(ev.sender.externalId)}?fields=${fields}`,
      { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) },
    )
    if (!res.ok) return null
    const p = (await res.json()) as Record<string, string | undefined>
    return {
      name: p.name ?? ([p.first_name, p.last_name].filter(Boolean).join(' ') || null),
      username: p.username ?? null,
    }
  } catch {
    return null
  }
}
