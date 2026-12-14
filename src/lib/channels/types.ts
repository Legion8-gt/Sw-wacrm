// ============================================================
// Omnichannel inbox (migration 075).
//
// Two related vocabularies:
//   * ChannelType — a connected account/page/widget (`channels.type`)
//   * ConversationChannel — where one inbox thread lives
//     (`conversations.channel`). A connected Instagram account produces
//     both `instagram` (DM) and `instagram_comment` threads.
// ============================================================

export const CHANNEL_TYPES = [
  'web',
  'instagram',
  'facebook',
  'youtube',
  'tiktok',
] as const

export type ChannelType = (typeof CHANNEL_TYPES)[number]

export const CONVERSATION_CHANNELS = [
  'whatsapp',
  'web',
  'instagram',
  'facebook',
  'instagram_comment',
  'facebook_comment',
  'youtube_comment',
  'tiktok',
] as const

export type ConversationChannel = (typeof CONVERSATION_CHANNELS)[number]

export function isConversationChannel(v: unknown): v is ConversationChannel {
  return (
    typeof v === 'string' &&
    (CONVERSATION_CHANNELS as readonly string[]).includes(v)
  )
}

export function isChannelType(v: unknown): v is ChannelType {
  return typeof v === 'string' && (CHANNEL_TYPES as readonly string[]).includes(v)
}

/** Which connected-channel type a thread belongs to. */
export function channelTypeOf(c: ConversationChannel): ChannelType | null {
  switch (c) {
    case 'web':
      return 'web'
    case 'instagram':
    case 'instagram_comment':
      return 'instagram'
    case 'facebook':
    case 'facebook_comment':
      return 'facebook'
    case 'youtube_comment':
      return 'youtube'
    case 'tiktok':
      return 'tiktok'
    default:
      return null
  }
}

/** Public comment threads: replies are posted publicly under the comment. */
export function isCommentChannel(c: ConversationChannel): boolean {
  return (
    c === 'instagram_comment' ||
    c === 'facebook_comment' ||
    c === 'youtube_comment' ||
    c === 'tiktok'
  )
}

/**
 * First-touch lead source for a contact who first reached the business
 * through this channel. Values come from TRACKING_CHANNELS so the
 * existing "Sumber lead" report groups them with tracking-link leads.
 */
export function acquisitionChannelFor(c: ConversationChannel): string | null {
  switch (c) {
    case 'web':
      return 'website'
    case 'instagram':
    case 'instagram_comment':
      return 'instagram'
    case 'facebook':
    case 'facebook_comment':
      return 'facebook'
    case 'youtube_comment':
      return 'youtube'
    case 'tiktok':
      return 'tiktok'
    default:
      return null
  }
}

/** Composer limits per channel (platform maximums). */
export function maxTextLength(c: ConversationChannel): number {
  switch (c) {
    case 'instagram':
      return 1000
    case 'instagram_comment':
      return 2200
    case 'facebook':
      return 2000
    case 'facebook_comment':
      return 8000
    case 'youtube_comment':
      return 10000
    case 'tiktok':
      return 150
    case 'web':
      return 4000
    default:
      return 4096
  }
}
