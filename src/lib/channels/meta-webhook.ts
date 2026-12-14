import type { ConversationChannel } from './types'

// ============================================================
// Pure parser for Messenger / Instagram webhook deliveries
// (object = "page" | "instagram"). Kept free of I/O so it can be unit
// tested against Meta's documented payloads.
//
//   page.messaging[]           → Facebook Messenger DM
//   page.changes[feed/comment] → Facebook Page comment
//   instagram.messaging[]      → Instagram Direct DM
//   instagram.changes[comments]→ Instagram comment
//
// Echoes of our own sends, our own comments, edits/deletes and
// non-message events (reads, deliveries, reactions) are dropped.
// ============================================================

export interface ParsedMetaEvent {
  /** `channels.type` + `channels.external_id` that receives this event. */
  channelType: 'facebook' | 'instagram'
  assetId: string
  conversationChannel: ConversationChannel
  sender: { externalId: string; name?: string | null; username?: string | null }
  message: {
    externalId: string
    text: string | null
    contentType: 'text' | 'image' | 'video' | 'audio' | 'document'
    mediaUrl: string | null
    metadata: Record<string, unknown>
    receivedAt: string
  }
}

type Json = Record<string, unknown>

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

function toIso(ts: unknown): string {
  if (typeof ts === 'number') {
    // Messenger uses ms; feed changes use seconds.
    return new Date(ts > 1e12 ? ts : ts * 1000).toISOString()
  }
  if (typeof ts === 'string' && ts) {
    const n = Number(ts)
    if (Number.isFinite(n)) return toIso(n)
    const d = Date.parse(ts)
    if (Number.isFinite(d)) return new Date(d).toISOString()
  }
  return new Date().toISOString()
}

const ATTACHMENT_TYPES: Record<string, ParsedMetaEvent['message']['contentType']> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  file: 'document',
}

export function parseMetaWebhook(body: unknown): ParsedMetaEvent[] {
  if (!body || typeof body !== 'object') return []
  const b = body as Json
  const object = b.object
  if (object !== 'page' && object !== 'instagram') return []
  const channelType = object === 'page' ? 'facebook' : 'instagram'
  const entries = Array.isArray(b.entry) ? (b.entry as Json[]) : []
  const out: ParsedMetaEvent[] = []

  for (const entry of entries) {
    const assetId = str(entry.id)
    if (!assetId) continue

    // ---- Direct messages ----
    const messaging = Array.isArray(entry.messaging) ? (entry.messaging as Json[]) : []
    for (const ev of messaging) {
      const msg = ev.message as Json | undefined
      if (!msg) continue
      if (msg.is_echo || msg.is_deleted || msg.is_unsupported) continue
      const senderId = str((ev.sender as Json | undefined)?.id)
      const mid = str(msg.mid)
      if (!senderId || !mid || senderId === assetId) continue

      let text = str(msg.text)
      let contentType: ParsedMetaEvent['message']['contentType'] = 'text'
      let mediaUrl: string | null = null
      const attachments = Array.isArray(msg.attachments) ? (msg.attachments as Json[]) : []
      if (attachments.length > 0) {
        const a = attachments[0]
        const t = str(a.type) ?? ''
        const url = str((a.payload as Json | undefined)?.url)
        if (ATTACHMENT_TYPES[t] && url) {
          contentType = ATTACHMENT_TYPES[t]
          mediaUrl = url
        } else if (!text) {
          // share, story_mention, ig_reel, template… keep a readable note.
          text = url ? `[${t || 'attachment'}] ${url}` : `[${t || 'attachment'}]`
        }
      }
      const replyTo = (msg.reply_to as Json | undefined) ?? null
      out.push({
        channelType,
        assetId,
        conversationChannel: channelType,
        sender: { externalId: senderId },
        message: {
          externalId: mid,
          text,
          contentType,
          mediaUrl,
          metadata: {
            ...(replyTo?.story ? { story: replyTo.story } : {}),
            ...(ev.referral ? { referral: ev.referral } : {}),
          },
          receivedAt: toIso(ev.timestamp),
        },
      })
    }

    // ---- Comments ----
    const changes = Array.isArray(entry.changes) ? (entry.changes as Json[]) : []
    for (const ch of changes) {
      const field = ch.field
      const v = (ch.value as Json | undefined) ?? {}

      if (object === 'page' && field === 'feed') {
        if (v.item !== 'comment' || v.verb !== 'add') continue
        const from = (v.from as Json | undefined) ?? {}
        const fromId = str(from.id)
        const commentId = str(v.comment_id)
        if (!fromId || !commentId || fromId === assetId) continue
        out.push({
          channelType,
          assetId,
          conversationChannel: 'facebook_comment',
          sender: { externalId: fromId, name: str(from.name) },
          message: {
            externalId: commentId,
            text: str(v.message),
            contentType: 'text',
            mediaUrl: str(v.photo),
            metadata: {
              comment_id: commentId,
              post_id: str(v.post_id),
              parent_id: str(v.parent_id),
              permalink: str((v.post as Json | undefined)?.permalink_url),
            },
            receivedAt: toIso(v.created_time),
          },
        })
      }

      if (object === 'instagram' && (field === 'comments' || field === 'live_comments')) {
        const from = (v.from as Json | undefined) ?? {}
        const fromId = str(from.id)
        const commentId = str(v.id)
        if (!fromId || !commentId || fromId === assetId) continue
        const media = (v.media as Json | undefined) ?? {}
        out.push({
          channelType,
          assetId,
          conversationChannel: 'instagram_comment',
          sender: { externalId: fromId, username: str(from.username) },
          message: {
            externalId: commentId,
            text: str(v.text),
            contentType: 'text',
            mediaUrl: null,
            metadata: {
              comment_id: commentId,
              post_id: str(media.id),
              media_type: str(media.media_product_type),
              parent_id: str(v.parent_id),
            },
            receivedAt: toIso(entry.time),
          },
        })
      }
    }
  }
  return out
}
