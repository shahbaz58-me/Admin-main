-- Press Ready Art Admin username authentication, rate limiting, and audit logging.
-- Compatible with the existing public.admins(user_id, email, role, created_at) schema.
-- The existing authorized admin is mapped to the stable username PressAdmin.

ALTER TABLE public.admins
  ADD COLUMN IF NOT EXISTS username text,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.admins'::regclass
      AND conname = 'admins_username_format_chk'
  ) THEN
    ALTER TABLE public.admins
      ADD CONSTRAINT admins_username_format_chk
      CHECK (username IS NULL OR username ~ '^[A-Za-z0-9_.-]{3,64}$');
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS admins_username_lower_unique
  ON public.admins (lower(username))
  WHERE username IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.admin_login_attempts (
  bucket_key text PRIMARY KEY,
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  first_failed_at timestamptz,
  last_failed_at timestamptz,
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.admin_auth_challenges (
  challenge_id uuid PRIMARY KEY,
  ip_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_auth_challenges_expires_at_idx
  ON public.admin_auth_challenges (expires_at);

CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type text NOT NULL CHECK (length(event_type) BETWEEN 1 AND 80),
  actor_user_id uuid,
  username_attempted text CHECK (username_attempted IS NULL OR length(username_attempted) <= 64),
  ip_hash text CHECK (ip_hash IS NULL OR length(ip_hash) <= 128),
  user_agent text CHECK (user_agent IS NULL OR length(user_agent) <= 256),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_audit_logs_created_at_idx
  ON public.admin_audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS admin_audit_logs_actor_idx
  ON public.admin_audit_logs (actor_user_id, created_at DESC);

ALTER TABLE public.admin_login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_auth_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_login_attempts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.admin_auth_challenges FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.admin_audit_logs FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.admin_login_attempts TO service_role;
GRANT ALL ON TABLE public.admin_auth_challenges TO service_role;
GRANT ALL ON TABLE public.admin_audit_logs TO service_role;
GRANT SELECT ON TABLE public.admin_audit_logs TO authenticated;

DROP POLICY IF EXISTS admin_audit_logs_select_admin_only ON public.admin_audit_logs;
CREATE POLICY admin_audit_logs_select_admin_only
  ON public.admin_audit_logs
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

CREATE OR REPLACE FUNCTION public.admin_resolve_login_target(p_username text)
RETURNS TABLE (
  admin_user_id uuid,
  auth_email text,
  admin_role text,
  canonical_username text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_clean text := trim(coalesce(p_username, ''));
BEGIN
  IF v_clean !~ '^[A-Za-z0-9_.-]{3,64}$' THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT a.user_id, u.email::text, a.role::text, a.username::text
  FROM public.admins a
  JOIN auth.users u ON u.id = a.user_id
  JOIN public.profiles p ON p.id = a.user_id
  WHERE a.is_active = true
    AND a.username IS NOT NULL
    AND lower(a.username) = lower(v_clean)
    AND lower(a.email) = lower(u.email)
    AND p.role = 'admin'
    AND a.role IN ('admin', 'superadmin')
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_resolve_login_target(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_resolve_login_target(text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_check_login_rate_limit(p_bucket_keys text[])
RETURNS TABLE (is_locked boolean, retry_after_seconds integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_locked_until timestamptz;
  v_now timestamptz := now();
BEGIN
  SELECT max(locked_until)
  INTO v_locked_until
  FROM public.admin_login_attempts
  WHERE bucket_key = ANY(coalesce(p_bucket_keys, ARRAY[]::text[]))
    AND locked_until > v_now;

  IF v_locked_until IS NOT NULL THEN
    RETURN QUERY SELECT true, greatest(1, ceil(extract(epoch FROM (v_locked_until - v_now)))::integer);
  ELSE
    RETURN QUERY SELECT false, 0;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_check_login_rate_limit(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_check_login_rate_limit(text[]) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_record_login_failure(p_bucket_keys text[])
RETURNS TABLE (is_locked boolean, retry_after_seconds integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key text;
  v_now timestamptz := clock_timestamp();
  v_count integer;
  v_lock_seconds integer;
  v_max_lock_seconds integer := 0;
BEGIN
  FOREACH v_key IN ARRAY coalesce(p_bucket_keys, ARRAY[]::text[])
  LOOP
    INSERT INTO public.admin_login_attempts AS current_attempts
      (bucket_key, failed_count, first_failed_at, last_failed_at, updated_at)
    VALUES (v_key, 1, v_now, v_now, v_now)
    ON CONFLICT (bucket_key) DO UPDATE
    SET
      failed_count = CASE
        WHEN current_attempts.first_failed_at IS NULL
          OR current_attempts.first_failed_at < v_now - interval '15 minutes'
        THEN 1 ELSE current_attempts.failed_count + 1 END,
      first_failed_at = CASE
        WHEN current_attempts.first_failed_at IS NULL
          OR current_attempts.first_failed_at < v_now - interval '15 minutes'
        THEN v_now ELSE current_attempts.first_failed_at END,
      last_failed_at = v_now,
      updated_at = v_now
    RETURNING failed_count INTO v_count;

    v_lock_seconds := CASE
      WHEN v_count >= 12 THEN 1800
      WHEN v_count >= 9 THEN 600
      WHEN v_count >= 7 THEN 180
      WHEN v_count >= 5 THEN 60
      ELSE 0
    END;

    UPDATE public.admin_login_attempts
    SET locked_until = CASE
      WHEN v_lock_seconds > 0 THEN v_now + make_interval(secs => v_lock_seconds)
      ELSE NULL END,
      updated_at = v_now
    WHERE bucket_key = v_key;

    v_max_lock_seconds := greatest(v_max_lock_seconds, v_lock_seconds);
  END LOOP;

  RETURN QUERY SELECT v_max_lock_seconds > 0, v_max_lock_seconds;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_record_login_failure(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_record_login_failure(text[]) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_reset_login_attempts(p_bucket_keys text[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  DELETE FROM public.admin_login_attempts
  WHERE bucket_key = ANY(coalesce(p_bucket_keys, ARRAY[]::text[]));
END;
$$;

REVOKE ALL ON FUNCTION public.admin_reset_login_attempts(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reset_login_attempts(text[]) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_consume_auth_challenge(
  p_challenge_id uuid,
  p_ip_hash text,
  p_expires_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_inserted_id uuid;
BEGIN
  IF p_challenge_id IS NULL OR p_expires_at IS NULL OR p_expires_at <= now() THEN
    RETURN false;
  END IF;

  DELETE FROM public.admin_auth_challenges
  WHERE expires_at < now() - interval '5 minutes';

  INSERT INTO public.admin_auth_challenges (challenge_id, ip_hash, expires_at)
  VALUES (p_challenge_id, coalesce(left(p_ip_hash, 128), ''), p_expires_at)
  ON CONFLICT (challenge_id) DO NOTHING
  RETURNING challenge_id INTO v_inserted_id;

  RETURN v_inserted_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_consume_auth_challenge(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_consume_auth_challenge(uuid, text, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.log_admin_audit_event(
  p_event_type text,
  p_details jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_event text := left(trim(coalesce(p_event_type, '')), 80);
  v_details jsonb;
BEGIN
  IF NOT public.is_admin() OR v_event = '' THEN
    RETURN;
  END IF;

  v_details := coalesce(p_details, '{}'::jsonb)
    - 'password' - 'token' - 'access_token'
    - 'refresh_token' - 'secret' - 'email';

  INSERT INTO public.admin_audit_logs (event_type, actor_user_id, details)
  VALUES (v_event, auth.uid(), v_details);
END;
$$;

REVOKE ALL ON FUNCTION public.log_admin_audit_event(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_admin_audit_event(text, jsonb) TO authenticated;

INSERT INTO public.admins (user_id, email, role, username, is_active)
SELECT u.id, u.email, 'admin', 'PressAdmin', true
FROM auth.users u
JOIN public.profiles p ON p.id = u.id
WHERE lower(u.email) = lower('txrespect6@gmail.com')
  AND p.role = 'admin'
ON CONFLICT (user_id) DO UPDATE
SET email = EXCLUDED.email,
    role = 'admin',
    username = 'PressAdmin',
    is_active = true;
