-- Behavioural checks for migration 071 (routing, activity log,
-- attribution). Runs inside one transaction and rolls back.
BEGIN;

INSERT INTO auth.users (id, email) VALUES
  ('a1000000-0000-4000-8000-000000000001', 'owner@route.test'),
  ('a1000000-0000-4000-8000-000000000002', 'agent1@route.test'),
  ('a1000000-0000-4000-8000-000000000003', 'agent2@route.test'),
  ('a1000000-0000-4000-8000-000000000004', 'outsider@route.test');

DO $$
DECLARE
  v_a UUID;
  v_pick UUID;
  v_pick2 UUID;
  v_count INTEGER;
BEGIN
  SELECT account_id INTO v_a FROM profiles WHERE user_id = 'a1000000-0000-4000-8000-000000000001';
  PERFORM set_config('ci.account', v_a::text, true);

  -- Two agents join the owner's account.
  ALTER TABLE profiles DISABLE TRIGGER USER;
  UPDATE profiles SET account_id = v_a, account_role = 'agent'
  WHERE user_id IN ('a1000000-0000-4000-8000-000000000002', 'a1000000-0000-4000-8000-000000000003');
  ALTER TABLE profiles ENABLE TRIGGER USER;

  INSERT INTO contacts (id, user_id, account_id, phone) VALUES
    ('c1000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', v_a, '6281100000001'),
    ('c1000000-0000-4000-8000-000000000002', 'a1000000-0000-4000-8000-000000000001', v_a, '6281100000002'),
    ('c1000000-0000-4000-8000-000000000003', 'a1000000-0000-4000-8000-000000000001', v_a, '6281100000003');
  INSERT INTO conversations (id, user_id, account_id, contact_id) VALUES
    ('d1000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', v_a, 'c1000000-0000-4000-8000-000000000001'),
    ('d1000000-0000-4000-8000-000000000002', 'a1000000-0000-4000-8000-000000000001', v_a, 'c1000000-0000-4000-8000-000000000002'),
    ('d1000000-0000-4000-8000-000000000003', 'a1000000-0000-4000-8000-000000000001', v_a, 'c1000000-0000-4000-8000-000000000003');

  -- Routing off by default.
  IF public.route_conversation('d1000000-0000-4000-8000-000000000001') IS NOT NULL THEN
    RAISE EXCEPTION 'manual routing assigned a conversation';
  END IF;

  -- Online-only with nobody online: stays in the queue.
  UPDATE accounts SET routing_strategy = 'round_robin',
    routing_excluded_ids = ARRAY['a1000000-0000-4000-8000-000000000001']::uuid[]
  WHERE id = v_a;
  IF public.route_conversation('d1000000-0000-4000-8000-000000000001') IS NOT NULL THEN
    RAISE EXCEPTION 'routing picked an offline agent';
  END IF;

  INSERT INTO member_presence (user_id, account_id, status, last_seen_at) VALUES
    ('a1000000-0000-4000-8000-000000000001', v_a, 'online', now()),
    ('a1000000-0000-4000-8000-000000000002', v_a, 'online', now()),
    ('a1000000-0000-4000-8000-000000000003', v_a, 'online', now());

  v_pick := public.route_conversation('d1000000-0000-4000-8000-000000000001');
  v_pick2 := public.route_conversation('d1000000-0000-4000-8000-000000000002');
  IF v_pick IS NULL OR v_pick2 IS NULL OR v_pick = v_pick2 THEN
    RAISE EXCEPTION 'round robin did not alternate: % %', v_pick, v_pick2;
  END IF;
  IF v_pick = 'a1000000-0000-4000-8000-000000000001' OR v_pick2 = 'a1000000-0000-4000-8000-000000000001' THEN
    RAISE EXCEPTION 'routing picked an excluded member';
  END IF;

  -- Already-assigned threads are never re-routed.
  IF public.route_conversation('d1000000-0000-4000-8000-000000000001') IS NOT NULL THEN
    RAISE EXCEPTION 'routing re-assigned an owned conversation';
  END IF;

  SELECT count(*) INTO v_count FROM conversation_events
  WHERE account_id = v_a AND event_type = 'auto_routed' AND metadata->>'strategy' = 'round_robin';
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'expected 2 auto_routed events, got %', v_count;
  END IF;

  -- least_busy: agent2 gets a second open thread, so the next goes to agent1... both have 1;
  -- close agent v_pick's thread so v_pick has 0 open and must win.
  UPDATE conversations SET status = 'closed' WHERE id = 'd1000000-0000-4000-8000-000000000001';
  UPDATE accounts SET routing_strategy = 'least_busy' WHERE id = v_a;
  IF public.route_conversation('d1000000-0000-4000-8000-000000000003') IS DISTINCT FROM v_pick THEN
    RAISE EXCEPTION 'least_busy did not pick the agent with no open threads';
  END IF;

  -- max open cap: everyone at 1 open, cap 1 → nobody eligible.
  UPDATE conversations SET assigned_agent_id = NULL WHERE id = 'd1000000-0000-4000-8000-000000000003';
  UPDATE conversations SET status = 'open', assigned_agent_id = v_pick WHERE id = 'd1000000-0000-4000-8000-000000000001';
  UPDATE accounts SET routing_max_open = 1 WHERE id = v_a;
  IF public.route_conversation('d1000000-0000-4000-8000-000000000003') IS NOT NULL THEN
    RAISE EXCEPTION 'routing ignored routing_max_open';
  END IF;

  -- Log: close / reopen / handoff / unassign all recorded.
  SELECT count(*) INTO v_count FROM conversation_events WHERE account_id = v_a AND event_type = 'closed';
  IF v_count <> 1 THEN RAISE EXCEPTION 'closed not logged'; END IF;
  SELECT count(*) INTO v_count FROM conversation_events WHERE account_id = v_a AND event_type = 'reopened';
  IF v_count <> 1 THEN RAISE EXCEPTION 'reopened not logged'; END IF;
  SELECT count(*) INTO v_count FROM conversation_events WHERE account_id = v_a AND event_type = 'unassigned';
  IF v_count <> 1 THEN RAISE EXCEPTION 'unassigned not logged'; END IF;
  UPDATE conversations SET ai_autoreply_disabled = true, ai_handoff_summary = 'bot gave up'
  WHERE id = 'd1000000-0000-4000-8000-000000000003';
  SELECT count(*) INTO v_count FROM conversation_events WHERE account_id = v_a AND event_type = 'ai_handoff';
  IF v_count <> 1 THEN RAISE EXCEPTION 'ai_handoff not logged'; END IF;

  -- Agent reply for pickup-time stats.
  INSERT INTO messages (conversation_id, sender_type, sender_id, content_text, created_at)
  VALUES ('d1000000-0000-4000-8000-000000000002', 'agent', v_pick2, 'halo', now() + interval '3 minutes');

  -- Tracking link + click + attributed contact.
  INSERT INTO tracking_links (id, account_id, slug, ref_code, name, channel, campaign, wa_phone)
  VALUES ('e1000000-0000-4000-8000-000000000001', v_a, 'ig-promo', 'AB12CD', 'IG bio', 'instagram', 'promo-des', '6281200000000');
  PERFORM * FROM public.record_tracking_click('IG-PROMO', 'l.instagram.com');
  PERFORM * FROM public.record_tracking_click('unknown-slug', NULL);
  SELECT click_count INTO v_count FROM tracking_links WHERE id = 'e1000000-0000-4000-8000-000000000001';
  IF v_count <> 1 THEN RAISE EXCEPTION 'click not counted'; END IF;
  UPDATE contacts SET acquisition_channel = 'instagram', acquisition_campaign = 'promo-des',
    tracking_link_id = 'e1000000-0000-4000-8000-000000000001', acquired_at = now()
  WHERE id = 'c1000000-0000-4000-8000-000000000001';
