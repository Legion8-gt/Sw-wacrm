-- ============================================================
-- 077 — Agents see only their own chats
--
-- Until now every member of an account could read every conversation,
-- contact, deal and message. Teams with several agents want each agent
-- to work only on what is theirs.
--
--   1. `accounts.agent_visibility` — one account-wide choice, set by an
--      owner or admin in Settings:
--        'own'                — an agent sees only chats assigned to
--                               them (default)
--        'own_and_unassigned' — their chats plus the unassigned queue,
--                               so they can pick up new chats
--        'all'                — the old behaviour: everyone sees all
--      Owners, admins and viewers always see everything. The limit is
--      for the `agent` role.
--
--   2. Helpers `caller_chat_scope`, `can_view_conversation`,
--      `can_view_contact`, `can_view_deal`, used by the policies below
--      so the rule is enforced by the database for every client (web,
--      mobile, realtime), not only hidden in the UI.
--
--      An agent can see a contact when it has a chat they can see, a
--      deal assigned to them, or they created it. A deal: assigned to
--      them, created by them, or its contact is visible to them.
--
--   3. Conversations an agent creates themselves (Contact → Send) are
--      assigned to them, so they don't disappear from their own inbox.
--
--   4. Dashboard and report RPCs. They are SECURITY DEFINER (they would
--      otherwise bypass the new policies), so for a limited agent they
--      now run a copy owned by `wacrm_scoped_reader`, a role without
--      BYPASSRLS. The copy computes the same numbers over only the rows
--      the agent can see. The per-agent report returns only their own
--      row. Owners and admins get exactly what they got before.
--
--      If a later migration changes `dashboard_overview_full`,
--      `report_daily_trend_full`, `attribution_report_for_account` or
--      `agent_performance_report_for_account`, call
--      `public.refresh_scoped_report_copies()` afterwards so the scoped
--      copies pick up the change.
--
-- Idempotent: safe to run more than once.
-- ============================================================

-- ---------- 1. setting ---------------------------------------

ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS agent_visibility TEXT NOT NULL DEFAULT 'own';

ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_agent_visibility_valid;
ALTER TABLE accounts
  ADD CONSTRAINT accounts_agent_visibility_valid
  CHECK (agent_visibility IN ('own', 'own_and_unassigned', 'all'));

-- ---------- 2. helpers ---------------------------------------

