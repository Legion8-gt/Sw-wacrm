// ============================================================
// GET    /api/v1/devices — the signed-in user's registered devices
// POST   /api/v1/devices — register / refresh this device's push token
// DELETE /api/v1/devices — forget a push token (sign-out on the phone)
//
// Mobile-app only: requires a user's Supabase access token, not an
// API key, because a device belongs to a person. See docs/mobile-app.md.
// ============================================================

import { requireApiKey, type ApiKeyContext } from '@/lib/auth/api-context';
import { forbidden, ok, okList, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import { DEVICE_PUBLIC_COLUMNS, parseDeviceRegistration } from '@/lib/mobile/devices';

async function requireUser(request: Request): Promise<ApiKeyContext & { userId: string }> {
  const ctx = await requireApiKey(request);
  if (ctx.authType !== 'user_session' || !ctx.userId) {
    throw forbidden('Devices are registered with a signed-in user token, not an API key');
  }
  return ctx as ApiKeyContext & { userId: string };
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

export async function GET(request: Request) {
  try {
    const ctx = await requireUser(request);
    const { data, error } = await ctx.supabase
      .from('mobile_devices')
      .select(DEVICE_PUBLIC_COLUMNS)
      .eq('user_id', ctx.userId)
      .order('last_seen_at', { ascending: false });
    if (error) {
      console.error('[api/v1/devices] list error:', error);
      return fail('internal', 'Failed to list devices', 500);
    }
    return okList(data ?? [], null);
  } catch (err) {
    return toApiErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireUser(request);
    const parsed = parseDeviceRegistration(await readJson(request));
    if (!parsed.ok) return fail('bad_request', parsed.error, 400);

    const { data, error } = await ctx.supabase
      .from('mobile_devices')
      .upsert(
        { ...parsed.value, user_id: ctx.userId, last_seen_at: new Date().toISOString() },
        { onConflict: 'push_provider,push_token' }
      )
      .select(DEVICE_PUBLIC_COLUMNS)
      .single();
    if (error || !data) {
      console.error('[api/v1/devices] upsert error:', error);
      return fail('internal', 'Failed to register device', 500);
    }
    return ok(data, 201);
  } catch (err) {
    return toApiErrorResponse(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const ctx = await requireUser(request);
    const body = (await readJson(request)) as { push_token?: unknown } | undefined;
    const token = typeof body?.push_token === 'string' ? body.push_token.trim() : '';
    if (!token) return fail('bad_request', "'push_token' is required", 400);

    const { error } = await ctx.supabase
      .from('mobile_devices')
      .delete()
      .eq('user_id', ctx.userId)
      .eq('push_token', token);
    if (error) {
      console.error('[api/v1/devices] delete error:', error);
      return fail('internal', 'Failed to remove device', 500);
    }
    return ok({ removed: true });
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
