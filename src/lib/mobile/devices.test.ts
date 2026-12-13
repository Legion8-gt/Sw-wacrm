import { describe, expect, it } from 'vitest';
import { parseDeviceRegistration } from './devices';

const TOKEN = 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]';

describe('parseDeviceRegistration', () => {
  it('accepts a minimal Expo registration with defaults', () => {
    const r = parseDeviceRegistration({ platform: 'android', push_token: TOKEN });
    expect(r).toEqual({
      ok: true,
      value: {
        platform: 'android',
        push_provider: 'expo',
        push_token: TOKEN,
        device_name: null,
        app_version: null,
        locale: null,
        notify: true,
      },
    });
  });

  it('keeps optional fields, trimmed', () => {
    const r = parseDeviceRegistration({
      platform: 'ios',
      push_token: TOKEN,
      device_name: '  iPhone Budi ',
      app_version: '1.0.0',
      locale: 'id-ID',
      notify: false,
    });
    expect(r.ok && r.value).toMatchObject({ device_name: 'iPhone Budi', locale: 'id-ID', notify: false });
  });

  it('accepts raw FCM tokens when the provider says fcm', () => {
    const r = parseDeviceRegistration({ platform: 'android', push_provider: 'fcm', push_token: 'fcm:abc123_DEF-456' });
    expect(r.ok).toBe(true);
  });

  it.each([
    [{ platform: 'web', push_token: TOKEN }, 'platform'],
    [{ platform: 'ios', push_provider: 'sms', push_token: TOKEN }, 'push_provider'],
    [{ platform: 'ios', push_token: 'short' }, 'push_token'],
    [{ platform: 'ios', push_token: 'not an expo token at all' }, 'push_token'],
    [{ platform: 'ios', push_token: 'plainstringtoken' }, 'Expo'],
    [{ platform: 'ios', push_token: TOKEN, device_name: 'x'.repeat(121) }, 'device_name'],
    [{ platform: 'ios', push_token: TOKEN, notify: 'yes' }, 'notify'],
    [null, 'JSON object'],
  ])('rejects %j', (body, field) => {
    const r = parseDeviceRegistration(body);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(field);
  });
});
