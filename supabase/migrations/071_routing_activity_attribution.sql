-- ============================================================
-- 071_routing_activity_attribution.sql
--
-- Three features that build on each other:
--
--   1. Auto-routing. When a conversation needs a human (AI handed off,
--      AI hit its reply cap, or AI is not on at all), it is assigned
--      to an eligible teammate automatically instead of waiting in the
--      shared queue. Strategies: 'manual' (off — the previous
--      behaviour), 'round_robin', 'least_busy'. Configured on the
--      account row (same RLS as reply_target_minutes).
--
--   2. Activity log. `conversation_events` records assignment,
--      auto-routing, AI handoff, close and reopen — written by
--      triggers, so no code path (inbox, API, automations, flows,
--      routing) can forget to log. Per-agent reports are computed from
--      it plus `messages`.
--
--   3. Lead-source attribution. `tracking_links` are short links per
--      social channel / campaign that open WhatsApp with a prefilled
--      message carrying a ref code; the webhook stamps the contact's
--      first-touch channel from that code (or from a Meta
--      Click-to-WhatsApp referral). Clicks are logged per link.
--
-- Reporting RPCs: agent_performance_report, attribution_report.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- ---- 1. routing settings ------------------------------------
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS routing_strategy TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS routing_online_only BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS routing_max_open INTEGER,
  ADD COLUMN IF NOT EXISTS routing_excluded_ids UUID[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS routing_last_agent_id UUID;

ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_routing_strategy_valid;
ALTER TABLE accounts
  ADD CONSTRAINT accounts_routing_strategy_valid
  CHECK (routing_strategy IN ('manual', 'round_robin', 'least_busy'));

ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_routing_max_open_range;
ALTER TABLE accounts
  ADD CONSTRAINT accounts_routing_max_open_range
  CHECK (routing_max_open IS NULL OR routing_max_open BETWEEN 1 AND 1000);

ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_routing_excluded_ids_size;
ALTER TABLE accounts
  ADD CONSTRAINT accounts_routing_excluded_ids_size
  CHECK (cardinality(routing_excluded_ids) <= 500);

CREATE INDEX IF NOT EXISTS idx_conversations_account_assignee_open
  ON conversations(account_id, assigned_agent_id)
  WHERE status <> 'closed' AND assigned_agent_id IS NOT NULL;

-- ---- 2. activity log ----------------------------------------
CREATE TABLE IF NOT EXISTS conversation_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  event_type      TEXT NOT NULL CHECK (event_type IN (
                    'assigned', 'unassigned', 'auto_routed',
                    'ai_handoff', 'closed', 'reopened'
                  )),
  -- Who the event is about (assignee for assigned/auto_routed, the
  -- owner at the time for closed / ai_handoff / unassigned).
  agent_id        UUID,
  -- Who caused it; NULL for system actors (webhook, routing, AI).
  actor_id        UUID,
  metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_conversation_events_account_created
  ON conversation_events(account_id, created_at);
CREATE INDEX IF NOT EXISTS idx_conversation_events_conversation
  ON conversation_events(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_conversation_events_agent
  ON conversation_events(account_id, agent_id, created_at)
  WHERE agent_id IS NOT NULL;

ALTER TABLE conversation_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS conversation_events_select ON conversation_events;
CREATE POLICY conversation_events_select ON conversation_events FOR SELECT
  USING (is_account_member(account_id));
-- No client write policy: rows are written only by the trigger below.
REVOKE INSERT, UPDATE, DELETE ON conversation_events FROM anon, authenticated;
GRANT SELECT ON conversation_events TO authenticated;
GRANT ALL ON conversation_events TO service_role;

CREATE OR REPLACE FUNCTION public.log_conversation_events()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor UUID := auth.uid();
  v_source TEXT := NULLIF(current_setting('wacrm.assign_source', true), '');
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.assigned_agent_id IS NOT NULL THEN
      INSERT INTO conversation_events (account_id, conversation_id, event_type, agent_id, actor_id)
      VALUES (NEW.account_id, NEW.id, 'assigned', NEW.assigned_agent_id, v_actor);
    END IF;
    RETURN NULL;
  END IF;

  IF NEW.assigned_agent_id IS DISTINCT FROM OLD.assigned_agent_id THEN
    IF NEW.assigned_agent_id IS NULL THEN
      INSERT INTO conversation_events (account_id, conversation_id, event_type, agent_id, actor_id)
      VALUES (NEW.account_id, NEW.id, 'unassigned', OLD.assigned_agent_id, v_actor);
    ELSE
      INSERT INTO conversation_events (account_id, conversation_id, event_type, agent_id, actor_id, metadata)
      VALUES (
        NEW.account_id, NEW.id,
        CASE WHEN v_source LIKE 'auto_route:%' THEN 'auto_routed' ELSE 'assigned' END,
        NEW.assigned_agent_id, v_actor,
        CASE
          WHEN v_source LIKE 'auto_route:%'
            THEN jsonb_build_object('strategy', substr(v_source, 12))
          WHEN OLD.assigned_agent_id IS NOT NULL
            THEN jsonb_build_object('from_agent_id', OLD.assigned_agent_id)
          ELSE '{}'::jsonb
        END
      );
    END IF;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'closed' THEN
      INSERT INTO conversation_events (account_id, conversation_id, event_type, agent_id, actor_id)
      VALUES (NEW.account_id, NEW.id, 'closed', NEW.assigned_agent_id, v_actor);
    ELSIF OLD.status = 'closed' THEN
      INSERT INTO conversation_events (account_id, conversation_id, event_type, agent_id, actor_id)
      VALUES (NEW.account_id, NEW.id, 'reopened', NEW.assigned_agent_id, v_actor);
    END IF;
  END IF;

  IF NEW.ai_handoff_summary IS NOT NULL
     AND NEW.ai_handoff_summary IS DISTINCT FROM OLD.ai_handoff_summary THEN
    INSERT INTO conversation_events (account_id, conversation_id, event_type, agent_id, actor_id, metadata)
    VALUES (
      NEW.account_id, NEW.id, 'ai_handoff', NEW.assigned_agent_id, NULL,
      jsonb_build_object('ai_reply_count', COALESCE(NEW.ai_reply_count, 0))
    );
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION public.log_conversation_events() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.log_conversation_events() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS conversations_log_events ON conversations;
CREATE TRIGGER conversations_log_events
  AFTER INSERT OR UPDATE OF assigned_agent_id, status, ai_handoff_summary ON conversations
  FOR EACH ROW EXECUTE FUNCTION public.log_conversation_events();

-- ---- routing RPC (service role only) ------------------------
-- Picks an eligible teammate for an unassigned, open conversation and
-- assigns it atomically. Returns the chosen user id, or NULL when
-- routing is off, the thread is already owned/closed, or nobody is
-- eligible (it then stays in the shared queue, as before).
--
-- Eligible: a member of the account with role owner/admin/agent, not
-- in routing_excluded_ids, online (fresh heartbeat, status 'online')
-- when routing_online_only, and under routing_max_open when set.
-- The account row is locked FOR UPDATE so concurrent inbounds
-- serialize and round-robin never hands two threads to the same
-- "next" agent by racing on routing_last_agent_id.
CREATE OR REPLACE FUNCTION public.route_conversation(p_conversation_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_strategy TEXT;
  v_online_only BOOLEAN;
  v_max_open INTEGER;
  v_excluded UUID[];
  v_last UUID;
  v_pick UUID;
BEGIN
  SELECT c.account_id INTO v_account
  FROM conversations c
  WHERE c.id = p_conversation_id
    AND c.assigned_agent_id IS NULL
    AND c.status <> 'closed';
  IF v_account IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT a.routing_strategy, a.routing_online_only, a.routing_max_open,
         a.routing_excluded_ids, a.routing_last_agent_id
    INTO v_strategy, v_online_only, v_max_open, v_excluded, v_last
  FROM accounts a
  WHERE a.id = v_account
  FOR UPDATE;

  IF v_strategy IS NULL OR v_strategy = 'manual' THEN
    RETURN NULL;
  END IF;

  WITH candidates AS (
    SELECT
      p.user_id,
      (
        SELECT count(*) FROM conversations c
        WHERE c.account_id = v_account
          AND c.assigned_agent_id = p.user_id
          AND c.status <> 'closed'
      ) AS open_count
    FROM profiles p
    LEFT JOIN member_presence mp
      ON mp.user_id = p.user_id AND mp.account_id = v_account
    WHERE p.account_id = v_account
      AND p.account_role IN ('owner', 'admin', 'agent')
      AND NOT (p.user_id = ANY (COALESCE(v_excluded, '{}')))
      AND (
        NOT v_online_only
        OR (mp.status = 'online' AND mp.last_seen_at > now() - interval '75 seconds')
      )
  ),
  eligible AS (
    SELECT * FROM candidates
    WHERE v_max_open IS NULL OR open_count < v_max_open
  )
  SELECT e.user_id INTO v_pick
  FROM eligible e
  ORDER BY
    -- least_busy: fewest open threads; round-robin order breaks ties.
    CASE WHEN v_strategy = 'least_busy' THEN e.open_count ELSE 0 END,
    -- round_robin: the first user after the last pick, wrapping around.
    CASE WHEN v_last IS NOT NULL AND e.user_id > v_last THEN 0 ELSE 1 END,
    e.user_id
  LIMIT 1;

  IF v_pick IS NULL THEN
    RETURN NULL;
  END IF;

  PERFORM set_config('wacrm.assign_source', 'auto_route:' || v_strategy, true);
  UPDATE conversations
  SET assigned_agent_id = v_pick
  WHERE id = p_conversation_id
    AND assigned_agent_id IS NULL;
  PERFORM set_config('wacrm.assign_source', '', true);

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  UPDATE accounts SET routing_last_agent_id = v_pick WHERE id = v_account;
  RETURN v_pick;
END;
$$;

ALTER FUNCTION public.route_conversation(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.route_conversation(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.route_conversation(UUID) TO service_role;

-- ---- 3. attribution -----------------------------------------
CREATE TABLE IF NOT EXISTS tracking_links (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  slug            TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,47}$'),
  ref_code        TEXT NOT NULL UNIQUE CHECK (ref_code ~ '^[A-Z0-9]{6}$'),
  name            TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  channel         TEXT NOT NULL CHECK (channel IN (
                    'instagram', 'facebook', 'tiktok', 'youtube', 'x',
                    'linkedin', 'google_ads', 'meta_ads', 'tiktok_ads',
                    'website', 'email', 'offline', 'other'
                  )),
  campaign        TEXT CHECK (campaign IS NULL OR char_length(campaign) <= 120),
  wa_phone        TEXT NOT NULL CHECK (wa_phone ~ '^[1-9][0-9]{6,14}$'),
  prefill_message TEXT CHECK (prefill_message IS NULL OR char_length(prefill_message) <= 500),
  click_count     INTEGER NOT NULL DEFAULT 0,
  archived_at     TIMESTAMPTZ,
  created_by      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tracking_links_account ON tracking_links(account_id, created_at);

ALTER TABLE tracking_links ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tracking_links_select ON tracking_links;
DROP POLICY IF EXISTS tracking_links_insert ON tracking_links;
DROP POLICY IF EXISTS tracking_links_update ON tracking_links;
DROP POLICY IF EXISTS tracking_links_delete ON tracking_links;
CREATE POLICY tracking_links_select ON tracking_links FOR SELECT
  USING (is_account_member(account_id));
CREATE POLICY tracking_links_insert ON tracking_links FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));
CREATE POLICY tracking_links_update ON tracking_links FOR UPDATE
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));
CREATE POLICY tracking_links_delete ON tracking_links FOR DELETE
  USING (is_account_member(account_id, 'admin'));
-- Clients may never touch the counter or move a link between accounts.
REVOKE UPDATE ON tracking_links FROM authenticated;
GRANT UPDATE (name, campaign, prefill_message, wa_phone, archived_at) ON tracking_links TO authenticated;

-- Belt and braces for the column grant above (a later blanket GRANT
-- would silently undo it): a signed-in caller's UPDATE keeps the
-- identity and counter columns as they were. The service role (no
-- auth.uid()) is unaffected, so record_tracking_click still counts.
CREATE OR REPLACE FUNCTION public.protect_tracking_link_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    NEW.id := OLD.id;
    NEW.account_id := OLD.account_id;
    NEW.slug := OLD.slug;
    NEW.ref_code := OLD.ref_code;
    NEW.channel := OLD.channel;
    NEW.click_count := OLD.click_count;
    NEW.created_by := OLD.created_by;
    NEW.created_at := OLD.created_at;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tracking_links_protect_columns ON tracking_links;
CREATE TRIGGER tracking_links_protect_columns
  BEFORE UPDATE ON tracking_links
  FOR EACH ROW EXECUTE FUNCTION public.protect_tracking_link_columns();

-- Stamp the creator server-side.
CREATE OR REPLACE FUNCTION public.stamp_tracking_link_creator()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    NEW.created_by := auth.uid();
    NEW.click_count := 0;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tracking_links_stamp_creator ON tracking_links;
CREATE TRIGGER tracking_links_stamp_creator
  BEFORE INSERT ON tracking_links
  FOR EACH ROW EXECUTE FUNCTION public.stamp_tracking_link_creator();

CREATE TABLE IF NOT EXISTS tracking_link_clicks (
  id            BIGSERIAL PRIMARY KEY,
  link_id       UUID NOT NULL REFERENCES tracking_links(id) ON DELETE CASCADE,
  account_id    UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  referrer_host TEXT CHECK (referrer_host IS NULL OR char_length(referrer_host) <= 255),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tracking_link_clicks_account_created
  ON tracking_link_clicks(account_id, created_at);

ALTER TABLE tracking_link_clicks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tracking_link_clicks_select ON tracking_link_clicks;
CREATE POLICY tracking_link_clicks_select ON tracking_link_clicks FOR SELECT
  USING (is_account_member(account_id));
REVOKE INSERT, UPDATE, DELETE ON tracking_link_clicks FROM anon, authenticated;
GRANT SELECT ON tracking_link_clicks TO authenticated;
GRANT ALL ON tracking_link_clicks TO service_role;

-- Public redirect bookkeeping, called by the /l/[slug] route with the
-- service role. Returns what the route needs to build the wa.me URL,
-- or nothing for an unknown / archived slug.
CREATE OR REPLACE FUNCTION public.record_tracking_click(
  p_slug TEXT,
  p_referrer_host TEXT DEFAULT NULL
) RETURNS TABLE (wa_phone TEXT, prefill_message TEXT, ref_code TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_link tracking_links%ROWTYPE;
BEGIN
  UPDATE tracking_links t
  SET click_count = t.click_count + 1
  WHERE t.slug = lower(p_slug) AND t.archived_at IS NULL
  RETURNING t.* INTO v_link;

  IF v_link.id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO tracking_link_clicks (link_id, account_id, referrer_host)
  VALUES (v_link.id, v_link.account_id, left(NULLIF(p_referrer_host, ''), 255));

  wa_phone := v_link.wa_phone;
  prefill_message := v_link.prefill_message;
  ref_code := v_link.ref_code;
  RETURN NEXT;
END;
$$;

ALTER FUNCTION public.record_tracking_click(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_tracking_click(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_tracking_click(TEXT, TEXT) TO service_role;

ALTER TABLE contacts
  ADD COLUMN IF NOT EXISTS acquisition_channel TEXT,
  ADD COLUMN IF NOT EXISTS acquisition_campaign TEXT,
  ADD COLUMN IF NOT EXISTS tracking_link_id UUID REFERENCES tracking_links(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS acquired_at TIMESTAMPTZ;

ALTER TABLE contacts DROP CONSTRAINT IF EXISTS contacts_acquisition_shape;
ALTER TABLE contacts
  ADD CONSTRAINT contacts_acquisition_shape
  CHECK (
    (acquisition_channel IS NULL OR char_length(acquisition_channel) <= 32)
    AND (acquisition_campaign IS NULL OR char_length(acquisition_campaign) <= 200)
  );

CREATE INDEX IF NOT EXISTS idx_contacts_account_acquired
  ON contacts(account_id, acquired_at)
  WHERE acquisition_channel IS NOT NULL;

-- ---- reporting RPCs -----------------------------------------
-- Both resolve the account from the caller (never client-supplied),
-- like dashboard_overview, and cap the window at 366 days.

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
  v_agents JSONB;
  v_ai JSONB;
BEGIN
  SELECT p.account_id INTO v_account FROM profiles p WHERE p.user_id = auth.uid();
  IF v_account IS NULL THEN
    RAISE EXCEPTION 'caller is not a member of an account' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from OR p_to - p_from > interval '366 days' THEN
    RAISE EXCEPTION 'invalid report window' USING ERRCODE = '22023';
  END IF;

  WITH members AS (
    SELECT p.user_id, p.full_name, p.avatar_url, p.account_role
    FROM profiles p WHERE p.account_id = v_account
  ),
  ev AS (
    SELECT * FROM conversation_events e
    WHERE e.account_id = v_account AND e.created_at >= p_from AND e.created_at < p_to
  ),
  -- Pickup time: from each assignment to that agent's first reply on
  -- the thread after it (unanswered assignments are left out).
  pickups AS (
    SELECT
      e.agent_id,
      extract(epoch FROM r.created_at - e.created_at) / 60.0 AS minutes
    FROM ev e
    CROSS JOIN LATERAL (
      SELECT m.created_at FROM messages m
      WHERE m.conversation_id = e.conversation_id
        AND m.sender_type = 'agent'
        AND m.sender_id = e.agent_id
        AND m.status <> 'failed'
        AND m.created_at >= e.created_at
      ORDER BY m.created_at
      LIMIT 1
    ) r
    WHERE e.event_type IN ('assigned', 'auto_routed') AND e.agent_id IS NOT NULL
  ),
  -- Resolution time: close event back to the thread's first assignment
  -- to the closing agent.
  resolutions AS (
    SELECT
      e.agent_id,
      extract(epoch FROM e.created_at - fa.first_at) / 60.0 AS minutes
    FROM ev e
    CROSS JOIN LATERAL (
      SELECT min(a.created_at) AS first_at FROM conversation_events a
      WHERE a.conversation_id = e.conversation_id
        AND a.agent_id = e.agent_id
        AND a.event_type IN ('assigned', 'auto_routed')
        AND a.created_at <= e.created_at
    ) fa
    WHERE e.event_type = 'closed' AND e.agent_id IS NOT NULL AND fa.first_at IS NOT NULL
  ),
  replies AS (
    SELECT m.sender_id AS agent_id, count(*) AS n, count(DISTINCT m.conversation_id) AS threads
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    WHERE c.account_id = v_account
      AND m.sender_type = 'agent'
      AND m.status <> 'failed'
      AND m.created_at >= p_from AND m.created_at < p_to
    GROUP BY m.sender_id
  ),
  won AS (
    SELECT COALESCE(ap.user_id, cv.assigned_agent_id) AS agent_id,
           count(*) AS n, COALESCE(sum(d.value), 0) AS value
    FROM deals d
    LEFT JOIN profiles ap ON ap.id = d.assigned_to
    LEFT JOIN conversations cv ON cv.id = d.conversation_id
    WHERE d.account_id = v_account
      AND d.status = 'won'
      AND d.closed_at >= p_from AND d.closed_at < p_to
    GROUP BY 1
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'userId', mb.user_id,
    'name', mb.full_name,
    'avatarUrl', mb.avatar_url,
    'role', mb.account_role,
    'assigned', (SELECT count(*) FROM ev WHERE ev.agent_id = mb.user_id AND ev.event_type IN ('assigned', 'auto_routed')),
    'autoRouted', (SELECT count(*) FROM ev WHERE ev.agent_id = mb.user_id AND ev.event_type = 'auto_routed'),
    'handoffsReceived', (
      SELECT count(*) FROM ev h
      WHERE h.event_type = 'ai_handoff'
        AND EXISTS (
          SELECT 1 FROM ev a
          WHERE a.conversation_id = h.conversation_id
            AND a.agent_id = mb.user_id
            AND a.event_type IN ('assigned', 'auto_routed')
            AND a.created_at >= h.created_at
        )
    ),
    'closed', (SELECT count(*) FROM ev WHERE ev.agent_id = mb.user_id AND ev.event_type = 'closed'),
    'reopened', (SELECT count(*) FROM ev WHERE ev.agent_id = mb.user_id AND ev.event_type = 'reopened'),
    'replies', COALESCE((SELECT r.n FROM replies r WHERE r.agent_id = mb.user_id), 0),
    'threadsReplied', COALESCE((SELECT r.threads FROM replies r WHERE r.agent_id = mb.user_id), 0),
    'openNow', (
      SELECT count(*) FROM conversations c
      WHERE c.account_id = v_account AND c.status <> 'closed' AND c.assigned_agent_id = mb.user_id
    ),
    'medianPickupMinutes', (
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes) FROM pickups WHERE pickups.agent_id = mb.user_id
    ),
    'medianResolutionMinutes', (
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes) FROM resolutions WHERE resolutions.agent_id = mb.user_id
    ),
    'dealsWon', COALESCE((SELECT w.n FROM won w WHERE w.agent_id = mb.user_id), 0),
    'revenue', COALESCE((SELECT w.value FROM won w WHERE w.agent_id = mb.user_id), 0)
  ) ORDER BY mb.full_name NULLS LAST), '[]'::jsonb)
  INTO v_agents
  FROM members mb;

  -- AI contribution over the same window.
  WITH ai_threads AS (
    SELECT DISTINCT m.conversation_id
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    WHERE c.account_id = v_account AND m.ai_generated
      AND m.created_at >= p_from AND m.created_at < p_to
  )
  SELECT jsonb_build_object(
    'replies', (
      SELECT count(*) FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE c.account_id = v_account AND m.ai_generated
        AND m.created_at >= p_from AND m.created_at < p_to
    ),
    'conversations', (SELECT count(*) FROM ai_threads),
    'handoffs', (
      SELECT count(*) FROM conversation_events e
      WHERE e.account_id = v_account AND e.event_type = 'ai_handoff'
        AND e.created_at >= p_from AND e.created_at < p_to
    ),
    -- Threads the AI answered that no human ever replied to.
    'resolvedWithoutHuman', (
      SELECT count(*) FROM ai_threads t
      WHERE NOT EXISTS (
        SELECT 1 FROM messages m
        WHERE m.conversation_id = t.conversation_id AND m.sender_type = 'agent' AND NOT m.ai_generated
      )
      AND NOT EXISTS (
        SELECT 1 FROM conversation_events e
        WHERE e.conversation_id = t.conversation_id AND e.event_type = 'ai_handoff'
      )
    )
  ) INTO v_ai;

  RETURN jsonb_build_object('agents', v_agents, 'ai', v_ai);
END;
$$;

ALTER FUNCTION public.agent_performance_report(TIMESTAMPTZ, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.agent_performance_report(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agent_performance_report(TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated;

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
  v_channels JSONB;
  v_links JSONB;
  v_campaigns JSONB;
BEGIN
  SELECT p.account_id INTO v_account FROM profiles p WHERE p.user_id = auth.uid();
  IF v_account IS NULL THEN
    RAISE EXCEPTION 'caller is not a member of an account' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from OR p_to - p_from > interval '366 days' THEN
    RAISE EXCEPTION 'invalid report window' USING ERRCODE = '22023';
  END IF;

  WITH leads AS (
    SELECT ct.id, COALESCE(ct.acquisition_channel, 'direct') AS channel,
           ct.acquisition_campaign AS campaign, ct.tracking_link_id
    FROM contacts ct
    WHERE ct.account_id = v_account
      AND COALESCE(ct.acquired_at, ct.created_at) >= p_from
      AND COALESCE(ct.acquired_at, ct.created_at) < p_to
  ),
  lead_deals AS (
    SELECT l.channel, l.campaign, l.tracking_link_id,
           count(d.id) FILTER (WHERE d.status = 'won') AS won,
           COALESCE(sum(d.value) FILTER (WHERE d.status = 'won'), 0) AS revenue,
           count(DISTINCT l.id) FILTER (WHERE d.id IS NOT NULL) AS with_deal
    FROM leads l
    LEFT JOIN deals d ON d.contact_id = l.id AND d.account_id = v_account
    GROUP BY l.channel, l.campaign, l.tracking_link_id
  ),
  clicks AS (
    SELECT t.channel, t.id AS link_id, count(k.id) AS n
    FROM tracking_link_clicks k
    JOIN tracking_links t ON t.id = k.link_id
    WHERE k.account_id = v_account AND k.created_at >= p_from AND k.created_at < p_to
    GROUP BY t.channel, t.id
  )
  SELECT
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'channel', ch.channel,
        'leads', ch.leads,
        'leadsWithDeal', ch.with_deal,
        'dealsWon', ch.won,
        'revenue', ch.revenue,
        'clicks', COALESCE((SELECT sum(c.n) FROM clicks c WHERE c.channel = ch.channel), 0)
      ) ORDER BY ch.leads DESC)
      FROM (
        -- Every channel with a lead or a click in the window, so a link
        -- that drew clicks but no chats still shows up (with 0 leads).
        SELECT k.channel,
               (SELECT count(*) FROM leads l WHERE l.channel = k.channel) AS leads,
               COALESCE((SELECT sum(ld.with_deal) FROM lead_deals ld WHERE ld.channel = k.channel), 0) AS with_deal,
               COALESCE((SELECT sum(ld.won) FROM lead_deals ld WHERE ld.channel = k.channel), 0) AS won,
               COALESCE((SELECT sum(ld.revenue) FROM lead_deals ld WHERE ld.channel = k.channel), 0) AS revenue
        FROM (SELECT channel FROM leads UNION SELECT channel FROM clicks) k
      ) ch
    ), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', t.id,
        'name', t.name,
        'slug', t.slug,
        'channel', t.channel,
        'campaign', t.campaign,
        'clicks', COALESCE((SELECT c.n FROM clicks c WHERE c.link_id = t.id), 0),
        'leads', (SELECT count(*) FROM leads l WHERE l.tracking_link_id = t.id),
        'dealsWon', COALESCE((SELECT sum(ld.won) FROM lead_deals ld WHERE ld.tracking_link_id = t.id), 0),
        'revenue', COALESCE((SELECT sum(ld.revenue) FROM lead_deals ld WHERE ld.tracking_link_id = t.id), 0)
      ) ORDER BY t.created_at DESC)
      FROM tracking_links t
      WHERE t.account_id = v_account AND t.archived_at IS NULL
    ), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'channel', cp.channel,
        'campaign', cp.campaign,
        'leads', cp.leads,
        'dealsWon', cp.won,
        'revenue', cp.revenue
      ) ORDER BY cp.leads DESC)
      FROM (
        SELECT l.channel, l.campaign, count(*) AS leads,
               COALESCE((SELECT sum(ld.won) FROM lead_deals ld WHERE ld.channel = l.channel AND ld.campaign = l.campaign), 0) AS won,
               COALESCE((SELECT sum(ld.revenue) FROM lead_deals ld WHERE ld.channel = l.channel AND ld.campaign = l.campaign), 0) AS revenue
        FROM leads l
        WHERE l.campaign IS NOT NULL
        GROUP BY l.channel, l.campaign
        ORDER BY count(*) DESC
        LIMIT 25
      ) cp
    ), '[]'::jsonb)
  INTO v_channels, v_links, v_campaigns;

  RETURN jsonb_build_object('channels', v_channels, 'links', v_links, 'campaigns', v_campaigns);
END;
$$;

ALTER FUNCTION public.attribution_report(TIMESTAMPTZ, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.attribution_report(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.attribution_report(TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated;

-- ---- redeem_invitation: guard the new account-scoped tables ----
-- Redefined from 047 unchanged except that the "old account has data"
-- check also covers conversation_events and the tracking-link tables.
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
