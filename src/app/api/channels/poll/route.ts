import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { pollTiktokChannel, pollYoutubeChannel, type PollResult } from '@/lib/channels/poll'
import type { ChannelWithSecrets } from '@/lib/channels/store'

// Pull new YouTube / TikTok comments into the inbox. Call every 2–5
// minutes from Vercel Cron, GitHub Actions or any pinger with header
// `x-cron-secret: $AUTOMATION_CRON_SECRET` (same secret as the
// automation and flow crons).
export const maxDuration = 60

export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const supplied = Buffer.from(request.headers.get('x-cron-secret') ?? '')
  const exp = Buffer.from(expected)
  if (supplied.length !== exp.length || !timingSafeEqual(supplied, exp)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const db = supabaseAdmin()
  const { data, error } = await db
    .from('channels')
    .select('*')
    .in('type', ['youtube', 'tiktok'])
    .neq('status', 'disconnected')
    .order('last_polled_at', { ascending: true, nullsFirst: true })
    .limit(25)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const results: PollResult[] = []
  for (const ch of (data ?? []) as ChannelWithSecrets[]) {
    if (ch.config?.comments === false) continue
    results.push(
      ch.type === 'youtube' ? await pollYoutubeChannel(db, ch) : await pollTiktokChannel(db, ch),
    )
  }
  return NextResponse.json({ polled: results.length, results })
}