END;
$$;

-- Reports as a member of the account.
SELECT set_config('request.jwt.claims', '{"sub":"a1000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_r JSONB;
  v_agent JSONB;
BEGIN
  v_r := public.agent_performance_report(now() - interval '1 day', now() + interval '1 day');
  IF jsonb_array_length(v_r->'agents') <> 3 THEN
    RAISE EXCEPTION 'agent report should list 3 members: %', v_r;
  END IF;
  SELECT a INTO v_agent FROM jsonb_array_elements(v_r->'agents') a WHERE (a->>'replies')::int = 1;
  IF v_agent IS NULL OR (v_agent->>'medianPickupMinutes')::numeric NOT BETWEEN 2.9 AND 3.1 THEN
    RAISE EXCEPTION 'pickup time wrong: %', v_r;
  END IF;
  IF (v_r->'ai'->>'handoffs')::int <> 1 THEN
    RAISE EXCEPTION 'ai handoffs wrong: %', v_r->'ai';
  END IF;

  v_r := public.attribution_report(now() - interval '1 day', now() + interval '1 day');
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_r->'channels') c
    WHERE c->>'channel' = 'instagram' AND (c->>'leads')::int = 1 AND (c->>'clicks')::int = 1
  ) THEN
    RAISE EXCEPTION 'instagram attribution wrong: %', v_r;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_r->'channels') c
    WHERE c->>'channel' = 'direct' AND (c->>'leads')::int = 2
  ) THEN
    RAISE EXCEPTION 'direct attribution wrong: %', v_r;
  END IF;

  -- Clients cannot forge activity or clicks, nor call routing.
  BEGIN
    INSERT INTO conversation_events (account_id, conversation_id, event_type)
    VALUES (current_setting('ci.account')::uuid, 'd1000000-0000-4000-8000-000000000001', 'closed');
    RAISE EXCEPTION 'a client forged an activity event';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE tracking_links SET click_count = 999;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM tracking_links WHERE click_count = 999) THEN
    RAISE EXCEPTION 'a client changed click_count';
  END IF;
  -- An admin can still rename / archive.
  UPDATE tracking_links SET name = 'IG bio v2' WHERE slug = 'ig-promo';
  IF NOT EXISTS (SELECT 1 FROM tracking_links WHERE name = 'IG bio v2') THEN
    RAISE EXCEPTION 'an admin could not rename a tracking link';
  END IF;
  BEGIN
    PERFORM public.route_conversation('d1000000-0000-4000-8000-000000000003');
    RAISE EXCEPTION 'a client called route_conversation';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

-- An outsider sees none of it.
SELECT set_config('request.jwt.claims', '{"sub":"a1000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM conversation_events) OR EXISTS (SELECT 1 FROM tracking_links) THEN
    RAISE EXCEPTION 'an outsider can read another account''s activity or links';
  END IF;
  IF jsonb_array_length(public.attribution_report(now() - interval '1 day', now() + interval '1 day')->'links') <> 0 THEN
    RAISE EXCEPTION 'an outsider sees another account''s links in the report';
  END IF;
END;
$$;

ROLLBACK;
