import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { reopenClosedConversation } from '@/lib/conversations/reopen'
import { claimFirstInboundMessage } from '@/lib/conversations/first-inbound'
import { extractRefCode } from '@/lib/attribution/tracking'
import {
  resumeAwaitingReply,
  runAutomationsForTrigger,
} from '@/lib/automations/engine'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { autoRouteIfNeeded } from '@/lib/routing/auto-route'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import {
  acquisitionChannelFor,
  channelTypeOf,
  isCommentChannel,
  type ChannelType,
  type ConversationChannel,
} from './types'

// ============================================================
// Shared inbound pipeline for every non-WhatsApp channel.
//
// Mirrors the WhatsApp webhook's processMessage (same order, same
// idempotency boundary) so AI first reply, flows, automations, routing,
// agent reports (conversation_events triggers) and lead-source tracking
// behave identically whatever the channel:
//
//   identity → contact → conversation → idempotent message insert →
//   unread bump → reopen → lead source → flows → automations →
//   AI reply → auto-routing → public webhook
// ============================================================

export interface ChannelRow {
  id: string
  account_id: string
  type: ChannelType
  external_id: string
  name: string
  connected_by: string | null
  config: Record<string, unknown>
}

export interface InboundSender {
  /** Platform id of the person (IGSID, PSID, YouTube channel id, web visitor id…). */
  externalId: string
  name?: string | null
  username?: string | null
  profileUrl?: string | null
  /** Web widget only: details the visitor typed in the pre-chat form. */
  email?: string | null
  phone?: string | null
}

export interface InboundMessage {
  /** Platform message/comment id. Unique per conversation; replays are ignored. */
  externalId: string
  text: string | null
  contentType?: 'text' | 'image' | 'video' | 'audio' | 'document'
  mediaUrl?: string | null
  /** Post id, permalink, parent comment, page URL, UTM… */
  metadata?: Record<string, unknown> | null
  receivedAt?: string
  /** Campaign label for first-touch attribution (post caption, video title, utm_campaign). */
  campaign?: string | null
}

export interface IngestResult {
  status: 'inserted' | 'duplicate' | 'skipped' | 'error'
  conversationId?: string
  contactId?: string
  messageId?: string
}

