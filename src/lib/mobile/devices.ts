// ============================================================
// Mobile device registration — pure validation, no I/O.
//
// The mobile app sends this when it starts (and whenever the OS hands
// it a new push token). See docs/mobile-app.md.
// ============================================================

export const DEVICE_PLATFORMS = ['ios', 'android'] as const;
export const PUSH_PROVIDERS = ['expo', 'fcm', 'apns'] as const;

export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];
export type PushProvider = (typeof PUSH_PROVIDERS)[number];

export interface DeviceRegistration {
  platform: DevicePlatform;
  push_provider: PushProvider;
  push_token: string;
  device_name: string | null;
  app_version: string | null;
  locale: string | null;
  notify: boolean;
}

export const DEVICE_PUBLIC_COLUMNS =
  'id, platform, push_provider, device_name, app_version, locale, notify, last_seen_at, created_at';

function optionalText(value: unknown, max: number): string | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length > max) return undefined;
  return trimmed.length ? trimmed : null;
}

/**
 * Validate a registration body. Returns the clean row, or an error
 * message naming the first bad field.
 */
export function parseDeviceRegistration(
  body: unknown
): { ok: true; value: DeviceRegistration } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Body must be a JSON object' };
  const b = body as Record<string, unknown>;

  if (!DEVICE_PLATFORMS.includes(b.platform as DevicePlatform)) {
    return { ok: false, error: "'platform' must be 'ios' or 'android'" };
  }
  const provider = b.push_provider ?? 'expo';
  if (!PUSH_PROVIDERS.includes(provider as PushProvider)) {
    return { ok: false, error: "'push_provider' must be 'expo', 'fcm' or 'apns'" };
  }
  const token = typeof b.push_token === 'string' ? b.push_token.trim() : '';
  if (token.length < 8 || token.length > 512 || /\s/.test(token)) {
    return { ok: false, error: "'push_token' must be 8-512 characters with no spaces" };
  }
  if (provider === 'expo' && !/^Expo(nent)?PushToken\[[^\]]+\]$/.test(token)) {
    return { ok: false, error: "'push_token' is not an Expo push token (ExponentPushToken[…])" };
  }

  const device_name = optionalText(b.device_name, 120);
  const app_version = optionalText(b.app_version, 40);
  const locale = optionalText(b.locale, 20);
  if (device_name === undefined) return { ok: false, error: "'device_name' must be a string of at most 120 characters" };
  if (app_version === undefined) return { ok: false, error: "'app_version' must be a string of at most 40 characters" };
  if (locale === undefined) return { ok: false, error: "'locale' must be a string of at most 20 characters" };
  if (b.notify !== undefined && typeof b.notify !== 'boolean') {
    return { ok: false, error: "'notify' must be a boolean" };
  }

  return {
    ok: true,
    value: {
      platform: b.platform as DevicePlatform,
      push_provider: provider as PushProvider,
      push_token: token,
      device_name,
      app_version,
      locale,
      notify: b.notify === undefined ? true : (b.notify as boolean),
    },
  };
}
