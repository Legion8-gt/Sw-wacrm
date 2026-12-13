-- ============================================================
-- 073 — Broadcast wallet (prepaid balance for Meta message costs)
--
-- Meta bills every template message (marketing / utility /
-- authentication) per recipient country. This migration gives each
-- account a prepaid wallet in its billing currency so the CRM can:
--
--   * show what a broadcast will cost before it is sent,
--   * hold the estimated cost while it sends and settle to the real
--     number of sent messages afterwards,
--   * top the balance up through a payment gateway (Xendit first),
--   * keep a ledger of every top-up, charge and refund.
--
-- Enforcement is controlled by the app (BILLING_MODE = off | track |
-- prepaid); with the default `off` nothing here is touched and
-- broadcasts behave exactly as before.
--
-- Money is numeric(14,2) in the wallet currency (IDR by default).
-- All balance changes go through the SECURITY DEFINER functions below,
-- callable by the service role only; members can read their account's
-- wallet, ledger and top-ups.
-- ============================================================

-- ---- Rate card ------------------------------------------------
-- Price Meta charges per delivered template message, by recipient
-- calling-code prefix and category. Longest matching prefix wins;
-- prefix '*' is the fallback. Platform-wide (not per account); the
-- operator updates it when Meta publishes a new rate card.
CREATE TABLE IF NOT EXISTS message_rates (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  market        text NOT NULL,                 -- e.g. 'ID', 'Rest of world'
  calling_prefix text NOT NULL CHECK (calling_prefix ~ '^(\*|[0-9]{1,4})$'),
  category      text NOT NULL CHECK (category IN ('marketing', 'utility', 'authentication', 'service')),
  currency      text NOT NULL DEFAULT 'IDR' CHECK (currency ~ '^[A-Z]{3}$'),
  price         numeric(14,4) NOT NULL CHECK (price >= 0),
  effective_from date NOT NULL DEFAULT CURRENT_DATE,
  source        text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (calling_prefix, category, currency, effective_from)
);

ALTER TABLE message_rates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Rates are readable by signed-in users" ON message_rates;
CREATE POLICY "Rates are readable by signed-in users" ON message_rates
  FOR SELECT TO authenticated USING (true);
REVOKE INSERT, UPDATE, DELETE ON message_rates FROM anon, authenticated;

-- Indonesia, Meta per-message pricing as published by Indonesian BSPs
-- for 2026 (marketing raised 12 Jan 2026). Service conversations are
-- free on Cloud API. Update when Meta changes its rate card.
INSERT INTO message_rates (market, calling_prefix, category, currency, price, effective_from, source) VALUES
  ('ID', '62', 'marketing',      'IDR', 627.33, '2026-01-12', 'Meta rate card (IDR), 2026'),
  ('ID', '62', 'utility',        'IDR', 366.65, '2026-01-12', 'Meta rate card (IDR), 2026'),
  ('ID', '62', 'authentication', 'IDR', 366.65, '2026-01-12', 'Meta rate card (IDR), 2026'),
  ('ID', '62', 'service',        'IDR',   0,    '2026-01-12', 'Free on Cloud API'),
  -- Fallback for other countries until their rows are added: priced
  -- like Indonesia marketing so an estimate is never zero.
  ('Other', '*', 'marketing',      'IDR', 627.33, '2026-01-12', 'Placeholder — add per-country rates'),
  ('Other', '*', 'utility',        'IDR', 366.65, '2026-01-12', 'Placeholder — add per-country rates'),
  ('Other', '*', 'authentication', 'IDR', 366.65, '2026-01-12', 'Placeholder — add per-country rates'),
  ('Other', '*', 'service',        'IDR',   0,    '2026-01-12', 'Free on Cloud API')
ON CONFLICT DO NOTHING;

