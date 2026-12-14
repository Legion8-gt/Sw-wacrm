import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { CHANNEL_PUBLIC_COLUMNS, decryptToken, loadChannelById } from '@/lib/channels/store'
import { sanitizeWidgetConfig } from '@/lib/channels/web-widget'
import { unsubscribePage } from '@/lib/channels/providers/meta'

type Ctx = { params: Promise<{ id: string }> }

/** Toggle DMs/comments, rename, or edit the web widget's look. */
export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const { accountId } = await requireRole('admin')
    const { id } = await params
    const db = supabaseAdmin()
    const channel = await loadChannelById(db, id)
    if (!channel || channel.account_id !== accountId) {
      return NextResponse.json({ error: 'Channel not found' }, { status: 404 })
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    const update: Record<string, unknown> = { updated_at: new Date().toISOString() }
    if (typeof body.name === 'string' && body.name.trim()) update.name = body.name.trim().slice(0, 120)

    const incoming = (body.config ?? {}) as Record<string, unknown>
    const next: Record<string, unknown> = { ...(channel.config ?? {}) }
    for (const k of ['dm', 'comments'] as const) {
      if (typeof incoming[k] === 'boolean') next[k] = incoming[k]
    }
    update.config = channel.type === 'web' ? sanitizeWidgetConfig({ ...next, ...incoming }) : next

    const { data, error } = await db
      .from('channels')
      .update(update)
      .eq('id', id)
      .select(CHANNEL_PUBLIC_COLUMNS)
      .single()
    if (error) throw error
    return NextResponse.json({ channel: data })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * Disconnect. The row is kept (status 'disconnected', tokens wiped) so
 * existing conversations keep their history and a later reconnect
 * picks up where it left off.
 */
export async function DELETE(_request: Request, { params }: Ctx) {
  try {
    const { accountId } = await requireRole('admin')
    const { id } = await params
    const db = supabaseAdmin()
    const channel = await loadChannelById(db, id)
    if (!channel || channel.account_id !== accountId) {
      return NextResponse.json({ error: 'Channel not found' }, { status: 404 })
    }
    if (channel.type === 'facebook') {
      const token = decryptToken(channel.access_token)
      if (token) await unsubscribePage(channel.external_id, token).catch(() => {})
    }
    await db
      .from('channels')
      .update({
        status: 'disconnected',
        access_token: null,
        refresh_token: null,
        token_expires_at: null,
        last_error: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