-- The visibility rule that applies to the caller inside one account:
-- 'all' for owners, admins and viewers (and for agents when the account
-- shares everything), the account's setting for agents, NULL when the
-- caller is not a member.
CREATE OR REPLACE FUNCTION public.caller_chat_scope(p_account UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE WHEN p.account_role = 'agent' THEN a.agent_visibility ELSE 'all' END
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = auth.uid()
    AND p.account_id = p_account;
$$;

CREATE OR REPLACE FUNCTION public.can_view_conversation(p_account UUID, p_assigned UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    CASE public.caller_chat_scope(p_account)
      WHEN 'all' THEN true
      WHEN 'own_and_unassigned' THEN p_assigned IS NULL OR p_assigned = auth.uid()
      WHEN 'own' THEN p_assigned = auth.uid()
    END,
    false
  );
$$;

CREATE OR REPLACE FUNCTION public.can_view_contact(p_account UUID, p_contact UUID, p_created_by UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_scope TEXT := public.caller_chat_scope(p_account);
BEGIN
  IF v_scope IS NULL THEN
    RETURN false;
  END IF;
  IF v_scope = 'all' THEN
    RETURN true;
  END IF;
  IF p_created_by = auth.uid() THEN
    RETURN true;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM conversations c
    WHERE c.contact_id = p_contact
      AND c.account_id = p_account
      AND (c.assigned_agent_id = auth.uid()
           OR (v_scope = 'own_and_unassigned' AND c.assigned_agent_id IS NULL))
  ) OR EXISTS (
    SELECT 1 FROM deals d
    JOIN profiles pr ON pr.id = d.assigned_to
    WHERE d.contact_id = p_contact
      AND d.account_id = p_account
      AND pr.user_id = auth.uid()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.can_view_deal(
  p_account UUID, p_assigned_profile UUID, p_created_by UUID, p_contact UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_scope TEXT := public.caller_chat_scope(p_account);
BEGIN
  IF v_scope IS NULL THEN
    RETURN false;
  END IF;
  IF v_scope = 'all' OR p_created_by = auth.uid() THEN
    RETURN true;
  END IF;
  IF p_assigned_profile IS NOT NULL AND EXISTS (
    SELECT 1 FROM profiles pr WHERE pr.id = p_assigned_profile AND pr.user_id = auth.uid()
  ) THEN
    RETURN true;
  END IF;
  IF p_contact IS NULL THEN
    RETURN false;
  END IF;
  RETURN public.can_view_contact(
    p_account, p_contact, (SELECT ct.user_id FROM contacts ct WHERE ct.id = p_contact)
  );
END;
$$;

DO $$
DECLARE
  fn TEXT;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.caller_chat_scope(uuid)',
    'public.can_view_conversation(uuid, uuid)',
    'public.can_view_contact(uuid, uuid, uuid)',
    'public.can_view_deal(uuid, uuid, uuid, uuid)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', fn);
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS idx_conversations_contact_assignee
  ON conversations(contact_id, assigned_agent_id);
CREATE INDEX IF NOT EXISTS idx_deals_contact ON deals(contact_id);

-- ---------- 3. policies --------------------------------------

-- conversations
DROP POLICY IF EXISTS conversations_select ON conversations;
DROP POLICY IF EXISTS conversations_update ON conversations;
DROP POLICY IF EXISTS conversations_delete ON conversations;
CREATE POLICY conversations_select ON conversations FOR SELECT
  USING (public.can_view_conversation(account_id, assigned_agent_id));
-- WITH CHECK only needs agent membership so an agent can hand their
-- chat to a teammate (the row then leaves their view).
CREATE POLICY conversations_update ON conversations FOR UPDATE
  USING (is_account_member(account_id, 'agent')
         AND public.can_view_conversation(account_id, assigned_agent_id))
  WITH CHECK (is_account_member(account_id, 'agent'));
CREATE POLICY conversations_delete ON conversations FOR DELETE
  USING (is_account_member(account_id, 'agent')
         AND public.can_view_conversation(account_id, assigned_agent_id));

-- messages
DROP POLICY IF EXISTS messages_select ON messages;
DROP POLICY IF EXISTS messages_insert_own_agent ON messages;
CREATE POLICY messages_select ON messages FOR SELECT USING (
  EXISTS (SELECT 1 FROM conversations c
          WHERE c.id = messages.conversation_id
            AND public.can_view_conversation(c.account_id, c.assigned_agent_id))
);
CREATE POLICY messages_insert_own_agent ON messages
  FOR INSERT TO authenticated
  WITH CHECK (
    sender_type = 'agent'
    AND sender_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM conversations c
      WHERE c.id = messages.conversation_id
        AND is_account_member(c.account_id, 'agent')
        AND public.can_view_conversation(c.account_id, c.assigned_agent_id)
    )
  );

-- message_reactions
DROP POLICY IF EXISTS message_reactions_select ON message_reactions;
DROP POLICY IF EXISTS message_reactions_modify ON message_reactions;
CREATE POLICY message_reactions_select ON message_reactions FOR SELECT USING (
  EXISTS (SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
          WHERE m.id = message_reactions.message_id
            AND public.can_view_conversation(c.account_id, c.assigned_agent_id))
);
CREATE POLICY message_reactions_modify ON message_reactions FOR ALL USING (
  EXISTS (SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
          WHERE m.id = message_reactions.message_id
            AND is_account_member(c.account_id, 'agent')
            AND public.can_view_conversation(c.account_id, c.assigned_agent_id))
) WITH CHECK (
  EXISTS (SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
          WHERE m.id = message_reactions.message_id
            AND is_account_member(c.account_id, 'agent')
            AND public.can_view_conversation(c.account_id, c.assigned_agent_id))
);

-- conversation_events (activity log)
DROP POLICY IF EXISTS conversation_events_select ON conversation_events;
CREATE POLICY conversation_events_select ON conversation_events FOR SELECT USING (
  is_account_member(account_id)
  AND EXISTS (SELECT 1 FROM conversations c
              WHERE c.id = conversation_events.conversation_id
                AND public.can_view_conversation(c.account_id, c.assigned_agent_id))
);

-- contacts
DROP POLICY IF EXISTS contacts_select ON contacts;
DROP POLICY IF EXISTS contacts_update ON contacts;
DROP POLICY IF EXISTS contacts_delete ON contacts;
CREATE POLICY contacts_select ON contacts FOR SELECT
  USING (public.can_view_contact(account_id, id, user_id));
CREATE POLICY contacts_update ON contacts FOR UPDATE
  USING (is_account_member(account_id, 'agent')
         AND public.can_view_contact(account_id, id, user_id));
CREATE POLICY contacts_delete ON contacts FOR DELETE
  USING (is_account_member(account_id, 'agent')
         AND public.can_view_contact(account_id, id, user_id));

-- contact children
DROP POLICY IF EXISTS contact_tags_select ON contact_tags;
DROP POLICY IF EXISTS contact_tags_modify ON contact_tags;
CREATE POLICY contact_tags_select ON contact_tags FOR SELECT USING (
  EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_tags.contact_id
          AND public.can_view_contact(c.account_id, c.id, c.user_id))
);
CREATE POLICY contact_tags_modify ON contact_tags FOR ALL USING (
  EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_tags.contact_id
          AND is_account_member(c.account_id, 'agent')
          AND public.can_view_contact(c.account_id, c.id, c.user_id))
) WITH CHECK (
  EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_tags.contact_id
          AND is_account_member(c.account_id, 'agent')
          AND public.can_view_contact(c.account_id, c.id, c.user_id))
);