-- ---- Wallet ---------------------------------------------------
CREATE TABLE IF NOT EXISTS billing_wallets (
  account_id  uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  currency    text NOT NULL DEFAULT 'IDR' CHECK (currency ~ '^[A-Z]{3}$'),
  balance     numeric(14,2) NOT NULL DEFAULT 0,
  -- Warn the team (UI banner) when the balance drops below this.
  low_balance_threshold numeric(14,2) NOT NULL DEFAULT 50000 CHECK (low_balance_threshold >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('topup', 'hold', 'broadcast', 'refund', 'adjustment')),
  status      text NOT NULL DEFAULT 'settled' CHECK (status IN ('pending', 'settled', 'void')),
  -- Signed: credits positive, debits negative.
  amount      numeric(14,2) NOT NULL,
  balance_after numeric(14,2) NOT NULL,
  -- What the money was for: a broadcast id, a top-up id, …
  ref_type    text CHECK (ref_type IN ('broadcast', 'broadcast_batch', 'topup', 'manual')),
  ref_id      text,
  quantity    integer CHECK (quantity >= 0),
  note        text CHECK (char_length(note) <= 500),
  created_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  settled_at  timestamptz
);
CREATE INDEX IF NOT EXISTS wallet_transactions_account_idx
  ON wallet_transactions (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS wallet_topups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  provider    text NOT NULL CHECK (provider IN ('xendit', 'manual')),
  -- Our reference sent to the provider (unique per top-up).
  external_id text NOT NULL UNIQUE,
  provider_ref text,                              -- e.g. Xendit invoice id
  amount      numeric(14,2) NOT NULL CHECK (amount > 0),
  currency    text NOT NULL DEFAULT 'IDR' CHECK (currency ~ '^[A-Z]{3}$'),
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'expired', 'failed')),
  checkout_url text,
  paid_amount numeric(14,2),
  paid_at     timestamptz,
  expires_at  timestamptz,
  created_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wallet_topups_account_idx
  ON wallet_topups (account_id, created_at DESC);

ALTER TABLE billing_wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_topups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members read wallet" ON billing_wallets;
CREATE POLICY "Members read wallet" ON billing_wallets
  FOR SELECT USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS "Members read wallet ledger" ON wallet_transactions;
CREATE POLICY "Members read wallet ledger" ON wallet_transactions
  FOR SELECT USING (is_account_member(account_id, 'viewer'));
DROP POLICY IF EXISTS "Members read top-ups" ON wallet_topups;
CREATE POLICY "Members read top-ups" ON wallet_topups
  FOR SELECT USING (is_account_member(account_id, 'viewer'));

REVOKE INSERT, UPDATE, DELETE ON billing_wallets, wallet_transactions, wallet_topups
  FROM anon, authenticated;

-- ---- Functions (service role only) ----------------------------

-- Lock (creating if needed) an account's wallet row.
CREATE OR REPLACE FUNCTION public.wallet_lock(p_account_id uuid)
RETURNS billing_wallets
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v billing_wallets%ROWTYPE;
BEGIN
  INSERT INTO billing_wallets (account_id) VALUES (p_account_id)
  ON CONFLICT (account_id) DO NOTHING;
  SELECT * INTO v FROM billing_wallets WHERE account_id = p_account_id FOR UPDATE;
  RETURN v;
END;
$$;

