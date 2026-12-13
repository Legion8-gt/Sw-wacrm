import type { SupabaseClient } from '@supabase/supabase-js';
import {
  parseReferral,
  type ContactReferralSource,
} from '@/lib/contacts/referral-source';

// ============================================================
// Lead-source attribution (migration 071).
//
// A tracking link (/l/<slug>) opens WhatsApp with a prefilled message
// that ends in a short ref code, e.g. "Halo, saya mau tanya (ref:AB12CD)".
// When that first message lands, the webhook matches the code to the
// link and stamps the contact's first-touch channel + campaign. A Meta
// Click-to-WhatsApp referral is the other signal. First touch wins:
// once a contact has a channel it is never overwritten.
// ============================================================

export const TRACKING_CHANNELS = [
  'instagram',
  'facebook',
  'tiktok',
  'youtube',
  'x',
  'linkedin',
  'google_ads',
  'meta_ads',
  'tiktok_ads',
  'website',
  'email',
  'offline',
  'other',
] as const;

export type TrackingChannel = (typeof TRACKING_CHANNELS)[number];

/** Channel for a contact with no signal at all. Not stored — reports
 *  derive it from a NULL acquisition_channel. */
export const DIRECT_CHANNEL = 'direct';

export function isTrackingChannel(value: unknown): value is TrackingChannel {
  return (
    typeof value === 'string' &&
    (TRACKING_CHANNELS as readonly string[]).includes(value)
  );
}

const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I lookalikes

/** Six-character code carried in the prefilled message. */
export function generateRefCode(random: () => number = Math.random): string {
  let out = '';
  for (let i = 0; i < 6; i++) {
    out +=
      REF_ALPHABET[
        Math.floor(random() * REF_ALPHABET.length) % REF_ALPHABET.length
      ];
  }
  return out;
}

const REF_PATTERN = /\bref\s*[:#-]?\s*([A-Z0-9]{6})\b/i;

/** Pull the ref code out of an inbound message, if the customer kept it. */
export function extractRefCode(text: string | null | undefined): string | null {
  if (!text) return null;
  const match = REF_PATTERN.exec(text);
  return match ? match[1].toUpperCase() : null;
}

/** Slug for /l/<slug>: lowercase, digits and dashes, 2–48 chars. */
export function slugify(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
}

export function isValidSlug(slug: string): boolean {
  return /^[a-z0-9][a-z0-9-]{1,47}$/.test(slug);
}

/** WhatsApp number in international form, digits only (e.g. 6281234567890).
 *  A leading 0 is read as an Indonesian local number. */
export function normalizeWaPhone(input: string): string | null {
  let digits = input.replace(/[^0-9]/g, '');
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
  return /^[1-9][0-9]{6,14}$/.test(digits) ? digits : null;
}

/** The message the customer sees prefilled, with the ref code appended. */
export function buildPrefill(
  message: string | null | undefined,
  refCode: string
): string {
  const base = (message ?? '').trim();
  return base ? `${base} (ref:${refCode})` : `Halo! (ref:${refCode})`;
}

export function buildWaUrl(
  phone: string,
  message: string | null | undefined,
  refCode: string
): string {
  return `https://wa.me/${phone}?text=${encodeURIComponent(buildPrefill(message, refCode))}`;
}

/** Host of the Referer header, for the per-click log (no path/query kept). */
export function referrerHost(referer: string | null): string | null {
  if (!referer) return null;
  try {
    return new URL(referer).hostname.slice(0, 255) || null;
  } catch {
    return null;
  }
}

export interface Acquisition {
  channel: string;
  campaign: string | null;
  trackingLinkId: string | null;
}

/** Channel + campaign from a Meta Click-to-WhatsApp referral. */
export function acquisitionFromReferral(
  referral: ContactReferralSource | null
): Acquisition | null {
  if (!referral) return null;
  const url = referral.source_url ?? '';
  let channel: string;
  if (referral.source_type === 'ad') {
    channel = 'meta_ads';
  } else if (/instagram\.com/i.test(url)) {
    channel = 'instagram';
  } else {
    channel = 'facebook';
  }
  const campaign = referral.headline ?? referral.source_id ?? null;
  return {
    channel,
    campaign: campaign ? Array.from(campaign).slice(0, 200).join('') : null,
    trackingLinkId: null,
  };
}

/**
 * Stamp the contact's first-touch source from this inbound, if it has
 * none yet. Signals, strongest first: a tracking-link ref code in the
 * text, then a Click-to-WhatsApp referral. With no signal, nothing is
 * written (the report counts it as "direct"). Never throws.
 */
export async function captureAcquisition(
  db: SupabaseClient,
  args: {
    accountId: string;
    contactId: string;
    text: string | null | undefined;
    referral: unknown;
    receivedAt: string;
  }
): Promise<Acquisition | null> {
  try {
    let acquisition: Acquisition | null = null;

    const code = extractRefCode(args.text);
    if (code) {
      const { data: link } = await db
        .from('tracking_links')
        .select('id, channel, campaign')
        .eq('account_id', args.accountId)
        .eq('ref_code', code)
        .maybeSingle();
      if (link) {
        acquisition = {
          channel: link.channel as string,
          campaign: (link.campaign as string | null) ?? null,
          trackingLinkId: link.id as string,
        };
      }
    }

    if (!acquisition && args.referral) {
      acquisition = acquisitionFromReferral(parseReferral(args.referral));
    }
    if (!acquisition) return null;

    const { error } = await db
      .from('contacts')
      .update({
        acquisition_channel: acquisition.channel,
        acquisition_campaign: acquisition.campaign,
        tracking_link_id: acquisition.trackingLinkId,
        acquired_at: args.receivedAt,
      })
      .eq('id', args.contactId)
      .is('acquisition_channel', null);
    if (error) {
      console.error('[attribution] capture failed:', error.message);
      return null;
    }
    return acquisition;
  } catch (err) {
    console.error('[attribution] capture failed:', err);
    return null;
  }
}
