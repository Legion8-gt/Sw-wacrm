import type { SupabaseClient } from '@supabase/supabase-js'
import crypto from 'node:crypto'
import {
  replyFacebookComment,
  replyInstagramComment,
  sendMetaDirectMessage,
} from './providers/meta'
import { replyYoutubeComment } from './providers/youtube'
import { replyTiktokComment } from './providers/tiktok'
import { getAccessToken, loadChannelById, markChannelError } from './store'
import {
  channelTypeOf,
  isConversationChannel,
  maxTextLength,
  type ConversationChannel,
} from './types'
import { ProviderError } from './providers/http'

// ============================================================
// Outbound for every non-WhatsApp channel. Called by the dashboard
// composer and public API (send-message.ts), the AI auto-reply and the
// flow/automation engines whenever the thread is not WhatsApp.
// ============================================================

export class ChannelSendError extends Error {
  readonly status: number
  readonly code: string
  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = 'ChannelSendError'
    this.code = code
    this.status = status
  }
}

export interface ConversationChannelInfo {
  channel: ConversationChannel
  channelId: string | null
  contactId: string
}

/** The thread's channel, account-scoped. Null when the conversation is missing. */
export async function getConversationChannel(
  db: SupabaseClient,
  accountId: string,
  conversationId: string,
): Promise<ConversationChannelInfo | null> {
  const { data } = await db
    .from('conversations')
    .select('channel, channel_id, contact_id')
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (!data) return null
  const channel = isConversationChannel(data.channel) ? data.channel : 'whatsapp'
  return {
    channel,
    channelId: (data.channel_id as string | null) ?? null,
    contactId: data.contact_id as string,
  }
}

export interface ChannelSendArgs {
  accountId: string
  conversationId: string
  text: string
  senderType: 'agent' | 'bot'
  senderId?: string | null
  aiGenerated?: boolean
  replyToMessageId?: string | null
}

export interface ChannelSendResult {
  messageId: string
  externalId: string
}

/**
 * Deliver `text` to the customer on the thread's own channel, then
 * persist it. `db` must be able to read the thread (RLS user client or
 * service role); channel tokens are always read with `admin`.
 */