DROP POLICY IF EXISTS contact_custom_values_select ON contact_custom_values;
DROP POLICY IF EXISTS contact_custom_values_modify ON contact_custom_values;
CREATE POLICY contact_custom_values_select ON contact_custom_values FOR SELECT USING (
  EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_custom_values.contact_id
          AND public.can_view_contact(c.account_id, c.id, c.user_id))
);
CREATE POLICY contact_custom_values_modify ON contact_custom_values FOR ALL USING (
  EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_custom_values.contact_id
          AND is_account_member(c.account_id, 'agent')
          AND public.can_view_contact(c.account_id, c.id, c.user_id))
) WITH CHECK (
  EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_custom_values.contact_id
          AND is_account_member(c.account_id, 'agent')
          AND public.can_view_contact(c.account_id, c.id, c.user_id))
);

DROP POLICY IF EXISTS contact_notes_select ON contact_notes;
DROP POLICY IF EXISTS contact_notes_insert ON contact_notes;
DROP POLICY IF EXISTS contact_notes_update ON contact_notes;
DROP POLICY IF EXISTS contact_notes_delete ON contact_notes;
CREATE POLICY contact_notes_select ON contact_notes FOR SELECT USING (
  EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_notes.contact_id
          AND c.account_id = contact_notes.account_id
          AND public.can_view_contact(c.account_id, c.id, c.user_id))
);
CREATE POLICY contact_notes_insert ON contact_notes FOR INSERT WITH CHECK (
  is_account_member(account_id, 'agent')
  AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_notes.contact_id
              AND c.account_id = contact_notes.account_id
              AND public.can_view_contact(c.account_id, c.id, c.user_id))
);
CREATE POLICY contact_notes_update ON contact_notes FOR UPDATE USING (
  is_account_member(account_id, 'agent')
  AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_notes.contact_id
              AND public.can_view_contact(c.account_id, c.id, c.user_id))
);
CREATE POLICY contact_notes_delete ON contact_notes FOR DELETE USING (
  is_account_member(account_id, 'agent')
  AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_notes.contact_id
              AND public.can_view_contact(c.account_id, c.id, c.user_id))
);

DROP POLICY IF EXISTS "Members read contact identities" ON contact_identities;
CREATE POLICY "Members read contact identities" ON contact_identities FOR SELECT USING (
  EXISTS (SELECT 1 FROM contacts c WHERE c.id = contact_identities.contact_id
          AND public.can_view_contact(c.account_id, c.id, c.user_id))
);

-- deals
DROP POLICY IF EXISTS deals_select ON deals;
DROP POLICY IF EXISTS deals_update ON deals;
DROP POLICY IF EXISTS deals_delete ON deals;
CREATE POLICY deals_select ON deals FOR SELECT
  USING (public.can_view_deal(account_id, assigned_to, user_id, contact_id));
CREATE POLICY deals_update ON deals FOR UPDATE
  USING (is_account_member(account_id, 'agent')
         AND public.can_view_deal(account_id, assigned_to, user_id, contact_id))
  WITH CHECK (is_account_member(account_id, 'agent'));
CREATE POLICY deals_delete ON deals FOR DELETE
  USING (is_account_member(account_id, 'agent')
         AND public.can_view_deal(account_id, assigned_to, user_id, contact_id));

-- broadcast recipients carry contact ids and delivery state per person
DROP POLICY IF EXISTS broadcast_recipients_select ON broadcast_recipients;
CREATE POLICY broadcast_recipients_select ON broadcast_recipients FOR SELECT USING (
  EXISTS (SELECT 1 FROM broadcasts b
          WHERE b.id = broadcast_recipients.broadcast_id
            AND is_account_member(b.account_id)
            AND (public.caller_chat_scope(b.account_id) = 'all'
                 OR EXISTS (SELECT 1 FROM contacts c
                            WHERE c.id = broadcast_recipients.contact_id
                              AND public.can_view_contact(c.account_id, c.id, c.user_id))))
);

