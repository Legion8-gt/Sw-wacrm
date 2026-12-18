-- Behavioural checks for migration 076 (webhook outbox + API reports).
-- Runs inside one transaction and rolls back.
BEGIN;

INSERT INTO auth.users (id, email) VALUES
  ('c1000000-0000-4000-8000-000000000001', 'owner@outbox.test');

DO $$
DECLARE
  v_u UUID := 'c1000000-0000-4000-8000-000000000001';
  v_a UUID;
  v_contact UUID;
  v_conv UUID;
  v_pipeline UUID;
  v_s1 UUID;
  v_s2 UUID;
  v_deal UUID;
  v_b UUID;
  v_events TEXT[];
  v_n INTEGER;
BEGIN
  SELECT account_id INTO v_a FROM profiles WHERE user_id = v_u;

  -- No endpoint yet: nothing is queued.
  INSERT INTO contacts (user_id, account_id, phone, name) VALUES (v_u, v_a, '+628100000001', 'Silent');
  IF EXISTS (SELECT 1 FROM webhook_outbox WHERE account_id = v_a) THEN
    RAISE EXCEPTION 'outbox row written without a subscribed endpoint';
  END IF;

  INSERT INTO webhook_endpoints (account_id, url, secret, events) VALUES
    (v_a, 'https://example.com/a', 'x', ARRAY['contact.created', 'conversation.assigned', 'conversation.closed',
      'deal.created', 'deal.stage_changed', 'deal.won', 'broadcast.completed']);
  INSERT INTO webhook_endpoints (account_id, url, secret, events, is_active) VALUES
    (v_a, 'https://example.com/off', 'x', ARRAY['contact.created'], false);

  INSERT INTO contacts (user_id, account_id, phone, name) VALUES (v_u, v_a, '+628100000002', 'Budi')
    RETURNING id INTO v_contact;
  INSERT INTO conversations (user_id, account_id, contact_id) VALUES (v_u, v_a, v_contact)
    RETURNING id INTO v_conv;
  UPDATE conversations SET assigned_agent_id = v_u WHERE id = v_conv;
  UPDATE conversations SET status = 'closed' WHERE id = v_conv;

  INSERT INTO pipelines (user_id, account_id, name) VALUES (v_u, v_a, 'Sales') RETURNING id INTO v_pipeline;
  INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES (v_pipeline, 'Baru', 0) RETURNING id INTO v_s1;
  INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES (v_pipeline, 'Nego', 1) RETURNING id INTO v_s2;
  INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title, value)
    VALUES (v_u, v_a, v_pipeline, v_s1, v_contact, 'Paket A', 1000) RETURNING id INTO v_deal;
  UPDATE deals SET stage_id = v_s2 WHERE id = v_deal;
  UPDATE deals SET status = 'won' WHERE id = v_deal;

  INSERT INTO broadcasts (user_id, account_id, name, template_name, status)
    VALUES (v_u, v_a, 'Promo', 't', 'sending') RETURNING id INTO v_b;
  UPDATE broadcasts SET status = 'sent' WHERE id = v_b;

  SELECT array_agg(event ORDER BY event) INTO v_events FROM webhook_outbox WHERE account_id = v_a;
  IF v_events IS DISTINCT FROM ARRAY['broadcast.completed', 'contact.created', 'conversation.assigned',
      'conversation.closed', 'deal.created', 'deal.stage_changed', 'deal.won'] THEN
    RAISE EXCEPTION 'unexpected outbox events: %', v_events;
  END IF;

  IF (SELECT data->>'previous_stage_name' FROM webhook_outbox
      WHERE account_id = v_a AND event = 'deal.stage_changed') IS DISTINCT FROM 'Baru' THEN
    RAISE EXCEPTION 'deal.stage_changed is missing the previous stage';
  END IF;

  -- Claim is exclusive: a second claim sees nothing while leased.
  SELECT count(*) INTO v_n FROM public.claim_webhook_outbox(500, 60) c WHERE c.account_id = v_a;
  IF v_n <> 7 THEN RAISE EXCEPTION 'claimed % rows, expected 7', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.claim_webhook_outbox(500, 60) c WHERE c.account_id = v_a;
  IF v_n <> 0 THEN RAISE EXCEPTION 'leased rows were claimed twice'; END IF;

  -- Account-parameterised reports answer for the given account.
  IF jsonb_typeof(public.agent_performance_report_for_account(v_a, now() - interval '7 days', now() + interval '1 minute')->'agents') <> 'array' THEN
    RAISE EXCEPTION 'agent_performance_report_for_account returned no agents array';
  END IF;
  IF jsonb_typeof(public.attribution_report_for_account(v_a, now() - interval '7 days', now())->'channels') <> 'array' THEN
    RAISE EXCEPTION 'attribution_report_for_account returned no channels array';
  END IF;
END;
$$;

-- Members cannot call the service-only functions.
SELECT set_config('request.jwt.claims', '{"sub":"c1000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.enqueue_webhook_event(gen_random_uuid(), 'deal.won', '{}'::jsonb);
    RAISE EXCEPTION 'member could call enqueue_webhook_event';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.agent_performance_report_for_account(gen_random_uuid(), now() - interval '1 day', now());
    RAISE EXCEPTION 'member could call agent_performance_report_for_account';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;
RESET ROLE;

ROLLBACK;
