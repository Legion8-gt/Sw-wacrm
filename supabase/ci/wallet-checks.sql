-- Behavioural checks for migration 073 (broadcast wallet).
-- Runs inside one transaction and rolls back.
BEGIN;

INSERT INTO auth.users (id, email) VALUES
  ('b1000000-0000-4000-8000-000000000001', 'owner@wallet.test'),
  ('b1000000-0000-4000-8000-000000000002', 'outsider@wallet.test');

DO $$
DECLARE
  v_a UUID;
  v_hold UUID;
  v_bal NUMERIC;
  v_ok BOOLEAN;
BEGIN
  SELECT account_id INTO v_a FROM profiles WHERE user_id = 'b1000000-0000-4000-8000-000000000001';
  PERFORM set_config('ci.account', v_a::text, true);

  -- Empty wallet refuses a hold.
  BEGIN
    PERFORM public.wallet_hold(v_a, 1000, 2, 'broadcast_batch', 'x');
    RAISE EXCEPTION 'hold on an empty wallet succeeded';
  EXCEPTION WHEN SQLSTATE 'P0402' THEN NULL;
  END;

  -- Top-up credits once, even if the webhook repeats.
  INSERT INTO wallet_topups (account_id, provider, external_id, amount)
  VALUES (v_a, 'manual', 'topup-ci-1', 100000);
  v_ok := public.wallet_credit_topup('topup-ci-1', 100000, 'inv_1');
  IF NOT v_ok THEN RAISE EXCEPTION 'top-up not credited'; END IF;
  v_ok := public.wallet_credit_topup('topup-ci-1', 100000, 'inv_1');
  IF v_ok THEN RAISE EXCEPTION 'top-up credited twice'; END IF;
  SELECT balance INTO v_bal FROM billing_wallets WHERE account_id = v_a;
  IF v_bal <> 100000 THEN RAISE EXCEPTION 'balance after top-up = %', v_bal; END IF;

  -- Hold 10 messages, settle 7: 3 come back.
  v_hold := public.wallet_hold(v_a, 6273.30, 10, 'broadcast_batch', 'b1');
  SELECT balance INTO v_bal FROM billing_wallets WHERE account_id = v_a;
  IF v_bal <> 93726.70 THEN RAISE EXCEPTION 'balance after hold = %', v_bal; END IF;
  v_bal := public.wallet_settle(v_hold, 4391.31, 7);
  IF v_bal <> 95608.69 THEN RAISE EXCEPTION 'balance after settle = %', v_bal; END IF;
  -- Settling again changes nothing.
  IF public.wallet_settle(v_hold, 0, 0) IS NOT NULL THEN RAISE EXCEPTION 'settled twice'; END IF;
  IF (SELECT kind || '/' || status || '/' || amount FROM wallet_transactions WHERE id = v_hold)
     <> 'broadcast/settled/-4391.31' THEN
    RAISE EXCEPTION 'hold row not settled correctly';
  END IF;
  -- Settle can't charge more than was held.
  v_hold := public.wallet_hold(v_a, 100, 1, 'broadcast_batch', 'b2');
  v_bal := public.wallet_settle(v_hold, 999, 1);
  IF v_bal <> 95508.69 THEN RAISE EXCEPTION 'over-settle balance = %', v_bal; END IF;

  -- A direct charge may go negative.
  v_bal := public.wallet_charge(v_a, 100000, 1, 'broadcast', 'b3');
  IF v_bal >= 0 THEN RAISE EXCEPTION 'charge did not go negative'; END IF;

  -- Ledger balance_after matches the wallet.
  IF (SELECT balance_after FROM wallet_transactions WHERE account_id = v_a ORDER BY created_at DESC, balance_after LIMIT 1)
     <> (SELECT balance FROM billing_wallets WHERE account_id = v_a) THEN
    RAISE EXCEPTION 'ledger out of step with wallet';
  END IF;
END;
$$;

-- Members read their wallet; outsiders see nothing; nobody writes.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"b1000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
DO $$
BEGIN
  IF (SELECT count(*) FROM billing_wallets) <> 1 THEN RAISE EXCEPTION 'owner cannot read wallet'; END IF;
  IF (SELECT count(*) FROM wallet_transactions) < 4 THEN RAISE EXCEPTION 'owner cannot read ledger'; END IF;
  IF (SELECT count(*) FROM message_rates) = 0 THEN RAISE EXCEPTION 'rates not readable'; END IF;
  BEGIN
    UPDATE billing_wallets SET balance = 999999999;
    RAISE EXCEPTION 'member could update wallet';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.wallet_adjust(current_setting('ci.account')::uuid, 1, 'x');
    RAISE EXCEPTION 'member could call wallet_adjust';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;
SELECT set_config('request.jwt.claims', '{"sub":"b1000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
DO $$
BEGIN
  IF (SELECT count(*) FROM billing_wallets) <> 0 THEN RAISE EXCEPTION 'outsider can read wallet'; END IF;
  IF (SELECT count(*) FROM wallet_transactions) <> 0 THEN RAISE EXCEPTION 'outsider can read ledger'; END IF;
END;
$$;
RESET ROLE;

ROLLBACK;