-- ---------- 4. self-assign what a limited agent creates -------

CREATE OR REPLACE FUNCTION public.assign_new_conversation_to_limited_agent()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.assigned_agent_id IS NULL
     AND auth.uid() IS NOT NULL
     AND public.caller_chat_scope(NEW.account_id) IN ('own', 'own_and_unassigned') THEN
    NEW.assigned_agent_id := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.assign_new_conversation_to_limited_agent() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.assign_new_conversation_to_limited_agent() FROM PUBLIC, anon, authenticated;

-- Named to sort before enforce_conversation_assignee_membership (055)
-- so the membership check still runs on the value set here.
DROP TRIGGER IF EXISTS a_assign_new_conversation_to_limited_agent ON conversations;
CREATE TRIGGER a_assign_new_conversation_to_limited_agent
  BEFORE INSERT ON conversations
  FOR EACH ROW EXECUTE FUNCTION public.assign_new_conversation_to_limited_agent();

-- Hand a chat to someone else (or back to the queue / the bot). A plain
-- UPDATE can't do this for a limited agent: Postgres checks the SELECT
-- policy against the new row too, and once the chat belongs to someone
-- else the agent can no longer see it. This checks access on the row as
-- it is now, then writes. The 055 membership trigger still vets the new
-- assignee (a non-member is turned into "unassigned"). Returns the
-- assignee that was stored.
CREATE OR REPLACE FUNCTION public.assign_conversation(
  p_conversation_id UUID,
  p_agent_id UUID
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_conv conversations%ROWTYPE;
  v_result UUID;
BEGIN
  SELECT * INTO v_conv FROM conversations WHERE id = p_conversation_id FOR UPDATE;
  IF NOT FOUND
     OR NOT is_account_member(v_conv.account_id, 'agent')
     OR NOT public.can_view_conversation(v_conv.account_id, v_conv.assigned_agent_id) THEN
    RAISE EXCEPTION 'conversation not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE conversations SET assigned_agent_id = p_agent_id
  WHERE id = p_conversation_id
  RETURNING assigned_agent_id INTO v_result;
  RETURN v_result;
END;
$$;

ALTER FUNCTION public.assign_conversation(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.assign_conversation(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_conversation(UUID, UUID) TO authenticated;

-- ---------- 5. dashboard and report RPCs ---------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wacrm_scoped_reader') THEN
    CREATE ROLE wacrm_scoped_reader NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

-- Same table rights and policies as a signed-in user (policies written
-- TO authenticated apply through membership), and nothing more.
GRANT authenticated TO wacrm_scoped_reader;
-- postgres must be able to hand function ownership to the role.
GRANT wacrm_scoped_reader TO postgres;

-- Keep the original bodies under *_full names, once.
DO $$
BEGIN
  IF to_regprocedure('public.dashboard_overview_full(integer, text)') IS NULL THEN
    ALTER FUNCTION public.dashboard_overview(INTEGER, TEXT) RENAME TO dashboard_overview_full;
  END IF;
  IF to_regprocedure('public.report_daily_trend_full(timestamptz, timestamptz, text)') IS NULL THEN
    ALTER FUNCTION public.report_daily_trend(TIMESTAMPTZ, TIMESTAMPTZ, TEXT) RENAME TO report_daily_trend_full;
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.dashboard_overview_full(INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.report_daily_trend_full(TIMESTAMPTZ, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated;

-- (Re)build each `<name>_scoped` copy from the current `<source>`: same
-- body, owned by wacrm_scoped_reader so RLS applies inside it.
CREATE OR REPLACE FUNCTION public.refresh_scoped_report_copies()
RETURNS VOID
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  r RECORD;
  v_def TEXT;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('dashboard_overview_full', 'dashboard_overview_scoped', 'integer, text'),
      ('report_daily_trend_full', 'report_daily_trend_scoped', 'timestamptz, timestamptz, text'),
      ('attribution_report_for_account', 'attribution_report_for_account_scoped', 'uuid, timestamptz, timestamptz'),
      ('agent_performance_report_for_account', 'agent_performance_report_for_account_scoped', 'uuid, timestamptz, timestamptz')
    ) AS t(src, dst, args)
  LOOP
    -- ALTER ... OWNER needs the new owner to hold CREATE on the schema;
    -- it is granted only for the duration of this call.
    EXECUTE 'GRANT CREATE ON SCHEMA public TO wacrm_scoped_reader';
    v_def := pg_get_functiondef(format('public.%s(%s)', r.src, r.args)::regprocedure);
    v_def := replace(v_def, format('FUNCTION public.%s(', r.src), format('FUNCTION public.%s(', r.dst));
    EXECUTE v_def;
    EXECUTE format('ALTER FUNCTION public.%s(%s) OWNER TO wacrm_scoped_reader', r.dst, r.args);
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s(%s) FROM PUBLIC, anon, authenticated', r.dst, r.args);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s(%s) TO postgres, service_role', r.dst, r.args);
  END LOOP;
  EXECUTE 'REVOKE CREATE ON SCHEMA public FROM wacrm_scoped_reader';
END;
$$;

ALTER FUNCTION public.refresh_scoped_report_copies() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.refresh_scoped_report_copies() FROM PUBLIC, anon, authenticated;

DO $$ BEGIN PERFORM public.refresh_scoped_report_copies(); END $$;

-- Entry points the app calls: same signatures and grants as before.
CREATE OR REPLACE FUNCTION public.dashboard_overview(
  p_days INTEGER,
  p_tz TEXT DEFAULT 'UTC'
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
BEGIN
  SELECT p.account_id INTO v_account FROM profiles p WHERE p.user_id = auth.uid();
  IF v_account IS NOT NULL AND public.caller_chat_scope(v_account) <> 'all' THEN
    RETURN public.dashboard_overview_scoped(p_days, p_tz);
  END IF;
  RETURN public.dashboard_overview_full(p_days, p_tz);
END;
$$;

CREATE OR REPLACE FUNCTION public.report_daily_trend(
  p_from TIMESTAMPTZ,
  p_to TIMESTAMPTZ,
  p_tz TEXT DEFAULT 'UTC'
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
BEGIN
  SELECT p.account_id INTO v_account FROM profiles p WHERE p.user_id = auth.uid();
  IF v_account IS NOT NULL AND public.caller_chat_scope(v_account) <> 'all' THEN
    RETURN public.report_daily_trend_scoped(p_from, p_to, p_tz);
  END IF;
  RETURN public.report_daily_trend_full(p_from, p_to, p_tz);
END;
$$;

CREATE OR REPLACE FUNCTION public.attribution_report(
  p_from TIMESTAMPTZ,
  p_to TIMESTAMPTZ
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
BEGIN
  SELECT p.account_id INTO v_account FROM profiles p WHERE p.user_id = auth.uid();
  IF v_account IS NULL THEN
    RAISE EXCEPTION 'caller is not a member of an account' USING ERRCODE = '42501';
  END IF;
  IF public.caller_chat_scope(v_account) <> 'all' THEN
    RETURN public.attribution_report_for_account_scoped(v_account, p_from, p_to);
  END IF;
  RETURN public.attribution_report_for_account(v_account, p_from, p_to);
END;
$$;

-- A limited agent sees their own row of the team table; the AI block
-- is computed over the chats they can see.
CREATE OR REPLACE FUNCTION public.agent_performance_report(
  p_from TIMESTAMPTZ,
  p_to TIMESTAMPTZ
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_full JSONB;
  v_scoped JSONB;
BEGIN
  SELECT p.account_id INTO v_account FROM profiles p WHERE p.user_id = auth.uid();
  IF v_account IS NULL THEN
    RAISE EXCEPTION 'caller is not a member of an account' USING ERRCODE = '42501';
  END IF;
  IF public.caller_chat_scope(v_account) = 'all' THEN
    RETURN public.agent_performance_report_for_account(v_account, p_from, p_to);
  END IF;
  v_full := public.agent_performance_report_for_account(v_account, p_from, p_to);
  v_scoped := public.agent_performance_report_for_account_scoped(v_account, p_from, p_to);
  RETURN jsonb_build_object(
    'agents', COALESCE((
      SELECT jsonb_agg(a) FROM jsonb_array_elements(v_full->'agents') a
      WHERE a->>'userId' = auth.uid()::text
    ), '[]'::jsonb),
    'ai', v_scoped->'ai'
  );
END;
$$;

DO $$
DECLARE
  fn TEXT;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.dashboard_overview(integer, text)',
    'public.report_daily_trend(timestamptz, timestamptz, text)',
    'public.attribution_report(timestamptz, timestamptz)',
    'public.agent_performance_report(timestamptz, timestamptz)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', fn);
  END LOOP;
END $$;
