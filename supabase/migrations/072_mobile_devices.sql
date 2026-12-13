-- ============================================================
-- 072 — Mobile app groundwork: push-notification devices
--
-- The mobile app (not built yet) signs in with Supabase Auth and calls
-- /api/v1 with the user's access token. When it starts it registers
-- its push token here so the server can later notify that person
-- (new chat assigned, customer replied, broadcast finished).
--
-- Devices belong to a person, not an account: if the user moves to
-- another account (invitation redeem) their phone keeps working. To
-- notify an account's agents, join through profiles.user_id.
--
-- Writes go through POST/DELETE /api/v1/devices (service role) so the
-- token format is validated server-side; the owner may read and delete
-- their own rows directly.
-- ============================================================

CREATE TABLE IF NOT EXISTS mobile_devices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  platform      text NOT NULL CHECK (platform IN ('ios', 'android')),
  push_provider text NOT NULL DEFAULT 'expo' CHECK (push_provider IN ('expo', 'fcm', 'apns')),
  push_token    text NOT NULL CHECK (char_length(push_token) BETWEEN 8 AND 512),
  device_name   text CHECK (char_length(device_name) <= 120),
  app_version   text CHECK (char_length(app_version) <= 40),
  locale        text CHECK (char_length(locale) <= 20),
  notify        boolean NOT NULL DEFAULT true,
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- One row per token: re-registering the same phone (or a token that
  -- moved to another user after a sign-out/sign-in) updates in place.
  CONSTRAINT mobile_devices_token_unique UNIQUE (push_provider, push_token)
);

CREATE INDEX IF NOT EXISTS mobile_devices_user_idx ON mobile_devices (user_id);

ALTER TABLE mobile_devices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own devices" ON mobile_devices;
CREATE POLICY "Users read own devices" ON mobile_devices
  FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users delete own devices" ON mobile_devices;
CREATE POLICY "Users delete own devices" ON mobile_devices
  FOR DELETE USING (auth.uid() = user_id);

REVOKE INSERT, UPDATE ON mobile_devices FROM anon, authenticated;
