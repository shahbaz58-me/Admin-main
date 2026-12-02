-- ==============================================================================
-- PRESS READY ART ADMIN: USERNAME-MAPPED SUPABASE AUTH, RATE LIMITING & AUDITING
-- Target Project: gjafmjbsnkkoofxhybky
-- Safe & Idempotent Migration: Reuses existing public.admins and public.is_admin()
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ------------------------------------------------------------------------------
-- 1. EXTEND EXISTING public.admins FOR USERNAME -> ADMIN USER UUID MAPPING
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admins (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  username text,
  role text NOT NULL DEFAULT 'admin',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admins ADD COLUMN IF NOT EXISTS user_id uuid;
ALTER TABLE public.admins ADD COLUMN IF NOT EXISTS username text;
ALTER TABLE public.admins ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'admin';
ALTER TABLE public.admins ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
ALTER TABLE public.admins ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.admins ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Backfill user_id from id when id already references auth.users
UPDATE public.admins a
SET user_id = a.id
WHERE a.user_id IS NULL
  AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = a.id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'admins_user_id_fkey'
  ) THEN
    ALTER TABLE public.admins
      ADD CONSTRAINT admins_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'admins_username_format_chk'
  ) THEN
    ALTER TABLE public.admins
      ADD CONSTRAINT admins_username_format_chk
      CHECK (username IS NULL OR username ~ '^[A-Za-z0-9_.-]{3,64}$');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'admins_role_chk'
  ) THEN
    ALTER TABLE public.admins
      ADD CONSTRAINT admins_role_chk
      CHECK (role IN ('superadmin', 'admin', 'designer'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_admins_user_id_unique
  ON public.admins (user_id)
  WHERE user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_admins_username_lower_unique
  ON public.admins (lower(username))
  WHERE username IS NOT NULL;

DROP TRIGGER IF EXISTS trg_admins_updated_at ON public.admins;
CREATE TRIGGER trg_admins_updated_at
  BEFORE UPDATE ON public.admins
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Strict RLS: Clients cannot read or write public.admins; admins can read only;
-- inserts/updates/deletes are restricted to trusted server-side provisioning (service_role).
ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admins FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.admins TO authenticated;

DROP POLICY IF EXISTS "admins_select_authorized_only" ON public.admins;
CREATE POLICY "admins_select_authorized_only"
  ON public.admins
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- ------------------------------------------------------------------------------
-- 2. BRUTE-FORCE RATE LIMITING & LOCKOUT BUCKETS (SERVER-ONLY)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_login_attempts (
  bucket_key text PRIMARY KEY,
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  first_failed_at timestamptz,
  last_failed_at timestamptz,
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_login_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_login_attempts FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 3. SINGLE-USE PROOF-OF-WORK CHALLENGE REPLAY TABLE (SERVER-ONLY)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_auth_challenges (
  challenge_id uuid PRIMARY KEY,
  ip_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_auth_challenges_expires_at
  ON public.admin_auth_challenges (expires_at);

ALTER TABLE public.admin_auth_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_auth_challenges FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 4. IMMUTABLE ADMIN AUTH & ACTION AUDIT LOGS
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type text NOT NULL CHECK (length(event_type) > 0 AND length(event_type) <= 80),
  actor_user_id uuid,
  username_attempted text CHECK (username_attempted IS NULL OR length(username_attempted) <= 64),
  ip_hash text CHECK (ip_hash IS NULL OR length(ip_hash) <= 128),
  user_agent text CHECK (user_agent IS NULL OR length(user_agent) <= 256),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created_at
  ON public.admin_audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_actor
  ON public.admin_audit_logs (actor_user_id, created_at DESC);

ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_audit_logs FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.admin_audit_logs TO authenticated;

DROP POLICY IF EXISTS "admin_audit_logs_select_admin_only" ON public.admin_audit_logs;
CREATE POLICY "admin_audit_logs_select_admin_only"
  ON public.admin_audit_logs
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- ------------------------------------------------------------------------------
-- 5. PARAMETERIZED SERVER-SIDE AUTH & RATE-LIMIT RPCs (service_role ONLY)
-- ------------------------------------------------------------------------------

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
  v_clean text := trim(COALESCE(p_username, ''));
BEGIN
  IF v_clean !~ '^[A-Za-z0-9_.-]{3,64}$' THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    COALESCE(a.user_id, a.id) AS admin_user_id,
    u.email::text AS auth_email,
    a.role::text AS admin_role,
    a.username::text AS canonical_username
  FROM public.admins a
  INNER JOIN auth.users u
    ON u.id = COALESCE(a.user_id, a.id)
  WHERE a.is_active = true
    AND a.username IS NOT NULL
    AND lower(a.username) = lower(v_clean)
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_resolve_login_target(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_resolve_login_target(text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_check_login_rate_limit(p_bucket_keys text[])
RETURNS TABLE (
  is_locked boolean,
  retry_after_seconds integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_max_locked_until timestamptz;
  v_now timestamptz := now();
BEGIN
  SELECT max(a.locked_until)
  INTO v_max_locked_until
  FROM public.admin_login_attempts a
  WHERE a.bucket_key = ANY(p_bucket_keys)
    AND a.locked_until IS NOT NULL
    AND a.locked_until > v_now;

  IF v_max_locked_until IS NOT NULL THEN
    RETURN QUERY SELECT
      true,
      GREATEST(1, ceil(extract(epoch FROM (v_max_locked_until - v_now)))::integer);
  ELSE
    RETURN QUERY SELECT false, 0;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_check_login_rate_limit(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_check_login_rate_limit(text[]) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_record_login_failure(p_bucket_keys text[])
RETURNS TABLE (
  is_locked boolean,
  retry_after_seconds integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key text;
  v_now timestamptz := now();
  v_window interval := interval '15 minutes';
  v_count integer;
  v_first timestamptz;
  v_lock_seconds integer := 0;
  v_max_lock_seconds integer := 0;
BEGIN
  FOREACH v_key IN ARRAY p_bucket_keys
  LOOP
    SELECT failed_count, first_failed_at
    INTO v_count, v_first
    FROM public.admin_login_attempts
    WHERE bucket_key = v_key
    FOR UPDATE;

    IF NOT FOUND OR v_first IS NULL OR v_first < (v_now - v_window) THEN
      v_count := 1;
      v_first := v_now;
    ELSE
      v_count := v_count + 1;
    END IF;

    IF v_count >= 12 THEN
      v_lock_seconds := 1800; -- 30 minutes
    ELSIF v_count >= 9 THEN
      v_lock_seconds := 600;  -- 10 minutes
    ELSIF v_count >= 7 THEN
      v_lock_seconds := 180;  -- 3 minutes
    ELSIF v_count >= 5 THEN
      v_lock_seconds := 60;   -- 1 minute
    ELSE
      v_lock_seconds := 0;
    END IF;

    IF v_lock_seconds > v_max_lock_seconds THEN
      v_max_lock_seconds := v_lock_seconds;
    END IF;

    INSERT INTO public.admin_login_attempts (
      bucket_key, failed_count, first_failed_at, last_failed_at, locked_until, updated_at
    )
    VALUES (
      v_key,
      v_count,
      v_first,
      v_now,
      CASE WHEN v_lock_seconds > 0 THEN v_now + make_interval(secs => v_lock_seconds) ELSE NULL END,
      v_now
    )
    ON CONFLICT (bucket_key) DO UPDATE
    SET
      failed_count = EXCLUDED.failed_count,
      first_failed_at = EXCLUDED.first_failed_at,
      last_failed_at = EXCLUDED.last_failed_at,
      locked_until = EXCLUDED.locked_until,
      updated_at = EXCLUDED.updated_at;
  END LOOP;

  IF v_max_lock_seconds > 0 THEN
    RETURN QUERY SELECT true, v_max_lock_seconds;
  ELSE
    RETURN QUERY SELECT false, 0;
  END IF;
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
  WHERE bucket_key = ANY(p_bucket_keys);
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
  IF p_expires_at <= now() THEN
    RETURN false;
  END IF;

  -- Clean up expired challenges opportunistically
  DELETE FROM public.admin_auth_challenges
  WHERE expires_at < now() - interval '5 minutes';

  INSERT INTO public.admin_auth_challenges (challenge_id, ip_hash, expires_at)
  VALUES (p_challenge_id, COALESCE(left(p_ip_hash, 128), ''), p_expires_at)
  ON CONFLICT (challenge_id) DO NOTHING
  RETURNING challenge_id INTO v_inserted_id;

  RETURN v_inserted_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_consume_auth_challenge(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_consume_auth_challenge(uuid, text, timestamptz) TO service_role;

-- ------------------------------------------------------------------------------
-- 6. AUTHENTICATED ADMIN PROFILE & AUDIT LOGGING RPCs (NO EMAIL EXPOSED)
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admin_get_my_profile()
RETURNS TABLE (
  id uuid,
  username text,
  role text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    COALESCE(a.user_id, a.id) AS id,
    COALESCE(a.username, 'PressAdmin')::text AS username,
    a.role::text AS role
  FROM public.admins a
  WHERE a.is_active = true
    AND (a.user_id = auth.uid() OR a.id = auth.uid())
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_my_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_my_profile() TO authenticated;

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
  v_clean_event text := left(trim(COALESCE(p_event_type, '')), 80);
  v_safe_details jsonb;
BEGIN
  IF NOT public.is_admin() OR v_clean_event = '' THEN
    RETURN;
  END IF;

  -- Strip potentially sensitive keys defensively before persisting
  v_safe_details := COALESCE(p_details, '{}'::jsonb)
    - 'password'
    - 'token'
    - 'access_token'
    - 'refresh_token'
    - 'secret'
    - 'email';

  INSERT INTO public.admin_audit_logs (
    event_type,
    actor_user_id,
    details
  )
  VALUES (
    v_clean_event,
    auth.uid(),
    v_safe_details
  );
END;
$$;

REVOKE ALL ON FUNCTION public.log_admin_audit_event(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_admin_audit_event(text, jsonb) TO authenticated;

-- ------------------------------------------------------------------------------
-- 7. TRUSTED SERVER-SIDE ADMIN PROVISIONING HELPER (service_role ONLY)
-- Usage in Supabase SQL Editor after creating the admin user in Supabase Auth:
--   SELECT public.admin_provision_account('<AUTH_USER_UUID>'::uuid, 'PressAdmin', 'superadmin');
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_provision_account(
  p_user_id uuid,
  p_username text,
  p_role text DEFAULT 'superadmin'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_clean_username text := trim(COALESCE(p_username, ''));
BEGIN
  IF v_clean_username !~ '^[A-Za-z0-9_.-]{3,64}$' THEN
    RAISE EXCEPTION 'Invalid admin username format.';
  END IF;

  IF p_role NOT IN ('superadmin', 'admin', 'designer') THEN
    RAISE EXCEPTION 'Invalid admin role.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'Target auth.users account does not exist.';
  END IF;

  INSERT INTO public.admins (id, user_id, username, role, is_active)
  VALUES (p_user_id, p_user_id, v_clean_username, p_role, true)
  ON CONFLICT (id) DO UPDATE
  SET
    user_id = EXCLUDED.user_id,
    username = EXCLUDED.username,
    role = EXCLUDED.role,
    is_active = true,
    updated_at = now();
END;
$$;

REVOKE ALL ON FUNCTION public.admin_provision_account(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_provision_account(uuid, text, text) TO service_role;
