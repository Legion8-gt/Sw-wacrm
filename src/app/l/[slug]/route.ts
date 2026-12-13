import { NextResponse, type NextRequest } from 'next/server';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import { buildWaUrl, referrerHost } from '@/lib/attribution/tracking';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';

// Public tracking link: /l/<slug> → logs a click, then redirects to
// wa.me with the link's prefilled message + ref code, so the first
// inbound can be attributed to the channel/campaign (migration 071).
// Unauthenticated by design; the service role only touches the link
// through the record_tracking_click RPC / a slug lookup.

export const dynamic = 'force-dynamic';

const CLICK_LIMIT = { limit: 20, windowMs: 60_000 };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const { slug: rawSlug } = await params;
  const slug = rawSlug.toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,47}$/.test(slug)) {
    return new NextResponse('Link not found', { status: 404 });
  }

  const db = supabaseAdmin();
  // Repeat taps from one visitor still redirect, but stop counting, so a
  // refresh loop can't inflate a campaign's click numbers.
  const counted = checkRateLimit(
    `track-click:${getClientIp(request)}:${slug}`,
    CLICK_LIMIT
  ).success;

  let target: {
    wa_phone: string;
    prefill_message: string | null;
    ref_code: string;
  } | null = null;
  if (counted) {
    const { data, error } = await db.rpc('record_tracking_click', {
      p_slug: slug,
      p_referrer_host: referrerHost(request.headers.get('referer')),
    });
    if (error)
      console.error('[tracking] record_tracking_click failed:', error.message);
    target = Array.isArray(data) && data.length > 0 ? data[0] : null;
  } else {
    const { data } = await db
      .from('tracking_links')
      .select('wa_phone, prefill_message, ref_code')
      .eq('slug', slug)
      .is('archived_at', null)
      .maybeSingle();
    target = data;
  }

  if (!target) {
    return new NextResponse('Link not found', { status: 404 });
  }

  const response = NextResponse.redirect(
    buildWaUrl(target.wa_phone, target.prefill_message, target.ref_code),
    302
  );
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}
