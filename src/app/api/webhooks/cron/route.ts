import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/flows/admin-client'
import { drainWebhookOutbox } from '@/lib/webhooks/outbox'

/**
 * Deliver due rows of the webhook outbox (migration 076) and retry
 * failed ones with backoff. Hit it on a schedule, every minute is
 * fine, with `x-cron-secret: $AUTOMATION_CRON_SECRET` (the same secret
 * as the automations and channel-poll crons).
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const supplied = Buffer.from(request.headers.get('x-cron-secret') ?? '')
  const expectedBuf = Buffer.from(expected)
  if (supplied.length !== expectedBuf.length || !timingSafeEqual(supplied, expectedBuf)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const result = await drainWebhookOutbox(supabaseAdmin())
    return NextResponse.json(result)
  } catch (err) {
    console.error('[webhooks/cron] drain failed:', err)
    return NextResponse.json({ error: 'drain failed' }, { status: 500 })
  }
}