export async function ingestChannelMessage(args: {
  channel: ChannelRow
  conversationChannel: ConversationChannel
  sender: InboundSender
  message: InboundMessage
  db?: SupabaseClient
}): Promise<IngestResult> {
  const db = args.db ?? supabaseAdmin()
  const { channel, conversationChannel, sender, message } = args
  const accountId = channel.account_id
  const channelType = channelTypeOf(conversationChannel)
  if (!channelType || channelType !== channel.type) {
    console.error('[channels] channel/thread type mismatch', channel.type, conversationChannel)
    return { status: 'skipped' }
  }
  if (!sender.externalId || !message.externalId) return { status: 'skipped' }

  try {
    const ownerUserId = await resolveOwnerUserId(db, channel)
    if (!ownerUserId) return { status: 'error' }

    const contactOutcome = await findOrCreateContactByIdentity(db, {
      accountId,
      ownerUserId,
      channelType,
      sender,
    })
    if (!contactOutcome) return { status: 'error' }
    const contactId = contactOutcome.id

    const convOutcome = await findOrCreateChannelConversation(db, {
      accountId,
      ownerUserId,
      contactId,
      conversationChannel,
      channelId: channel.id,
    })
    if (!convOutcome) return { status: 'error' }
    const conversation = convOutcome.conversation

    if (convOutcome.created) {
      await dispatchWebhookEvent(db, accountId, 'conversation.created', {
        conversation_id: conversation.id,
        contact_id: contactId,
        channel: conversationChannel,
      })
    }

    const receivedAt = message.receivedAt ?? new Date().toISOString()
    const contentType = message.contentType ?? 'text'
    const text = message.text?.trim() ? message.text : null

    const { data: inserted, error: insertErr } = await db
      .from('messages')
      .upsert(
        {
          conversation_id: conversation.id,
          sender_type: 'customer',
          content_type: contentType,
          content_text: text,
          media_url: message.mediaUrl ?? null,
          message_id: message.externalId,
          status: 'delivered',
          created_at: receivedAt,
          metadata: message.metadata ?? null,
        },
        { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
      )
      .select('id')
    if (insertErr) {
      console.error('[channels] message insert failed:', insertErr.message)
      return { status: 'error' }
    }
    if (!inserted || inserted.length === 0) {
      return { status: 'duplicate', conversationId: conversation.id, contactId }
    }

    const isFirstInbound = await claimFirstInboundMessage(db, conversation, receivedAt)

    const { error: bumpErr } = await db.rpc('bump_conversation_on_inbound', {
      p_conversation_id: conversation.id,
      p_last_message_text: text || `[${contentType}]`,
    })
    if (bumpErr) console.error('[channels] conversation bump failed:', bumpErr.message)

    await reopenClosedConversation(db, conversation)

    await stampChannelAcquisition(db, {
      accountId,
      contactId,
      conversationChannel,
      text,
      campaign: message.campaign ?? null,
      receivedAt,
    })

    const inboundText = text ?? ''

    // Bot menus (flows) make no sense under a public comment, so only
    // private threads go through the flow runner.
    let flowConsumed = false
    if (!isCommentChannel(conversationChannel)) {
      const flowResult = await dispatchInboundToFlows({
        accountId,
        userId: ownerUserId,
        contactId,
        conversationId: conversation.id,
        message: { kind: 'text', text: inboundText, meta_message_id: message.externalId },
        isFirstInboundMessage: isFirstInbound,
      })
      flowConsumed = flowResult.consumed
    }

    const automationConsumed = flowConsumed
      ? false
      : await resumeAwaitingReply({
          accountId,
          contactId,
          context: { message_text: inboundText, conversation_id: conversation.id },
        })
    const contentConsumed = flowConsumed || automationConsumed

    const triggers: (
      | 'new_contact_created'
      | 'first_inbound_message'
      | 'new_message_received'
      | 'keyword_match'
    )[] = []
    if (!contentConsumed) triggers.push('new_message_received', 'keyword_match')
    if (contactOutcome.created) triggers.unshift('new_contact_created')
    if (isFirstInbound) triggers.unshift('first_inbound_message')
    for (const triggerType of triggers) {
      await runAutomationsForTrigger({
        accountId,
        triggerType,
        contactId,
        context: { message_text: inboundText, conversation_id: conversation.id },
      }).catch((err) => console.error('[channels] automation dispatch failed:', err))
    }

    if (!contentConsumed && inboundText.trim()) {
      await dispatchInboundToAiReply({
        accountId,
        conversationId: conversation.id,
        contactId,
        configOwnerUserId: ownerUserId,
        // No WhatsApp typing indicator outside WhatsApp.
      })
    }

    if (!contentConsumed) {
      await autoRouteIfNeeded(db, { accountId, conversationId: conversation.id })
    }

    await dispatchWebhookEvent(db, accountId, 'message.received', {
      conversation_id: conversation.id,
      contact_id: contactId,
      channel: conversationChannel,
      external_message_id: message.externalId,
      content_type: contentType,
      text,
    })

    return {
      status: 'inserted',
      conversationId: conversation.id,
      contactId,
      messageId: inserted[0].id as string,
    }
  } catch (err) {
    console.error('[channels] ingest failed:', err)
    return { status: 'error' }
  }
}

async function resolveOwnerUserId(
  db: SupabaseClient,
  channel: ChannelRow,
): Promise<string | null> {
  if (channel.connected_by) return channel.connected_by
  const { data } = await db
    .from('accounts')
    .select('owner_user_id')
    .eq('id', channel.account_id)
    .maybeSingle()
  return (data?.owner_user_id as string | undefined) ?? null
}

/**
 * Contact for a platform identity. One contact per (account, platform,
 * external id). Web visitors who leave a phone/email are matched to an
 * existing contact with that phone first, so a WhatsApp customer who
 * also chats on the website stays one person.
 */
export async function findOrCreateContactByIdentity(
  db: SupabaseClient,
  args: {
    accountId: string
    ownerUserId: string
    channelType: ChannelType
    sender: InboundSender
  },
): Promise<{ id: string; created: boolean } | null> {
  const { accountId, channelType, sender } = args

  const findIdentity = async () => {
    const { data } = await db
      .from('contact_identities')
      .select('contact_id')
      .eq('account_id', accountId)
      .eq('channel_type', channelType)
      .eq('external_id', sender.externalId)
      .maybeSingle()
    return (data?.contact_id as string | undefined) ?? null
  }

  const existing = await findIdentity()
  if (existing) {
    await maybeEnrichContact(db, existing, sender)
    if (sender.username) {
      await db
        .from('contact_identities')
        .update({ username: sender.username })
        .eq('account_id', accountId)
        .eq('channel_type', channelType)
        .eq('external_id', sender.externalId)
        .is('username', null)
    }
    return { id: existing, created: false }
  }

  let contactId: string | null = null
  let created = false

  const phoneDigits = (sender.phone ?? '').replace(/\D/g, '')
  if (phoneDigits.length >= 8) {
    const { data } = await db
      .from('contacts')
      .select('id')
      .eq('account_id', accountId)
      .eq('phone_normalized', phoneDigits)
      .limit(1)
    if (data && data.length > 0) contactId = data[0].id as string
  }

  if (!contactId) {
    const displayName =
      sender.name?.trim() ||
      (sender.username ? `@${sender.username.replace(/^@/, '')}` : null)
    const { data: row, error } = await db
      .from('contacts')
      .insert({
        account_id: accountId,
        user_id: args.ownerUserId,
        phone: phoneDigits.length >= 8 ? phoneDigits : '',
        name: displayName ? Array.from(displayName).slice(0, 200).join('') : null,
        email: sender.email?.trim() || null,
        avatar_url: null,
      })
      .select('id')
      .single()
    if (error || !row) {
      console.error('[channels] contact insert failed:', error?.message)
      return null
    }
    contactId = row.id as string
    created = true
  }

  const { error: idErr } = await db.from('contact_identities').insert({
    account_id: accountId,
    contact_id: contactId,
    channel_type: channelType,
    external_id: sender.externalId,
    username: sender.username ?? null,
    profile_url: sender.profileUrl ?? null,
  })
  if (idErr) {
    if (isUniqueViolation(idErr)) {
      // Concurrent delivery for the same person won the race. Use its
      // contact; drop the one we just created so no orphan is left.
      const raced = await findIdentity()
      if (raced) {
        if (created && raced !== contactId) {
          await db.from('contacts').delete().eq('id', contactId)
        }
        return { id: raced, created: false }
      }
    }
    console.error('[channels] identity insert failed:', idErr.message)
    return null
  }
  return { id: contactId, created }
}

async function maybeEnrichContact(
  db: SupabaseClient,
  contactId: string,
  sender: InboundSender,
): Promise<void> {
  if (!sender.name && !sender.email && !sender.username) return
  const { data } = await db
    .from('contacts')
    .select('name, email')
    .eq('id', contactId)
    .maybeSingle()
  if (!data) return
  const patch: Record<string, string> = {}
  const name = (data.name as string | null) ?? ''
  if (sender.name && (!name || name.startsWith('@') || name.startsWith('Visitor'))) {
    patch.name = Array.from(sender.name).slice(0, 200).join('')
  } else if (!name && sender.username) {
    patch.name = `@${sender.username.replace(/^@/, '')}`.slice(0, 200)
  }
  if (sender.email && !data.email) patch.email = sender.email
  if (Object.keys(patch).length === 0) return
  await db.from('contacts').update(patch).eq('id', contactId)
}

export async function findOrCreateChannelConversation(
  db: SupabaseClient,
  args: {
    accountId: string
    ownerUserId: string
    contactId: string
    conversationChannel: ConversationChannel
    channelId: string | null
  },
): Promise<{
  conversation: { id: string; status?: string | null; first_inbound_at?: string | null }
  created: boolean
} | null> {
  const find = async () => {
    const { data, error } = await db
      .from('conversations')
      .select('id, status, first_inbound_at, channel_id')
      .eq('account_id', args.accountId)
      .eq('contact_id', args.contactId)
      .eq('channel', args.conversationChannel)
      .order('created_at', { ascending: true })
      .limit(1)
    if (error) {
      console.error('[channels] conversation lookup failed:', error.message)
      return null
    }
    return data && data.length > 0 ? data[0] : null
  }

  const existing = await find()
  if (existing) {
    if (args.channelId && existing.channel_id !== args.channelId) {
      await db.from('conversations').update({ channel_id: args.channelId }).eq('id', existing.id)
    }
    return { conversation: existing, created: false }
  }

  const { data: created, error } = await db
    .from('conversations')
    .insert({
      account_id: args.accountId,
      user_id: args.ownerUserId,
      contact_id: args.contactId,
      channel: args.conversationChannel,
      channel_id: args.channelId,
    })
    .select('id, status, first_inbound_at')
    .single()
  if (error) {
    if (isUniqueViolation(error)) {
      const raced = await find()
      if (raced) return { conversation: raced, created: false }
    }
    console.error('[channels] conversation insert failed:', error.message)
    return null
  }
  return { conversation: created, created: true }
}

/**
 * First-touch lead source. A tracking-link ref code typed into the web
 * chat still wins (same as WhatsApp); otherwise the channel itself is
 * the source. Never overwrites an existing source. Never throws.
 */
async function stampChannelAcquisition(
  db: SupabaseClient,
  args: {
    accountId: string
    contactId: string
    conversationChannel: ConversationChannel
    text: string | null
    campaign: string | null
    receivedAt: string
  },
): Promise<void> {
  try {
    let channel = acquisitionChannelFor(args.conversationChannel)
    let campaign = args.campaign
    let trackingLinkId: string | null = null

    const code = extractRefCode(args.text)
    if (code) {
      const { data: link } = await db
        .from('tracking_links')
        .select('id, channel, campaign')
        .eq('account_id', args.accountId)
        .eq('ref_code', code)
        .maybeSingle()
      if (link) {
        channel = link.channel as string
        campaign = (link.campaign as string | null) ?? null
        trackingLinkId = link.id as string
      }
    }
    if (!channel) return

    await db
      .from('contacts')
      .update({
        acquisition_channel: channel,
        acquisition_campaign: campaign ? Array.from(campaign).slice(0, 200).join('') : null,
        tracking_link_id: trackingLinkId,
        acquired_at: args.receivedAt,
      })
      .eq('id', args.contactId)
      .is('acquisition_channel', null)
  } catch (err) {
    console.error('[channels] acquisition stamp failed:', err)
  }
}
