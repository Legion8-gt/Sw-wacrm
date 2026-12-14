import crypto from 'node:crypto'
import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { providerStatus, publicOrigin } from '@/lib/channels/config'
import { CHANNEL_PUBLIC_COLUMNS } from '@/lib/channels/store'
import { sanitizeWidgetConfig } from '@/lib/channels/web-widget'

// Settings → Channels. Lists connected channels (never their tokens)
// plus which providers the operator has configured, and creates the
// web chat widget (the one channel with no OAuth).

export async function GET(request: Request) {
  try {
    const { accountId } = await requireRole('agent')
    const { data, error } = await supabaseAdmin()
      .from('channels')
      .select(CHANNEL_PUBLIC_COLUMNS)
      .eq('account_id', accountId)
      .order('created_at', { ascending: true })
    if (error) throw error
    const origin = publicOrigin(request)
    return NextResponse.json({
      channels: data ?? [],
      providers: providerStatus(),
      origin,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    const { accountId, userId, account } = await requireRole('admin')
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    if (body.type !== 'web') {
      return NextResponse.json(
        { error: 'Only the web widget is created here; other channels connect with their login button.' },
        { status: 400 },
      )
    }
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 120) : account.name
    const config = sanitizeWidgetConfig({ title: name, ...(body.config as object) })
    const { data, error } = await supabaseAdmin()
      .from('channels')
      .insert({
        account_id: accountId,
        type: 'web',
        // Public key embedded in the website snippet. Not a secret: it
        // only lets a visitor open THEIR OWN chat with this business.
        external_id: `wk_${crypto.randomBytes(12).toString('base64url')}`,
        name,
        config,
        connected_by: userId,
      })
      .select(CHANNEL_PUBLIC_COLUMNS)
      .single()
    if (error) throw error
    return NextResponse.json({ channel: data }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
