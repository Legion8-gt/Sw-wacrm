import type { SupabaseClient } from '@supabase/supabase-js'
import { ingestChannelMessage } from './inbound'
import { listRecentYoutubeComments } from './providers/youtube'
import { listTiktokComments, listTiktokVideos } from './providers/tiktok'
import { getAccessToken, markChannelError, type ChannelWithSecrets } from './store'

// ============================================================
// Polling for platforms without comment webhooks (YouTube, TikTok).
// Run by /api/channels/poll on a schedule (every 2–5 minutes).
//
// Cursor = newest comment time already ingested (channels.poll_cursor,
// ISO). On the first run we import the last 24 hours only, so
// connecting a big channel doesn't flood the inbox with old comments.
// Idempotency still rests on the messages (conversation_id, message_id)
// unique index, so overlapping runs are harmless.
// ============================================================

const FIRST_RUN_LOOKBACK_MS = 24 * 60 * 60 * 1000

export interface PollResult {
  channelId: string
  type: string
  ingested: number
  error?: string
}

function startCursor(channel: ChannelWithSecrets): number {
  const c = channel.poll_cursor ? Date.parse(channel.poll_cursor) : NaN
  return Number.isFinite(c) ? c : Date.now() - FIRST_RUN_LOOKBACK_MS
}

async function saveCursor(
  db: SupabaseClient,
  channel: ChannelWithSecrets,
  newest: number,
): Promise<void> {
  const update: Record<string, unknown> = {
    last_polled_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }
  if (newest > startCursor(channel)) update.poll_cursor = new Date(newest).toISOString()
  if (channel.status === 'error') {
    update.status = 'active'
    update.last_error = null
  }
  await db.from('channels').update(update).eq('id', channel.id)
}

export async function pollYoutubeChannel(
  db: SupabaseClient,
  channel: ChannelWithSecrets,
): Promise<PollResult> {
  const result: PollResult = { channelId: channel.id, type: 'youtube', ingested: 0 }
  try {
    const token = await getAccessToken(db, channel)
    const since = startCursor(channel)
    let newest = since
    const comments = await listRecentYoutubeComments({
      accessToken: token,
      channelId: channel.external_id,
    })
    // Oldest first so the inbox reads in order.
    for (const c of comments.reverse()) {
      const t = Date.parse(c.publishedAt)
      if (!(t > since)) continue
      newest = Math.max(newest, t)
      if (!c.authorChannelId || c.authorChannelId === channel.external_id) continue
      const r = await ingestChannelMessage({
        db,
        channel,
        conversationChannel: 'youtube_comment',
        sender: { externalId: c.authorChannelId, name: c.authorName, profileUrl: c.authorUrl },
        message: {
          externalId: c.commentId,
          text: c.text,
          receivedAt: new Date(t).toISOString(),
          metadata: {
            comment_id: c.commentId,
            thread_id: c.threadId,
            video_id: c.videoId,
            post_id: c.videoId,
            permalink: c.videoId ? `https://www.youtube.com/watch?v=${c.videoId}&lc=${c.commentId}` : null,
          },
        },
      })
      if (r.status === 'inserted') result.ingested++
    }
    await saveCursor(db, channel, newest)
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err)
    await markChannelError(db, channel.id, result.error)
  }
  return result
}

export async function pollTiktokChannel(
  db: SupabaseClient,
  channel: ChannelWithSecrets,
): Promise<PollResult> {
  const result: PollResult = { channelId: channel.id, type: 'tiktok', ingested: 0 }
  try {
    const token = await getAccessToken(db, channel)
    const since = startCursor(channel)
    let newest = since
    // Comments arrive on recent videos; checking the latest 10 keeps
    // the call count bounded.
    const videos = await listTiktokVideos({
      accessToken: token,
      businessId: channel.external_id,
      max: 10,
    })
    for (const v of videos) {
      const comments = await listTiktokComments({
        accessToken: token,
        businessId: channel.external_id,
        videoId: v.item_id,
      })
      for (const c of comments.reverse()) {
        const t = c.create_time * 1000
        if (!(t > since)) continue
        newest = Math.max(newest, t)
        if (c.owner || !c.user_id) continue
        const r = await ingestChannelMessage({
          db,
          channel,
          conversationChannel: 'tiktok',
          sender: {
            externalId: c.user_id,
            name: c.display_name ?? null,
            username: c.username ?? null,
            profileUrl: c.username ? `https://www.tiktok.com/@${c.username}` : null,
          },
          message: {
            externalId: c.comment_id,
            text: c.text,
            receivedAt: new Date(t).toISOString(),
            campaign: v.caption ? v.caption.slice(0, 120) : null,
            metadata: { comment_id: c.comment_id, post_id: v.item_id, video_id: v.item_id },
          },
        })
        if (r.status === 'inserted') result.ingested++
      }
    }
    await saveCursor(db, channel, newest)
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err)
    await markChannelError(db, channel.id, result.error)
  }
  return result
}