-- Hold an estimated cost before sending. Raises 'insufficient_balance'
-- (SQLSTATE P0402) unless p_allow_negative. Returns the hold's id.
CREATE OR REPLACE FUNCTION public.wallet_hold(
  p_account_id uuid,
  p_amount numeric,
  p_quantity integer,
  p_ref_type text,
  p_ref_id text,
  p_allow_negative boolean DEFAULT false,
  p_user_id uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  w billing_wallets%ROWTYPE;
  v_id uuid;
BEGIN
  IF p_amount IS NULL OR p_amount < 0 THEN
    RAISE EXCEPTION 'amount must be >= 0' USING ERRCODE = '22023';
  END IF;
  w := wallet_lock(p_account_id);
  IF NOT p_allow_negative AND w.balance < p_amount THEN
    RAISE EXCEPTION 'insufficient_balance' USING ERRCODE = 'P0402',
      DETAIL = format('balance=%s required=%s', w.balance, p_amount);
  END IF;
  UPDATE billing_wallets SET balance = balance - p_amount, updated_at = now()
  WHERE account_id = p_account_id;
  INSERT INTO wallet_transactions
    (account_id, kind, status, amount, balance_after, ref_type, ref_id, quantity, created_by)
  VALUES
    (p_account_id, 'hold', 'pending', -p_amount, w.balance - p_amount, p_ref_type, p_ref_id, p_quantity, p_user_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- Settle a hold to the actual cost; the difference returns to the
-- balance. Idempotent: settling twice is a no-op.
CREATE OR REPLACE FUNCTION public.wallet_settle(
  p_hold_id uuid,
  p_actual numeric,
  p_quantity integer
) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t wallet_transactions%ROWTYPE;
  w billing_wallets%ROWTYPE;
  v_refund numeric;
BEGIN
  SELECT * INTO t FROM wallet_transactions WHERE id = p_hold_id;
  IF NOT FOUND OR t.kind <> 'hold' OR t.status <> 'pending' THEN
    RETURN NULL;
  END IF;
  w := wallet_lock(t.account_id);
  -- Never charge more than was held.
  p_actual := LEAST(GREATEST(COALESCE(p_actual, 0), 0), -t.amount);
  v_refund := -t.amount - p_actual;
  UPDATE billing_wallets SET balance = balance + v_refund, updated_at = now()
  WHERE account_id = t.account_id;
  UPDATE wallet_transactions
  SET kind = 'broadcast', status = 'settled', amount = -p_actual,
      quantity = p_quantity, balance_after = w.balance + v_refund, settled_at = now()
  WHERE id = p_hold_id;
  RETURN w.balance + v_refund;
END;
$$;

-- Direct charge without a prior hold (resumed broadcasts). May take
-- the balance below zero; the next top-up covers it.
CREATE OR REPLACE FUNCTION public.wallet_charge(
  p_account_id uuid,
  p_amount numeric,
  p_quantity integer,
  p_ref_type text,
  p_ref_id text,
  p_user_id uuid DEFAULT NULL
) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  w billing_wallets%ROWTYPE;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN NULL;
  END IF;
  w := wallet_lock(p_account_id);
  UPDATE billing_wallets SET balance = balance - p_amount, updated_at = now()
  WHERE account_id = p_account_id;
  INSERT INTO wallet_transactions
    (account_id, kind, amount, balance_after, ref_type, ref_id, quantity, created_by, settled_at)
  VALUES
    (p_account_id, 'broadcast', -p_amount, w.balance - p_amount, p_ref_type, p_ref_id, p_quantity, p_user_id, now());
  RETURN w.balance - p_amount;
END;
$$;

-- Credit a paid top-up. Idempotent on the top-up row: a repeated
-- webhook for the same payment credits nothing the second time.
CREATE OR REPLACE FUNCTION public.wallet_credit_topup(
  p_external_id text,
  p_paid_amount numeric,
  p_provider_ref text DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  tp wallet_topups%ROWTYPE;
  w billing_wallets%ROWTYPE;
  v_amount numeric;
BEGIN
  SELECT * INTO tp FROM wallet_topups WHERE external_id = p_external_id FOR UPDATE;
  IF NOT FOUND OR tp.status = 'paid' THEN
    RETURN false;
  END IF;
  v_amount := COALESCE(p_paid_amount, tp.amount);
  IF v_amount <= 0 THEN
    RETURN false;
  END IF;
  w := wallet_lock(tp.account_id);
  UPDATE billing_wallets SET balance = balance + v_amount, updated_at = now()
  WHERE account_id = tp.account_id;
  UPDATE wallet_topups
  SET status = 'paid', paid_amount = v_amount, paid_at = now(),
      provider_ref = COALESCE(p_provider_ref, provider_ref)
  WHERE id = tp.id;
  INSERT INTO wallet_transactions
    (account_id, kind, amount, balance_after, ref_type, ref_id, created_by, settled_at)
  VALUES
    (tp.account_id, 'topup', v_amount, w.balance + v_amount, 'topup', tp.id::text, tp.created_by, now());
  RETURN true;
END;
$$;

-- Manual correction by the operator (e.g. a bank transfer received
-- outside the gateway). Positive credits, negative debits.
CREATE OR REPLACE FUNCTION public.wallet_adjust(
  p_account_id uuid,
  p_amount numeric,
  p_note text,
  p_user_id uuid DEFAULT NULL
) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  w billing_wallets%ROWTYPE;
BEGIN
  IF p_amount IS NULL OR p_amount = 0 THEN
    RAISE EXCEPTION 'amount must be non-zero' USING ERRCODE = '22023';
  END IF;
  w := wallet_lock(p_account_id);
  UPDATE billing_wallets SET balance = balance + p_amount, updated_at = now()
  WHERE account_id = p_account_id;
  INSERT INTO wallet_transactions
    (account_id, kind, amount, balance_after, ref_type, note, created_by, settled_at)
  VALUES
    (p_account_id, 'adjustment', p_amount, w.balance + p_amount, 'manual', p_note, p_user_id, now());
  RETURN w.balance + p_amount;
END;
$$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'wallet_lock(uuid)',
    'wallet_hold(uuid, numeric, integer, text, text, boolean, uuid)',
    'wallet_settle(uuid, numeric, integer)',
    'wallet_charge(uuid, numeric, integer, text, text, uuid)',
    'wallet_credit_topup(text, numeric, text)',
    'wallet_adjust(uuid, numeric, text, uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END;
$$;

-- ---- redeem_invitation: guard the wallet tables ----
-- Redefined from 071 unchanged except that a non-zero wallet, any
-- ledger row or any top-up counts as data in the old account.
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