export async function sendChannelText(
  db: SupabaseClient,
  admin: SupabaseClient,
  args: ChannelSendArgs,
): Promise<ChannelSendResult> {
  const info = await getConversationChannel(db, args.accountId, args.conversationId)
  if (!info) throw new ChannelSendError('not_found', 'Conversation not found', 404)
  if (info.channel === 'whatsapp') {
    throw new ChannelSendError('wrong_channel', 'WhatsApp threads use the WhatsApp sender', 500)
  }

  const text = args.text.trim()
  if (!text) throw new ChannelSendError('bad_request', 'Message text is required')
  const max = maxTextLength(info.channel)
  if (Array.from(text).length > max) {
    throw new ChannelSendError(
      'too_long',
      `Message is too long for this channel (max ${max} characters)`,
    )
  }

  let externalId: string
  let metadata: Record<string, unknown> | null = null

  if (info.channel === 'web') {
    // The widget polls for new messages; nothing to call.
    externalId = `web_out_${crypto.randomUUID()}`
  } else {
    if (!info.channelId) {
      throw new ChannelSendError('channel_missing', 'This thread has no connected channel any more')
    }
    const channel = await loadChannelById(admin, info.channelId)
    if (!channel || channel.account_id !== args.accountId) {
      throw new ChannelSendError('channel_missing', 'The channel was disconnected. Reconnect it in Settings → Channels.')
    }
    if (channel.type !== channelTypeOf(info.channel)) {
      throw new ChannelSendError('channel_missing', 'Channel mismatch')
    }

    try {
      const token = await getAccessToken(admin, channel)
      const cfg = channel.config ?? {}

      if (info.channel === 'facebook' || info.channel === 'instagram') {
        const recipientId = await identityFor(admin, args.accountId, info.contactId, channel.type)
        const pageId = info.channel === 'facebook' ? channel.external_id : String(cfg.page_id ?? '')
        if (!pageId) throw new ChannelSendError('channel_missing', 'Instagram account has no linked Facebook Page')
        externalId = await sendMetaDirectMessage({ pageId, pageToken: token, recipientId, text })
      } else {
        // Comment channels answer the customer's most recent comment.
        const target = await latestCustomerComment(admin, args.conversationId, args.replyToMessageId)
        if (!target) throw new ChannelSendError('no_comment', 'No customer comment to reply to')
        metadata = { in_reply_to: target.commentId, post_id: target.postId ?? null }
        if (info.channel === 'facebook_comment') {
          externalId = await replyFacebookComment({ commentId: target.commentId, pageToken: token, text })
        } else if (info.channel === 'instagram_comment') {
          externalId = await replyInstagramComment({ commentId: target.commentId, pageToken: token, text })
        } else if (info.channel === 'youtube_comment') {
          externalId = await replyYoutubeComment({
            accessToken: token,
            parentId: target.threadId ?? target.commentId,
            text,
          })
        } else {
          if (!target.postId) throw new ChannelSendError('no_comment', 'TikTok comment has no video id')
          externalId = await replyTiktokComment({
            accessToken: token,
            businessId: channel.external_id,
            videoId: target.postId,
            commentId: target.commentId,
            text,
          })
        }
      }
    } catch (err) {
      if (err instanceof ChannelSendError) throw err
      const message = err instanceof Error ? err.message : String(err)
      // 401/403-ish → the token is dead; surface it on the Channels page.
      if (err instanceof ProviderError && (err.status === 401 || err.status === 403 || /token/i.test(message))) {
        await markChannelError(admin, channel.id, message)
      }
      throw new ChannelSendError('provider_error', `${channel.type}: ${message}`, 502)
    }
  }

  const { data: row, error } = await db
    .from('messages')
    .insert({
      conversation_id: args.conversationId,
      sender_type: args.senderType,
      sender_id: args.senderId ?? null,
      content_type: 'text',
      content_text: text,
      message_id: externalId,
      status: 'sent',
      ai_generated: args.aiGenerated ?? false,
      reply_to_message_id: args.replyToMessageId ?? null,
      metadata,
    })
    .select('id')
    .single()
  if (error || !row) {
    throw new ChannelSendError('db_error', `Sent but failed to save: ${error?.message}`, 500)
  }

  const now = new Date().toISOString()
  await db
    .from('conversations')
    .update({ last_message_text: text, last_message_at: now, updated_at: now })
    .eq('id', args.conversationId)
    .eq('account_id', args.accountId)

  return { messageId: row.id as string, externalId }
}

async function identityFor(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  channelType: string,
): Promise<string> {
  const { data } = await db
    .from('contact_identities')
    .select('external_id')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .eq('channel_type', channelType)
    .order('created_at', { ascending: false })
    .limit(1)
  const id = data?.[0]?.external_id as string | undefined
  if (!id) throw new ChannelSendError('no_recipient', 'Contact has no id on this channel')
  return id
}

async function latestCustomerComment(
  db: SupabaseClient,
  conversationId: string,
  replyToMessageId?: string | null,
): Promise<{ commentId: string; postId?: string; threadId?: string } | null> {
  let q = db
    .from('messages')
    .select('message_id, metadata')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
  if (replyToMessageId) q = q.eq('id', replyToMessageId)
  const { data } = await q.order('created_at', { ascending: false }).limit(1)
  const row = data?.[0]
  if (!row) return null
  const md = (row.metadata ?? {}) as Record<string, unknown>
  return {
    commentId: (md.comment_id as string | undefined) ?? (row.message_id as string),
    postId: (md.post_id as string | undefined) ?? (md.video_id as string | undefined),
    threadId: md.thread_id as string | undefined,
  }
}
