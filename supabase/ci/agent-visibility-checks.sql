-- Behavioural checks for migration 077 (agents see only their own
-- chats). Runs inside one transaction and rolls back.
BEGIN;

INSERT INTO auth.users (id, email) VALUES
  ('b7000000-0000-4000-8000-000000000001', 'owner@vis.test'),
  ('b7000000-0000-4000-8000-000000000002', 'agent1@vis.test'),
  ('b7000000-0000-4000-8000-000000000003', 'agent2@vis.test'),
  ('b7000000-0000-4000-8000-000000000004', 'viewer@vis.test'),
  ('b7000000-0000-4000-8000-000000000005', 'outsider@vis.test');

DO $$
DECLARE
  v_a UUID;
  v_agent1_profile UUID;
  v_pipeline UUID;
  v_stage UUID;
BEGIN
  SELECT account_id INTO v_a FROM profiles WHERE user_id = 'b7000000-0000-4000-8000-000000000001';
  PERFORM set_config('ci.account', v_a::text, true);

  ALTER TABLE profiles DISABLE TRIGGER USER;
  UPDATE profiles SET account_id = v_a, account_role = 'agent'
  WHERE user_id IN ('b7000000-0000-4000-8000-000000000002', 'b7000000-0000-4000-8000-000000000003');
  UPDATE profiles SET account_id = v_a, account_role = 'viewer'
  WHERE user_id = 'b7000000-0000-4000-8000-000000000004';
  ALTER TABLE profiles ENABLE TRIGGER USER;

  SELECT id INTO v_agent1_profile FROM profiles WHERE user_id = 'b7000000-0000-4000-8000-000000000002';

  -- c1: agent1's chat. c2: agent2's chat, but a deal on it is assigned
  -- to agent1. c3: unassigned chat. c4: created by agent1, no chat yet.
  INSERT INTO contacts (id, user_id, account_id, phone) VALUES
    ('c7000000-0000-4000-8000-000000000001', 'b7000000-0000-4000-8000-000000000001', v_a, '6287100000001'),
    ('c7000000-0000-4000-8000-000000000002', 'b7000000-0000-4000-8000-000000000001', v_a, '6287100000002'),
    ('c7000000-0000-4000-8000-000000000003', 'b7000000-0000-4000-8000-000000000001', v_a, '6287100000003'),
    ('c7000000-0000-4000-8000-000000000004', 'b7000000-0000-4000-8000-000000000002', v_a, '6287100000004');
  INSERT INTO conversations (id, user_id, account_id, contact_id, assigned_agent_id) VALUES
    ('d7000000-0000-4000-8000-000000000001', 'b7000000-0000-4000-8000-000000000001', v_a, 'c7000000-0000-4000-8000-000000000001', 'b7000000-0000-4000-8000-000000000002'),
    ('d7000000-0000-4000-8000-000000000002', 'b7000000-0000-4000-8000-000000000001', v_a, 'c7000000-0000-4000-8000-000000000002', 'b7000000-0000-4000-8000-000000000003'),
    ('d7000000-0000-4000-8000-000000000003', 'b7000000-0000-4000-8000-000000000001', v_a, 'c7000000-0000-4000-8000-000000000003', NULL);
  INSERT INTO messages (conversation_id, sender_type, content_text, content_type) VALUES
    ('d7000000-0000-4000-8000-000000000001', 'customer', 'halo 1', 'text'),
    ('d7000000-0000-4000-8000-000000000002', 'customer', 'halo 2', 'text'),
    ('d7000000-0000-4000-8000-000000000003', 'customer', 'halo 3', 'text');

  INSERT INTO pipelines (id, user_id, account_id, name)
  VALUES (gen_random_uuid(), 'b7000000-0000-4000-8000-000000000001', v_a, 'Sales')
  RETURNING id INTO v_pipeline;
  INSERT INTO pipeline_stages (id, pipeline_id, name, position)
  VALUES (gen_random_uuid(), v_pipeline, 'Baru', 0)
  RETURNING id INTO v_stage;
  INSERT INTO deals (id, user_id, account_id, pipeline_id, stage_id, contact_id, title, assigned_to) VALUES
    ('e7000000-0000-4000-8000-000000000001', 'b7000000-0000-4000-8000-000000000001', v_a, v_pipeline, v_stage,
     'c7000000-0000-4000-8000-000000000002', 'Deal c2', v_agent1_profile),
    ('e7000000-0000-4000-8000-000000000002', 'b7000000-0000-4000-8000-000000000001', v_a, v_pipeline, v_stage,
     'c7000000-0000-4000-8000-000000000003', 'Deal c3', NULL);

  -- Default is 'own'.
  IF (SELECT agent_visibility FROM accounts WHERE id = v_a) <> 'own' THEN
    RAISE EXCEPTION 'agent_visibility should default to own';
  END IF;
