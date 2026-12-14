-- ============================================================
-- 075 — Omnichannel inbox
--
-- Until now every conversation was a WhatsApp thread. This adds the
-- other places customers talk to a business so they all land in the
-- same inbox, with the same AI first reply, routing, agent reports
-- and lead-source tracking:
--
--   web               live-chat widget on the client's website
--   instagram         Instagram Direct messages
--   facebook          Facebook Messenger (Page inbox)
--   instagram_comment comments on the client's Instagram posts
--   facebook_comment  comments on the client's Facebook Page posts
--   youtube_comment   comments on the client's YouTube videos
--   tiktok            TikTok comments (and DMs where TikTok allows it)
--
-- Design:
--   * `channels` — one row per connected account/page/widget. Holds the
--     platform tokens ENCRYPTED with the same key as whatsapp_config.
--     No member SELECT policy: tokens never reach the browser. The API
--     reads it with the service role after an account-role check.
--   * `contact_identities` — how a contact is known on each platform
--     (Instagram-scoped id, Page-scoped id, YouTube channel id, web
--     visitor id…). Unique per (account, channel_type, external_id).
--     A social-only contact has phone '' (tolerated since 022/040).
--   * `conversations.channel` — one thread per (account, contact,
--     channel). WhatsApp threads keep channel = 'whatsapp', so every
--     existing row and query keeps working.
--   * `messages.metadata` — platform context (post id, permalink,
--     comment id being answered).
--
-- Idempotent and additive, except the conversation uniqueness index
-- which is widened from (account, contact) to (account, contact,
-- channel) — strictly looser, so it can never reject existing data.
-- ============================================================

-- 1) Connected channels ------------------------------------------------

CREATE TABLE IF NOT EXISTS channels (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  type               text NOT NULL CHECK (type IN (
                       'web', 'instagram', 'facebook', 'youtube', 'tiktok'
                     )),
  -- Platform id of the connected asset: Page id, Instagram professional
  -- account id, YouTube channel id, TikTok business (open) id, or the
  -- widget's public key for `web`.
  external_id        text NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 200),
  name               text NOT NULL DEFAULT '' CHECK (char_length(name) <= 200),
  username           text CHECK (char_length(username) <= 200),
  access_token       text,      -- encrypted (lib/whatsapp/encryption)
  refresh_token      text,      -- encrypted
  token_expires_at   timestamptz,
  -- Non-secret settings: page_id for Instagram, widget colour/greeting,
  -- allowed website origins, which features are on (dm / comments).
  config             jsonb NOT NULL DEFAULT '{}'::jsonb
                       CHECK (jsonb_typeof(config) = 'object' AND octet_length(config::text) <= 16384),
  status             text NOT NULL DEFAULT 'active'
                       CHECK (status IN ('active', 'error', 'disconnected')),
  last_error         text CHECK (char_length(last_error) <= 1000),
  -- Polling cursor for platforms without webhooks (YouTube, TikTok).
  last_polled_at     timestamptz,
  poll_cursor        text CHECK (char_length(poll_cursor) <= 500),
  connected_by       uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  -- One account owns a given page / IG account / YT channel at a time,
  -- so an inbound webhook resolves to exactly one tenant.
  CONSTRAINT channels_type_external_unique UNIQUE (type, external_id)
);

CREATE INDEX IF NOT EXISTS channels_account_idx ON channels (account_id, type);

ALTER TABLE channels ENABLE ROW LEVEL SECURITY;
-- Deliberately no policies: only the service role reads or writes.

-- 2) Contact identities per platform ----------------------------------

CREATE TABLE IF NOT EXISTS contact_identities (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id    uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  channel_type  text NOT NULL CHECK (channel_type IN (
                  'web', 'instagram', 'facebook', 'youtube', 'tiktok'
                )),
  external_id   text NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 200),
  username      text CHECK (char_length(username) <= 200),
  profile_url   text CHECK (char_length(profile_url) <= 1000),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contact_identities_unique UNIQUE (account_id, channel_type, external_id)
);

CREATE INDEX IF NOT EXISTS contact_identities_contact_idx
  ON contact_identities (contact_id);

ALTER TABLE contact_identities ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Members read contact identities" ON contact_identities;
CREATE POLICY "Members read contact identities" ON contact_identities
  FOR SELECT USING (is_account_member(account_id, 'viewer'));

-- 3) Conversations carry their channel ---------------------------------

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'whatsapp',
  ADD COLUMN IF NOT EXISTS channel_id uuid REFERENCES channels(id) ON DELETE SET NULL;

ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_channel_check;
ALTER TABLE conversations
  ADD CONSTRAINT conversations_channel_check CHECK (channel IN (
    'whatsapp', 'web', 'instagram', 'facebook',
    'instagram_comment', 'facebook_comment', 'youtube_comment', 'tiktok'
  ));

-- One thread per contact PER CHANNEL (was: per contact, migration 036).
DROP INDEX IF EXISTS idx_conversations_account_contact;
CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_account_contact_channel
  ON conversations (account_id, contact_id, channel);

CREATE INDEX IF NOT EXISTS idx_conversations_account_channel
  ON conversations (account_id, channel, last_message_at DESC);

-- 4) Message context ----------------------------------------------------

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS metadata jsonb;

ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_metadata_shape;
ALTER TABLE messages
  ADD CONSTRAINT messages_metadata_shape CHECK (
    metadata IS NULL
    OR (jsonb_typeof(metadata) = 'object' AND octet_length(metadata::text) <= 8192)
  );

-- 5) redeem_invitation: guard the new tables --------------------------
-- Redefined from 073 unchanged except that a connected channel or a
-- platform identity also counts as "the old account has data", so
-- joining another account can never silently delete a connected Page.

CREATE OR REPLACE FUNCTION public.redeem_invitation(
  p_token_hash TEXT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_has_other_members BOOLEAN;
  v_has_data BOOLEAN;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, a.owner_user_id
  INTO v_old_account_id, v_old_account_owner
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = v_caller_id
  FOR UPDATE OF p, a;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF v_old_account_id = v_inv.account_id THEN
    RAISE EXCEPTION 'You are already a member of this account'
      USING ERRCODE = '23505';
  END IF;

  IF v_old_account_owner <> v_caller_id THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id
      AND user_id <> v_caller_id
  ) INTO v_has_other_members;

  IF v_has_other_members THEN
    RAISE EXCEPTION 'Your account has other members; remove them or transfer ownership before joining another account'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM contacts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM channels WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_identities WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversation_events WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tracking_links WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tracking_link_clicks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM billing_wallets WHERE account_id = v_old_account_id AND balance <> 0
    UNION ALL SELECT 1 FROM wallet_transactions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM wallet_topups WHERE account_id = v_old_account_id
    LIMIT 1
  ) INTO v_has_data;

  IF v_has_data THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = v_inv.account_id,
      account_role = v_inv.role
  WHERE user_id = v_caller_id;

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = v_caller_id
  WHERE id = v_inv.id;

  DELETE FROM accounts WHERE id = v_old_account_id;

  RETURN v_inv.account_id;
END;
$$;

ALTER FUNCTION public.redeem_invitation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT) TO authenticated;

-- 6) Realtime: the inbox already subscribes to conversations/messages;
--    nothing new to publish. channels stays server-only.

COMMENT ON TABLE channels IS
  'Connected non-WhatsApp channels (web widget, Instagram, Facebook Page, YouTube, TikTok). Tokens encrypted; service-role only.';
COMMENT ON COLUMN conversations.channel IS
  'Where the thread lives: whatsapp (default), web, instagram, facebook, instagram_comment, facebook_comment, youtube_comment, tiktok.';
