-- ============================================================
-- 076 — Open API readiness
--
--   1. Durable webhook outbox. Database triggers enqueue one row per
--      (event, subscribed endpoint) so every change is caught, however
--      it was made (dashboard, automation, API, routing). The
--      `/api/webhooks/cron` route drains the outbox, signs and POSTs
--      each row, and retries failures with backoff. Rows are only
--      written when an active endpoint subscribes to the event, so
--      accounts without webhooks pay nothing.
--
--      New events: conversation.assigned, conversation.unassigned,
--      conversation.handed_off, conversation.closed,
--      conversation.reopened, contact.created, deal.created,
--      deal.stage_changed, deal.won, deal.lost, broadcast.completed.
--
--   2. Account-parameterised report functions
--      (`*_for_account`, service_role only) so `/api/v1/reports/*`
--      can serve the same numbers as the Reports page. The dashboard
--      entry points keep their signatures and delegate.
--
-- Idempotent: safe to run more than once.
-- ============================================================

-- ---------- 1. outbox ----------------------------------------

CREATE TABLE IF NOT EXISTS webhook_outbox (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Shared by every endpoint row of one event: receivers dedupe on it.
  event_id        UUID NOT NULL,
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  endpoint_id     UUID NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
  event           TEXT NOT NULL,
  data            JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'sending', 'delivered', 'failed')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until    TIMESTAMPTZ,
  last_error      TEXT,
  delivered_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_webhook_outbox_due
  ON webhook_outbox (next_attempt_at)
  WHERE status IN ('pending', 'sending');
CREATE INDEX IF NOT EXISTS idx_webhook_outbox_account_created
  ON webhook_outbox (account_id, created_at DESC);

ALTER TABLE webhook_outbox ENABLE ROW LEVEL SECURITY;
-- Members can read their account's delivery log (a future settings
-- view); only the service role writes.
DROP POLICY IF EXISTS webhook_outbox_select ON webhook_outbox;
CREATE POLICY webhook_outbox_select ON webhook_outbox FOR SELECT
  USING (is_account_member(account_id, 'admin'));
REVOKE INSERT, UPDATE, DELETE ON webhook_outbox FROM anon, authenticated;
GRANT SELECT ON webhook_outbox TO authenticated;
GRANT ALL ON webhook_outbox TO service_role;

