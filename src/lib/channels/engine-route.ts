import { supabaseAdmin } from '@/lib/flows/admin-client'
import { getConversationChannel, sendChannelText } from './send'

/**
 * Bot sends (AI auto-reply, flows, automations) were written for
 * WhatsApp. When the thread lives on another channel, deliver the text
 * version there instead. Returns null for WhatsApp threads so the
 * caller continues with its normal Meta WhatsApp send.
 */
export async function sendViaChannelIfNotWhatsApp(args: {
  accountId: string
  conversationId: string
  text: string
  aiGenerated?: boolean
}): Promise<{ whatsapp_message_id: string } | null> {
  const db = supabaseAdmin()
  const info = await getConversationChannel(db, args.accountId, args.conversationId)
  if (!info || info.channel === 'whatsapp') return null
  const sent = await sendChannelText(db, db, {
    accountId: args.accountId,
    conversationId: args.conversationId,
    text: args.text,
    senderType: 'bot',
    aiGenerated: args.aiGenerated,
  })
  return { whatsapp_message_id: sent.externalId }
}

/** Plain-text rendering of a button/list menu for channels without them. */
export function menuAsText(body: string, options: string[]): string {
  if (options.length === 0) return body
  return `${body}\n\n${options.map((o, i) => `${i + 1}. ${o}`).join('\n')}`
}
