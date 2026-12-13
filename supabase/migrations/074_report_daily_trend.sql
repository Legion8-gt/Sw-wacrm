-- ============================================================
-- 074 — Daily trend for the Reports page chart
--
-- One row per local day in the window: new leads, AI replies, chats
-- the AI handed to a person, and chats closed by the team. Same access
-- rules as the other report RPCs (071): the caller's own account only,
-- window at most 366 days.
-- ============================================================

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
  v_tz TEXT;
  v_rows JSONB;
BEGIN
  SELECT p.account_id INTO v_account FROM profiles p WHERE p.user_id = auth.uid();
  IF v_account IS NULL THEN
    RAISE EXCEPTION 'caller is not a member of an account' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from OR p_to - p_from > interval '366 days' THEN
    RAISE EXCEPTION 'invalid report window' USING ERRCODE = '22023';
  END IF;
  v_tz := CASE WHEN EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = p_tz) THEN p_tz ELSE 'UTC' END;

  WITH days AS (
    SELECT generate_series(
      (p_from AT TIME ZONE v_tz)::date,
      ((p_to - interval '1 microsecond') AT TIME ZONE v_tz)::date,
      interval '1 day'
    )::date AS day
  ),
  leads AS (
    SELECT (COALESCE(ct.acquired_at, ct.created_at) AT TIME ZONE v_tz)::date AS day, count(*) AS n
    FROM contacts ct
    WHERE ct.account_id = v_account
      AND COALESCE(ct.acquired_at, ct.created_at) >= p_from
      AND COALESCE(ct.acquired_at, ct.created_at) < p_to
    GROUP BY 1
  ),
  ai AS (
    SELECT (m.created_at AT TIME ZONE v_tz)::date AS day, count(*) AS n
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    WHERE c.account_id = v_account AND m.ai_generated
      AND m.created_at >= p_from AND m.created_at < p_to
    GROUP BY 1
  ),
  ev AS (
    SELECT (e.created_at AT TIME ZONE v_tz)::date AS day,
           count(*) FILTER (WHERE e.event_type = 'ai_handoff') AS handoffs,
           count(*) FILTER (WHERE e.event_type = 'closed') AS closed
    FROM conversation_events e
    WHERE e.account_id = v_account AND e.created_at >= p_from AND e.created_at < p_to
    GROUP BY 1
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'day', d.day,
           'leads', COALESCE(l.n, 0),
           'aiReplies', COALESCE(a.n, 0),
           'handoffs', COALESCE(ev.handoffs, 0),
           'closed', COALESCE(ev.closed, 0)
         ) ORDER BY d.day), '[]'::jsonb)
  INTO v_rows
  FROM days d
  LEFT JOIN leads l ON l.day = d.day
  LEFT JOIN ai a ON a.day = d.day
  LEFT JOIN ev ON ev.day = d.day;

  RETURN v_rows;
END;
$$;

ALTER FUNCTION public.report_daily_trend(TIMESTAMPTZ, TIMESTAMPTZ, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.report_daily_trend(TIMESTAMPTZ, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_daily_trend(TIMESTAMPTZ, TIMESTAMPTZ, TEXT) TO authenticated;