-- Enqueue one row per active endpoint subscribed to `p_event`.
CREATE OR REPLACE FUNCTION public.enqueue_webhook_event(
  p_account UUID,
  p_event TEXT,
  p_data JSONB
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_event_id UUID := gen_random_uuid();
BEGIN
  IF p_account IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO webhook_outbox (event_id, account_id, endpoint_id, event, data)
  SELECT v_event_id, p_account, w.id, p_event, COALESCE(p_data, '{}'::jsonb)
  FROM webhook_endpoints w
  WHERE w.account_id = p_account
    AND w.is_active
    AND p_event = ANY (w.events);
END;
$$;

ALTER FUNCTION public.enqueue_webhook_event(UUID, TEXT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enqueue_webhook_event(UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_webhook_event(UUID, TEXT, JSONB) TO service_role;

-- Claim up to p_limit due rows for one drain pass. SKIP LOCKED plus a
-- lease means overlapping cron runs never send the same row twice; a
-- lease that lapses (process died) makes the row due again.
CREATE OR REPLACE FUNCTION public.claim_webhook_outbox(
  p_limit INTEGER DEFAULT 50,
  p_lease_seconds INTEGER DEFAULT 120
) RETURNS SETOF webhook_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  UPDATE webhook_outbox o
  SET status = 'sending',
      locked_until = now() + make_interval(secs => GREATEST(p_lease_seconds, 10)),
      attempts = o.attempts + 1
  WHERE o.id IN (
    SELECT x.id FROM webhook_outbox x
    WHERE (x.status = 'pending' AND x.next_attempt_at <= now())
       OR (x.status = 'sending' AND x.locked_until < now())
    ORDER BY x.next_attempt_at
    LIMIT LEAST(GREATEST(p_limit, 1), 500)
    FOR UPDATE SKIP LOCKED
  )
  RETURNING o.*;
END;
$$;

ALTER FUNCTION public.claim_webhook_outbox(INTEGER, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_webhook_outbox(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_webhook_outbox(INTEGER, INTEGER) TO service_role;

-- ---------- triggers -----------------------------------------

CREATE OR REPLACE FUNCTION public.webhook_from_conversation_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_event TEXT;
BEGIN
  v_event := CASE NEW.event_type
    WHEN 'assigned' THEN 'conversation.assigned'
    WHEN 'auto_routed' THEN 'conversation.assigned'
    WHEN 'unassigned' THEN 'conversation.unassigned'
    WHEN 'ai_handoff' THEN 'conversation.handed_off'
    WHEN 'closed' THEN 'conversation.closed'
    WHEN 'reopened' THEN 'conversation.reopened'
  END;
  IF v_event IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM public.enqueue_webhook_event(NEW.account_id, v_event, jsonb_build_object(
    'conversation_id', NEW.conversation_id,
    'agent_id', NEW.agent_id,
    'actor_id', NEW.actor_id,
    'auto_routed', NEW.event_type = 'auto_routed',
    'details', NEW.metadata
  ));
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.webhook_from_conversation_event() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.webhook_from_conversation_event() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS conversation_events_webhook ON conversation_events;
CREATE TRIGGER conversation_events_webhook
  AFTER INSERT ON conversation_events
  FOR EACH ROW EXECUTE FUNCTION public.webhook_from_conversation_event();

CREATE OR REPLACE FUNCTION public.webhook_from_contact()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.enqueue_webhook_event(NEW.account_id, 'contact.created', jsonb_build_object(
    'contact_id', NEW.id,
    'phone', NEW.phone,
    'name', NEW.name,
    'email', NEW.email,
    'company', NEW.company,
    'created_at', NEW.created_at
  ));
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.webhook_from_contact() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.webhook_from_contact() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS contacts_webhook ON contacts;
CREATE TRIGGER contacts_webhook
  AFTER INSERT ON contacts
  FOR EACH ROW EXECUTE FUNCTION public.webhook_from_contact();

CREATE OR REPLACE FUNCTION public.webhook_from_deal()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deal JSONB;
BEGIN
  v_deal := jsonb_build_object(
    'deal_id', NEW.id,
    'title', NEW.title,
    'value', NEW.value,
    'currency', NEW.currency,
    'status', NEW.status,
    'pipeline_id', NEW.pipeline_id,
    'stage_id', NEW.stage_id,
    'stage_name', (SELECT s.name FROM pipeline_stages s WHERE s.id = NEW.stage_id),
    'contact_id', NEW.contact_id,
    'conversation_id', NEW.conversation_id
  );

  IF TG_OP = 'INSERT' THEN
    PERFORM public.enqueue_webhook_event(NEW.account_id, 'deal.created', v_deal);
    RETURN NULL;
  END IF;

  IF NEW.stage_id IS DISTINCT FROM OLD.stage_id THEN
    PERFORM public.enqueue_webhook_event(NEW.account_id, 'deal.stage_changed', v_deal || jsonb_build_object(
      'previous_stage_id', OLD.stage_id,
      'previous_stage_name', (SELECT s.name FROM pipeline_stages s WHERE s.id = OLD.stage_id)
    ));
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('won', 'lost') THEN
    PERFORM public.enqueue_webhook_event(NEW.account_id, 'deal.' || NEW.status, v_deal);
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION public.webhook_from_deal() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.webhook_from_deal() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS deals_webhook ON deals;
CREATE TRIGGER deals_webhook
  AFTER INSERT OR UPDATE OF stage_id, status ON deals
  FOR EACH ROW EXECUTE FUNCTION public.webhook_from_deal();

CREATE OR REPLACE FUNCTION public.webhook_from_broadcast()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('sent', 'failed') THEN
    PERFORM public.enqueue_webhook_event(NEW.account_id, 'broadcast.completed', jsonb_build_object(
      'broadcast_id', NEW.id,
      'name', NEW.name,
      'status', NEW.status,
      'total_recipients', NEW.total_recipients,
      'sent_count', NEW.sent_count,
      'delivered_count', NEW.delivered_count,
      'read_count', NEW.read_count,
      'failed_count', NEW.failed_count
    ));
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.webhook_from_broadcast() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.webhook_from_broadcast() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS broadcasts_webhook ON broadcasts;
CREATE TRIGGER broadcasts_webhook
  AFTER UPDATE OF status ON broadcasts
  FOR EACH ROW EXECUTE FUNCTION public.webhook_from_broadcast();

-- ---------- 2. reports for the API ---------------------------

CREATE OR REPLACE FUNCTION public.agent_performance_report_for_account(
  p_account UUID,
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
  v_account := p_account;
  IF v_account IS NULL THEN
    RAISE EXCEPTION 'account is required' USING ERRCODE = '22023';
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

ALTER FUNCTION public.agent_performance_report_for_account(UUID, TIMESTAMPTZ, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.agent_performance_report_for_account(UUID, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_performance_report_for_account(UUID, TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;

-- The dashboard entry point keeps its signature and grants; it now
-- resolves the caller's account and delegates.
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
BEGIN
  SELECT p.account_id INTO v_account FROM profiles p WHERE p.user_id = auth.uid();
  IF v_account IS NULL THEN
    RAISE EXCEPTION 'caller is not a member of an account' USING ERRCODE = '42501';
  END IF;
  RETURN public.agent_performance_report_for_account(v_account, p_from, p_to);
END;
$$;

CREATE OR REPLACE FUNCTION public.attribution_report_for_account(
  p_account UUID,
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
  v_account := p_account;
  IF v_account IS NULL THEN
    RAISE EXCEPTION 'account is required' USING ERRCODE = '22023';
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

ALTER FUNCTION public.attribution_report_for_account(UUID, TIMESTAMPTZ, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.attribution_report_for_account(UUID, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attribution_report_for_account(UUID, TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;

-- The dashboard entry point keeps its signature and grants; it now
-- resolves the caller's account and delegates.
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
  RETURN public.attribution_report_for_account(v_account, p_from, p_to);
END;
$$;