END $$;

-- ---- agent1, 'own' ------------------------------------------
SELECT set_config('request.jwt.claims', '{"sub":"b7000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_ids TEXT;
  v_n INTEGER;
  v_report JSONB;
BEGIN
  SELECT string_agg(right(id::text, 1), ',' ORDER BY id) INTO v_ids FROM conversations;
  IF v_ids IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'agent1 (own) should see conversation 1 only, saw %', v_ids;
  END IF;

  SELECT count(*) INTO v_n FROM messages;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'agent1 (own) should see 1 message, saw %', v_n;
  END IF;

  SELECT string_agg(right(id::text, 1), ',' ORDER BY id) INTO v_ids FROM contacts;
  IF v_ids IS DISTINCT FROM '1,2,4' THEN
    RAISE EXCEPTION 'agent1 (own) should see contacts 1,2,4 (chat, deal, created), saw %', v_ids;
  END IF;

  SELECT string_agg(right(id::text, 1), ',' ORDER BY id) INTO v_ids FROM deals;
  IF v_ids IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'agent1 (own) should see deal 1 only, saw %', v_ids;
  END IF;

  -- Can't touch someone else's chat.
  UPDATE conversations SET status = 'closed' WHERE id = 'd7000000-0000-4000-8000-000000000002';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'agent1 updated agent2''s conversation';
  END IF;

  BEGIN
    INSERT INTO messages (conversation_id, sender_type, sender_id, content_text, content_type)
    VALUES ('d7000000-0000-4000-8000-000000000002', 'agent', 'b7000000-0000-4000-8000-000000000002', 'x', 'text');
    RAISE EXCEPTION 'agent1 wrote into agent2''s conversation';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- A chat agent1 opens is theirs, and stays visible.
  INSERT INTO conversations (id, user_id, account_id, contact_id)
  VALUES ('d7000000-0000-4000-8000-000000000004', 'b7000000-0000-4000-8000-000000000002',
          current_setting('ci.account')::uuid, 'c7000000-0000-4000-8000-000000000004');
  IF NOT EXISTS (SELECT 1 FROM conversations WHERE id = 'd7000000-0000-4000-8000-000000000004'
                 AND assigned_agent_id = 'b7000000-0000-4000-8000-000000000002') THEN
    RAISE EXCEPTION 'conversation opened by agent1 was not assigned to them';
  END IF;

  -- Handing a chat to a teammate is allowed; it then leaves their view.
  IF public.assign_conversation('d7000000-0000-4000-8000-000000000004',
       'b7000000-0000-4000-8000-000000000003') IS DISTINCT FROM 'b7000000-0000-4000-8000-000000000003' THEN
    RAISE EXCEPTION 'agent1 could not hand their chat to agent2';
  END IF;
  IF EXISTS (SELECT 1 FROM conversations WHERE id = 'd7000000-0000-4000-8000-000000000004') THEN
    RAISE EXCEPTION 'handed-off chat is still visible to agent1';
  END IF;

  -- ...and can't take it back, or grab agent2's other chat.
  BEGIN
    PERFORM public.assign_conversation('d7000000-0000-4000-8000-000000000002',
      'b7000000-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'agent1 reassigned a chat they cannot see';
  EXCEPTION WHEN no_data_found THEN
    NULL;
  END;

  -- Reports run, and the team table holds only agent1's row.
  v_report := public.agent_performance_report(now() - interval '7 days', now());
  IF jsonb_array_length(v_report->'agents') <> 1
     OR v_report->'agents'->0->>'userId' <> 'b7000000-0000-4000-8000-000000000002' THEN
    RAISE EXCEPTION 'agent1 report should hold only their row: %', v_report->'agents';
  END IF;
  PERFORM public.attribution_report(now() - interval '7 days', now());
  PERFORM public.report_daily_trend(now() - interval '7 days', now(), 'Asia/Jakarta');
  v_report := public.dashboard_overview(7, 'Asia/Jakarta');
  IF (v_report->'attention'->>'waiting')::int <> 1 THEN
    RAISE EXCEPTION 'agent1 dashboard should count 1 waiting chat, got %', v_report->'attention'->'waiting';
  END IF;
END $$;

RESET ROLE;

-- ---- agent1, 'own_and_unassigned' ----------------------------
UPDATE accounts SET agent_visibility = 'own_and_unassigned' WHERE id = current_setting('ci.account')::uuid;
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_ids TEXT;
BEGIN
  SELECT string_agg(right(id::text, 1), ',' ORDER BY id) INTO v_ids FROM conversations;
  IF v_ids IS DISTINCT FROM '1,3' THEN
    RAISE EXCEPTION 'agent1 (own_and_unassigned) should see 1,3, saw %', v_ids;
  END IF;
  SELECT string_agg(right(id::text, 1), ',' ORDER BY id) INTO v_ids FROM deals;
  IF v_ids IS DISTINCT FROM '1,2' THEN
    RAISE EXCEPTION 'agent1 (own_and_unassigned) should see deals 1,2, saw %', v_ids;
  END IF;
END $$;

RESET ROLE;

-- ---- agent1, 'all' -------------------------------------------
UPDATE accounts SET agent_visibility = 'all' WHERE id = current_setting('ci.account')::uuid;
SET LOCAL ROLE authenticated;

DO $$
BEGIN
  IF (SELECT count(*) FROM conversations) <> 4 THEN
    RAISE EXCEPTION 'agent1 (all) should see every conversation';
  END IF;
END $$;

RESET ROLE;
UPDATE accounts SET agent_visibility = 'own' WHERE id = current_setting('ci.account')::uuid;

-- ---- owner and viewer always see everything -----------------
SELECT set_config('request.jwt.claims', '{"sub":"b7000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_report JSONB;
BEGIN
  IF (SELECT count(*) FROM conversations) <> 4 OR (SELECT count(*) FROM contacts) <> 4 THEN
    RAISE EXCEPTION 'owner should see every conversation and contact';
  END IF;
  v_report := public.agent_performance_report(now() - interval '7 days', now());
  IF jsonb_array_length(v_report->'agents') < 3 THEN
    RAISE EXCEPTION 'owner report should list the whole team';
  END IF;
  PERFORM public.dashboard_overview(7, 'UTC');
END $$;
RESET ROLE;

SELECT set_config('request.jwt.claims', '{"sub":"b7000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  IF (SELECT count(*) FROM conversations) <> 4 THEN
    RAISE EXCEPTION 'viewer should see every conversation';
  END IF;
END $$;
RESET ROLE;

-- ---- outsider sees nothing, and can't reach the internals -----
SELECT set_config('request.jwt.claims', '{"sub":"b7000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM conversations WHERE account_id = current_setting('ci.account')::uuid)
     OR EXISTS (SELECT 1 FROM contacts WHERE account_id = current_setting('ci.account')::uuid) THEN
    RAISE EXCEPTION 'outsider can see the account''s data';
  END IF;
  BEGIN
    PERFORM public.dashboard_overview_full(7, 'UTC');
    RAISE EXCEPTION 'authenticated can call dashboard_overview_full directly';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END $$;
RESET ROLE;

ROLLBACK;
