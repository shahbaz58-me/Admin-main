-- ==============================================================================
-- PRESS READY ART: CRITICAL RLS, AUTH, NOTIFICATIONS, BRIEFS & CHAT AUDIT FIX
-- Target Database: PostgreSQL (Supabase) - Project gjafmjbsnkkoofxhybky
-- Safe, idempotent migration synchronizing live schema, RPCs, policies, grants,
-- and BEFORE-trigger write guards without resetting or deleting existing data.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. SECTION A: ADMINS SCHEMA CONSTRAINTS, TRIGGERS & STRICT AUTHORIZATION
-- ------------------------------------------------------------------------------
ALTER TABLE public.admins
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.admins'::regclass
      AND conname = 'admins_role_allowed_chk'
  ) THEN
    ALTER TABLE public.admins
      ADD CONSTRAINT admins_role_allowed_chk
      CHECK (role IN ('admin', 'superadmin')) NOT VALID;
  END IF;
END
$$;

DROP TRIGGER IF EXISTS trg_admins_updated_at ON public.admins;
CREATE TRIGGER trg_admins_updated_at
  BEFORE UPDATE ON public.admins
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Ensure new Auth signups always default to client role without email backdoors.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name, role)
  VALUES (
    NEW.id,
    COALESCE(NEW.email, ''),
    COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'name', ''),
    'client'
  )
  ON CONFLICT (id) DO UPDATE
  SET
    email = EXCLUDED.email,
    updated_at = now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $function$
  SELECT
    COALESCE(auth.role(), '') = 'service_role'
    OR EXISTS (
      SELECT 1
      FROM public.profiles AS p
      JOIN public.admins AS a
        ON a.user_id = p.id
      JOIN auth.users AS u
        ON u.id = p.id
      WHERE p.id = auth.uid()
        AND p.role = 'admin'
        AND a.is_active IS TRUE
        AND a.role IN ('admin', 'superadmin')
        AND u.email_confirmed_at IS NOT NULL
        AND u.deleted_at IS NULL
        AND (u.banned_until IS NULL OR u.banned_until <= now())
        AND lower(coalesce(a.email, '')) = lower(coalesce(u.email, ''))
        AND lower(coalesce(p.email, '')) = lower(coalesce(u.email, ''))
    );
$function$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_superadmin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $function$
  SELECT
    COALESCE(auth.role(), '') = 'service_role'
    OR EXISTS (
      SELECT 1
      FROM public.profiles AS p
      JOIN public.admins AS a
        ON a.user_id = p.id
      JOIN auth.users AS u
        ON u.id = p.id
      WHERE p.id = auth.uid()
        AND p.role = 'admin'
        AND a.is_active IS TRUE
        AND a.role = 'superadmin'
        AND u.email_confirmed_at IS NOT NULL
        AND u.deleted_at IS NULL
        AND (u.banned_until IS NULL OR u.banned_until <= now())
        AND lower(coalesce(a.email, '')) = lower(coalesce(u.email, ''))
        AND lower(coalesce(p.email, '')) = lower(coalesce(u.email, ''))
    );
$function$;

REVOKE ALL ON FUNCTION public.is_superadmin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_superadmin() TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.admin_get_my_profile();
CREATE OR REPLACE FUNCTION public.admin_get_my_profile()
RETURNS TABLE (
  id uuid,
  username text,
  role text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $function$
  SELECT
    a.user_id AS id,
    a.username::text AS username,
    a.role::text AS role
  FROM public.profiles AS p
  JOIN public.admins AS a
    ON a.user_id = p.id
  JOIN auth.users AS u
    ON u.id = p.id
  WHERE p.id = auth.uid()
    AND p.role = 'admin'
    AND a.is_active IS TRUE
    AND a.role IN ('admin', 'superadmin')
    AND u.email_confirmed_at IS NOT NULL
    AND u.deleted_at IS NULL
    AND (u.banned_until IS NULL OR u.banned_until <= now())
    AND lower(coalesce(a.email, '')) = lower(coalesce(u.email, ''))
    AND lower(coalesce(p.email, '')) = lower(coalesce(u.email, ''))
  LIMIT 1;
$function$;

REVOKE ALL ON FUNCTION public.admin_get_my_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_my_profile() TO authenticated, service_role;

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
  WHERE a.is_active IS TRUE
    AND a.username IS NOT NULL
    AND lower(a.username) = lower(v_clean)
    AND p.role = 'admin'
    AND a.role IN ('admin', 'superadmin')
    AND u.email_confirmed_at IS NOT NULL
    AND u.deleted_at IS NULL
    AND (u.banned_until IS NULL OR u.banned_until <= now())
    AND lower(coalesce(a.email, '')) = lower(coalesce(u.email, ''))
    AND lower(coalesce(p.email, '')) = lower(coalesce(u.email, ''))
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_resolve_login_target(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_resolve_login_target(text) TO service_role;

-- Only verified superadmins (or service_role maintenance) may change profiles.role.
CREATE OR REPLACE FUNCTION public.guard_profile_role_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role
    AND COALESCE(auth.role(), '') <> 'service_role'
    AND current_user = 'authenticated'
    AND NOT public.is_superadmin() THEN
    RAISE EXCEPTION 'Access denied: Only active superadmins can modify user roles.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_profile_role ON public.profiles;
CREATE TRIGGER trg_guard_profile_role
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_role_update();

REVOKE ALL ON FUNCTION public.guard_profile_role_update() FROM PUBLIC, anon, authenticated;

-- Canonical superadmin-gated RLS & trigger guard on public.admins
ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admins FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.admins TO authenticated, service_role;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'admins'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.admins', pol.policyname);
  END LOOP;
END
$$;

CREATE POLICY admins_select_admin_only
  ON public.admins
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

CREATE POLICY admins_insert_superadmin_only
  ON public.admins
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_superadmin()
    AND role IN ('admin', 'superadmin')
  );

CREATE POLICY admins_update_superadmin_only
  ON public.admins
  FOR UPDATE
  TO authenticated
  USING (public.is_superadmin())
  WITH CHECK (
    public.is_superadmin()
    AND role IN ('admin', 'superadmin')
  );

CREATE POLICY admins_delete_superadmin_only
  ON public.admins
  FOR DELETE
  TO authenticated
  USING (
    public.is_superadmin()
    AND user_id <> auth.uid()
  );

CREATE OR REPLACE FUNCTION public.guard_admins_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' OR current_user <> 'authenticated' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF NOT public.is_superadmin() THEN
    RAISE EXCEPTION 'Access denied: Only active superadmins can modify administrator accounts.';
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.role NOT IN ('admin', 'superadmin') THEN
    RAISE EXCEPTION 'Invalid admin role "%". Allowed values are admin or superadmin.', NEW.role;
  END IF;

  IF TG_OP = 'DELETE' AND OLD.user_id = auth.uid() THEN
    RAISE EXCEPTION 'Superadmins cannot delete their own admin account.';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'Reassigning an admin row to a different user_id is prohibited.';
    END IF;
    IF OLD.user_id = auth.uid() THEN
      IF NEW.is_active IS DISTINCT FROM OLD.is_active AND NEW.is_active IS FALSE THEN
        RAISE EXCEPTION 'Superadmins cannot deactivate their own active session.';
      END IF;
      IF NEW.role IS DISTINCT FROM OLD.role THEN
        RAISE EXCEPTION 'Superadmins cannot modify their own role.';
      END IF;
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_admins_changes ON public.admins;
CREATE TRIGGER trg_guard_admins_changes
  BEFORE INSERT OR UPDATE OR DELETE ON public.admins
  FOR EACH ROW EXECUTE FUNCTION public.guard_admins_changes();

REVOKE ALL ON FUNCTION public.guard_admins_changes() FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 2. PRIVATE ADMIN ISOLATION: public.brief_admin_private + BACKFILL/SCRUB
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.brief_admin_private (
  brief_id uuid PRIMARY KEY REFERENCES public.briefs(id) ON DELETE CASCADE,
  internal_admin_notes text NOT NULL DEFAULT '',
  payment_reference text,
  last_email_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

ALTER TABLE public.brief_admin_private
  ADD COLUMN IF NOT EXISTS internal_admin_notes text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS payment_reference text,
  ADD COLUMN IF NOT EXISTS last_email_error text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_by uuid;

ALTER TABLE public.brief_admin_private ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.brief_admin_private FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.brief_admin_private TO authenticated, service_role;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'brief_admin_private'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.brief_admin_private', pol.policyname);
  END LOOP;
END
$$;

CREATE POLICY brief_admin_private_admin_only
  ON public.brief_admin_private
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

ALTER TABLE public.brief_admin_private REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'brief_admin_private'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.brief_admin_private;
  END IF;
END
$$;

INSERT INTO public.brief_admin_private (brief_id, internal_admin_notes, payment_reference, updated_at)
SELECT
  b.id,
  COALESCE(
    NULLIF(trim(COALESCE(b.admin_notes, '')), ''),
    NULLIF(trim(COALESCE(b.brief_data ->> 'internalAdminNotes', '')), ''),
    NULLIF(trim(COALESCE(b.brief_data ->> 'admin_notes', '')), ''),
    ''
  ),
  COALESCE(
    NULLIF(trim(COALESCE(b.brief_data ->> 'paymentReference', '')), ''),
    NULLIF(trim(COALESCE(b.brief_data ->> 'payment_reference', '')), '')
  ),
  now()
FROM public.briefs b
WHERE
  NULLIF(trim(COALESCE(b.admin_notes, '')), '') IS NOT NULL
  OR NULLIF(trim(COALESCE(b.brief_data ->> 'internalAdminNotes', '')), '') IS NOT NULL
  OR NULLIF(trim(COALESCE(b.brief_data ->> 'admin_notes', '')), '') IS NOT NULL
  OR NULLIF(trim(COALESCE(b.brief_data ->> 'paymentReference', '')), '') IS NOT NULL
  OR NULLIF(trim(COALESCE(b.brief_data ->> 'payment_reference', '')), '') IS NOT NULL
ON CONFLICT (brief_id) DO UPDATE
SET
  internal_admin_notes = CASE
    WHEN trim(coalesce(public.brief_admin_private.internal_admin_notes, '')) = ''
      THEN EXCLUDED.internal_admin_notes
    ELSE public.brief_admin_private.internal_admin_notes
  END,
  payment_reference = COALESCE(
    NULLIF(trim(coalesce(public.brief_admin_private.payment_reference, '')), ''),
    EXCLUDED.payment_reference
  ),
  updated_at = now();

DO $$
DECLARE
  v_prev_role text := current_setting('request.jwt.claim.role', true);
  v_prev_claims text := current_setting('request.jwt.claims', true);
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

  UPDATE public.briefs
  SET
    admin_notes = NULL,
    brief_data = COALESCE(brief_data, '{}'::jsonb)
      - 'internalAdminNotes'
      - 'admin_notes'
      - 'paymentReference'
      - 'payment_reference'
  WHERE admin_notes IS NOT NULL
     OR COALESCE(brief_data, '{}'::jsonb) ?| ARRAY['internalAdminNotes', 'admin_notes', 'paymentReference', 'payment_reference'];

  PERFORM set_config('request.jwt.claim.role', COALESCE(v_prev_role, ''), true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_prev_claims, ''), true);
END
$$;

-- ------------------------------------------------------------------------------
-- 3. SECTION C: BRIEFS RLS POLICIES, CLIENT COLUMN/JSONB GUARD & WORKFLOW RPCS
-- ------------------------------------------------------------------------------
ALTER TABLE public.briefs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.briefs FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.briefs TO authenticated, service_role;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'briefs'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.briefs', pol.policyname);
  END LOOP;
END
$$;

CREATE POLICY briefs_select
  ON public.briefs
  FOR SELECT
  TO authenticated
  USING (public.is_admin() OR client_id = auth.uid());

CREATE POLICY briefs_insert
  ON public.briefs
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_admin()
    OR (
      client_id = auth.uid()
      AND COALESCE(status, 'Submitted') IN ('Submitted', 'Under Review')
      AND COALESCE(payment_status, 'Unquoted') IN ('Unquoted', 'unpaid')
      AND COALESCE(quote_amount, 0) = 0
      AND payment_link IS NULL
      AND payment_verified_at IS NULL
      AND payment_verified_by IS NULL
      AND accepted_at IS NULL
      AND accepted_by IS NULL
      AND COALESCE(revisions_used, 0) = 0
    )
  );

CREATE POLICY briefs_update
  ON public.briefs
  FOR UPDATE
  TO authenticated
  USING (public.is_admin() OR client_id = auth.uid())
  WITH CHECK (public.is_admin() OR client_id = auth.uid());

CREATE POLICY briefs_delete
  ON public.briefs
  FOR DELETE
  TO authenticated
  USING (public.is_admin());

CREATE OR REPLACE FUNCTION public.guard_briefs_writes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_protected_keys text[] := ARRAY[
    'status',
    'paymentStatus',
    'quoteAmount',
    'amount',
    'currency',
    'quoteBreakdown',
    'paymentLink',
    'paymentUrl',
    'paymentInstructions',
    'paymentRequestedAt',
    'paymentRequestedBy',
    'paymentVerifiedAt',
    'paymentVerifiedBy',
    'deliverables',
    'deliverableSummaries',
    'finalPrintReadyUrls',
    'watermarkedProofUrl',
    'watermarkedProofStoragePath',
    'proofUrl',
    'finalFilesUrl',
    'proofReadyAt',
    'downloadUnlocked',
    'deliveryRevisionsUnlocked',
    'acceptedAt',
    'acceptedBy',
    'clientAcceptanceNotes',
    'revisionHistory',
    'revisionNotes',
    'revisionRequestedAt',
    'reviewNotes',
    'clientReviewUpdate',
    'reviewRecordedAt',
    'reviewRecordedBy',
    'deliveryTime',
    'numberOfRevisions',
    'revisionsIncluded',
    'clientNotification'
  ];
  v_key text;
BEGIN
  -- Always isolate private admin notes and payment references outside public.briefs.
  NEW.admin_notes := NULL;
  NEW.brief_data := COALESCE(NEW.brief_data, '{}'::jsonb)
    - 'internalAdminNotes'
    - 'admin_notes'
    - 'paymentReference'
    - 'payment_reference';

  -- Enforce strict non-admin client write boundaries for direct table mutations
  -- while allowing SECURITY DEFINER workflow RPCs (current_user <> 'authenticated')
  -- and verified active admins.
  IF COALESCE(auth.role(), '') <> 'service_role'
    AND current_user = 'authenticated'
    AND NOT public.is_admin() THEN

    IF TG_OP = 'INSERT' THEN
      IF NEW.client_id IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'Access denied: Clients can only submit briefs under their own account.';
      END IF;
      IF COALESCE(NEW.status, 'Submitted') NOT IN ('Submitted', 'Under Review')
        OR COALESCE(NEW.payment_status, 'Unquoted') NOT IN ('Unquoted', 'unpaid')
        OR COALESCE(NEW.quote_amount, 0) <> 0
        OR NEW.payment_link IS NOT NULL
        OR NEW.payment_instructions IS NOT NULL
        OR NEW.payment_verified_at IS NOT NULL
        OR NEW.payment_verified_by IS NOT NULL
        OR NEW.delivery_time IS NOT NULL
        OR NEW.number_of_revisions IS NOT NULL
        OR COALESCE(NEW.revisions_used, 0) <> 0
        OR NEW.revision_note IS NOT NULL
        OR NEW.accepted_at IS NOT NULL
        OR NEW.accepted_by IS NOT NULL THEN
        RAISE EXCEPTION 'Access denied: Clients cannot pre-populate workflow, quote, payment, or delivery fields.';
      END IF;

      FOREACH v_key IN ARRAY v_protected_keys LOOP
        NEW.brief_data := NEW.brief_data - v_key;
      END LOOP;

      RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE' THEN
      IF NEW.client_id IS DISTINCT FROM OLD.client_id OR OLD.client_id <> auth.uid() THEN
        RAISE EXCEPTION 'Access denied: Invalid brief ownership.';
      END IF;

      IF NEW.id IS DISTINCT FROM OLD.id
        OR NEW.order_number IS DISTINCT FROM OLD.order_number
        OR NEW.created_at IS DISTINCT FROM OLD.created_at
        OR NEW.status IS DISTINCT FROM OLD.status
        OR NEW.payment_status IS DISTINCT FROM OLD.payment_status
        OR NEW.quote_amount IS DISTINCT FROM OLD.quote_amount
        OR NEW.currency IS DISTINCT FROM OLD.currency
        OR NEW.payment_link IS DISTINCT FROM OLD.payment_link
        OR NEW.payment_instructions IS DISTINCT FROM OLD.payment_instructions
        OR NEW.payment_verified_at IS DISTINCT FROM OLD.payment_verified_at
        OR NEW.payment_verified_by IS DISTINCT FROM OLD.payment_verified_by
        OR NEW.delivery_time IS DISTINCT FROM OLD.delivery_time
        OR NEW.number_of_revisions IS DISTINCT FROM OLD.number_of_revisions
        OR NEW.revisions_used IS DISTINCT FROM OLD.revisions_used
        OR NEW.revision_note IS DISTINCT FROM OLD.revision_note
        OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
        OR NEW.accepted_by IS DISTINCT FROM OLD.accepted_by THEN
        RAISE EXCEPTION 'Access denied: Protected quote, payment, and order workflow fields can only be updated by authorized workflows.';
      END IF;

      FOREACH v_key IN ARRAY v_protected_keys LOOP
        IF (NEW.brief_data -> v_key) IS DISTINCT FROM (OLD.brief_data -> v_key) THEN
          RAISE EXCEPTION 'Access denied: Protected brief workflow attribute "%" cannot be modified directly by clients.', v_key;
        END IF;
      END LOOP;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_briefs_writes ON public.briefs;
CREATE TRIGGER trg_guard_briefs_writes
  BEFORE INSERT OR UPDATE ON public.briefs
  FOR EACH ROW EXECUTE FUNCTION public.guard_briefs_writes();

REVOKE ALL ON FUNCTION public.guard_briefs_writes() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.briefs REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'briefs'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.briefs;
  END IF;
END
$$;

-- Workflow RPCs (idempotent repair & sync)
CREATE OR REPLACE FUNCTION public.admin_update_private_brief_notes(
  p_brief_id uuid,
  p_notes text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access denied: Active administrator authorization required.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.briefs WHERE id = p_brief_id) THEN
    RAISE EXCEPTION 'Brief % not found.', p_brief_id;
  END IF;

  INSERT INTO public.brief_admin_private (brief_id, internal_admin_notes, updated_at, updated_by)
  VALUES (p_brief_id, left(coalesce(p_notes, ''), 10000), now(), auth.uid())
  ON CONFLICT (brief_id) DO UPDATE
  SET
    internal_admin_notes = EXCLUDED.internal_admin_notes,
    updated_at = now(),
    updated_by = auth.uid();
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_private_brief_notes(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_private_brief_notes(uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_review_brief(
  p_brief_id uuid,
  p_review_notes text DEFAULT NULL
)
RETURNS public.briefs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_row public.briefs;
  v_clean_notes text := left(trim(coalesce(p_review_notes, '')), 2000);
  v_now timestamptz := now();
  v_data jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access denied: Active administrator authorization required.';
  END IF;

  SELECT * INTO v_row FROM public.briefs WHERE id = p_brief_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Brief % not found.', p_brief_id;
  END IF;

  IF v_row.status = 'Order Completed' THEN
    RAISE EXCEPTION 'Completed orders cannot be modified.';
  END IF;

  v_data := COALESCE(v_row.brief_data, '{}'::jsonb) || jsonb_build_object(
    'reviewNotes', v_clean_notes,
    'clientReviewUpdate', v_clean_notes,
    'reviewRecordedAt', to_jsonb(v_now),
    'updatedAt', to_jsonb(v_now),
    'lastSyncedBy', 'admin_panel'
  );

  IF v_row.status IN ('Submitted', 'Under Review') THEN
    UPDATE public.briefs
    SET
      status = 'Brief Reviewed',
      brief_data = v_data,
      updated_at = v_now
    WHERE id = p_brief_id
    RETURNING * INTO v_row;
  ELSE
    UPDATE public.briefs
    SET
      brief_data = v_data,
      updated_at = v_now
    WHERE id = p_brief_id
    RETURNING * INTO v_row;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'order_events') THEN
    INSERT INTO public.order_events (brief_id, actor_id, actor_role, action, details, visible_to_client)
    VALUES (p_brief_id, auth.uid(), 'admin', 'brief_reviewed', jsonb_build_object('review_notes', v_clean_notes), true);
  END IF;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_review_brief(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_brief(uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_send_payment_request(
  p_brief_id uuid,
  p_amount numeric,
  p_currency text DEFAULT 'USD',
  p_payment_link text DEFAULT NULL,
  p_payment_instructions text DEFAULT NULL,
  p_quote_breakdown text DEFAULT NULL,
  p_review_notes text DEFAULT NULL,
  p_delivery_time text DEFAULT NULL,
  p_number_of_revisions integer DEFAULT NULL
)
RETURNS public.briefs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_row public.briefs;
  v_now timestamptz := now();
  v_currency text := upper(trim(coalesce(p_currency, 'USD')));
  v_link text := NULLIF(trim(coalesce(p_payment_link, '')), '');
  v_instr text := NULLIF(left(trim(coalesce(p_payment_instructions, '')), 2000), '');
  v_breakdown text := left(trim(coalesce(p_quote_breakdown, '')), 2000);
  v_review text := left(trim(coalesce(p_review_notes, '')), 2000);
  v_delivery text := NULLIF(left(trim(coalesce(p_delivery_time, '')), 64), '');
  v_data jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access denied: Active administrator authorization required.';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Project quote amount must be greater than zero.';
  END IF;

  IF v_currency NOT IN ('USD', 'CAD', 'GBP', 'EUR', 'AUD', 'PKR') THEN
    RAISE EXCEPTION 'Unsupported currency: %.', v_currency;
  END IF;

  IF v_link IS NOT NULL AND v_link !~* '^https://' THEN
    RAISE EXCEPTION 'Payment link must be a valid HTTPS URL.';
  END IF;

  IF p_number_of_revisions IS NOT NULL AND (p_number_of_revisions < 0 OR p_number_of_revisions > 100) THEN
    RAISE EXCEPTION 'Number of revisions must be between 0 and 100.';
  END IF;

  SELECT * INTO v_row FROM public.briefs WHERE id = p_brief_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Brief % not found.', p_brief_id;
  END IF;

  IF v_row.status IN ('Order Completed', 'Order In Progress', 'Order Delivered', 'Ready for Review', 'Revision', 'In Revision') THEN
    RAISE EXCEPTION 'Cannot send quote or revert order in status "%" to Payment Pending.', v_row.status;
  END IF;

  IF lower(coalesce(v_row.payment_status, '')) IN ('verified', 'paid', 'waived') THEN
    RAISE EXCEPTION 'Cannot downgrade quote or revert to Payment Pending after payment has already been verified/waived.';
  END IF;

  v_data := COALESCE(v_row.brief_data, '{}'::jsonb) || jsonb_build_object(
    'quoteAmount', p_amount,
    'amount', p_amount,
    'currency', v_currency,
    'paymentLink', COALESCE(v_link, ''),
    'paymentUrl', COALESCE(v_link, ''),
    'paymentInstructions', COALESCE(v_instr, ''),
    'quoteBreakdown', v_breakdown,
    'paymentStatus', 'Pending Payment',
    'status', 'Payment Pending',
    'paymentRequestedAt', to_jsonb(v_now),
    'paymentRequestedBy', 'Press Ready Studio',
    'updatedAt', to_jsonb(v_now),
    'lastSyncedBy', 'admin_panel'
  );

  IF v_review <> '' THEN
    v_data := v_data || jsonb_build_object(
      'reviewNotes', v_review,
      'clientReviewUpdate', v_review,
      'reviewRecordedAt', to_jsonb(v_now)
    );
  END IF;

  IF v_delivery IS NOT NULL THEN
    v_data := v_data || jsonb_build_object(
      'turnaroundUrgency', v_delivery,
      'deliveryTime', v_delivery
    );
  END IF;

  IF p_number_of_revisions IS NOT NULL THEN
    v_data := v_data || jsonb_build_object(
      'numberOfRevisions', p_number_of_revisions,
      'revisionsIncluded', p_number_of_revisions
    );
  END IF;

  UPDATE public.briefs
  SET
    quote_amount = p_amount,
    currency = v_currency,
    payment_link = v_link,
    payment_instructions = v_instr,
    payment_status = 'pending',
    status = 'Payment Pending',
    delivery_time = COALESCE(v_delivery, delivery_time),
    number_of_revisions = COALESCE(p_number_of_revisions, number_of_revisions),
    brief_data = v_data,
    updated_at = v_now
  WHERE id = p_brief_id
  RETURNING * INTO v_row;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'order_events') THEN
    INSERT INTO public.order_events (brief_id, actor_id, actor_role, action, details, visible_to_client)
    VALUES (
      p_brief_id,
      auth.uid(),
      'admin',
      'payment_requested',
      jsonb_build_object('amount', p_amount, 'currency', v_currency),
      true
    );
  END IF;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_send_payment_request(uuid, numeric, text, text, text, text, text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_send_payment_request(uuid, numeric, text, text, text, text, text, text, integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_verify_payment(
  p_brief_id uuid,
  p_payment_reference text DEFAULT NULL
)
RETURNS public.briefs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_row public.briefs;
  v_now timestamptz := now();
  v_ref text := NULLIF(left(trim(coalesce(p_payment_reference, '')), 128), '');
  v_data jsonb;
  v_verified_by_type text;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access denied: Active administrator authorization required.';
  END IF;

  SELECT * INTO v_row FROM public.briefs WHERE id = p_brief_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Brief % not found.', p_brief_id;
  END IF;

  IF v_row.status = 'Order Completed' THEN
    RAISE EXCEPTION 'Completed orders are locked and cannot be modified.';
  END IF;

  IF lower(coalesce(v_row.payment_status, '')) IN ('verified', 'paid', 'waived') THEN
    RAISE EXCEPTION 'Payment is already verified or waived for this order.';
  END IF;

  IF COALESCE(v_row.quote_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'Set a positive quote amount before verifying payment.';
  END IF;

  IF v_ref IS NOT NULL THEN
    INSERT INTO public.brief_admin_private (brief_id, payment_reference, updated_at, updated_by)
    VALUES (p_brief_id, v_ref, v_now, auth.uid())
    ON CONFLICT (brief_id) DO UPDATE
    SET
      payment_reference = EXCLUDED.payment_reference,
      updated_at = v_now,
      updated_by = auth.uid();
  END IF;

  v_data := COALESCE(v_row.brief_data, '{}'::jsonb) || jsonb_build_object(
    'paymentStatus', 'Paid',
    'paymentVerifiedAt', to_jsonb(v_now),
    'deliveryRevisionsUnlocked', false,
    'status', 'In Progress',
    'updatedAt', to_jsonb(v_now),
    'lastSyncedBy', 'admin_panel'
  );

  SELECT c.data_type
  INTO v_verified_by_type
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'briefs'
    AND c.column_name = 'payment_verified_by';

  IF v_verified_by_type = 'uuid' THEN
    EXECUTE '
      UPDATE public.briefs
      SET
        payment_status = ''verified'',
        payment_verified_at = $1,
        payment_verified_by = $2,
        status = ''Order In Progress'',
        brief_data = $3,
        updated_at = $1
      WHERE id = $4
      RETURNING *'
    INTO v_row
    USING v_now, auth.uid(), v_data, p_brief_id;
  ELSE
    EXECUTE '
      UPDATE public.briefs
      SET
        payment_status = ''verified'',
        payment_verified_at = $1,
        payment_verified_by = $2,
        status = ''Order In Progress'',
        brief_data = $3,
        updated_at = $1
      WHERE id = $4
      RETURNING *'
    INTO v_row
    USING v_now, auth.uid()::text, v_data, p_brief_id;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'order_events') THEN
    INSERT INTO public.order_events (brief_id, actor_id, actor_role, action, details, visible_to_client)
    VALUES (
      p_brief_id,
      auth.uid(),
      'admin',
      'payment_verified',
      jsonb_build_object('amount', v_row.quote_amount, 'currency', v_row.currency),
      true
    );
  END IF;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_verify_payment(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_verify_payment(uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_start_order(p_brief_id uuid)
RETURNS public.briefs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_row public.briefs;
  v_now timestamptz := now();
  v_data jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access denied: Active administrator authorization required.';
  END IF;

  SELECT * INTO v_row FROM public.briefs WHERE id = p_brief_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Brief % not found.', p_brief_id;
  END IF;

  IF v_row.status = 'Order Completed' THEN
    RAISE EXCEPTION 'Completed orders cannot be reopened.';
  END IF;

  IF lower(coalesce(v_row.payment_status, '')) NOT IN ('verified', 'paid', 'waived') THEN
    RAISE EXCEPTION 'Payment must be verified or waived before moving order to In Progress.';
  END IF;

  v_data := COALESCE(v_row.brief_data, '{}'::jsonb) || jsonb_build_object(
    'status', 'In Progress',
    'deliveryRevisionsUnlocked', false,
    'updatedAt', to_jsonb(v_now),
    'lastSyncedBy', 'admin_panel'
  );

  UPDATE public.briefs
  SET
    status = 'Order In Progress',
    brief_data = v_data,
    updated_at = v_now
  WHERE id = p_brief_id
  RETURNING * INTO v_row;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'order_events') THEN
    INSERT INTO public.order_events (brief_id, actor_id, actor_role, action, details, visible_to_client)
    VALUES (p_brief_id, auth.uid(), 'admin', 'order_started', '{}'::jsonb, true);
  END IF;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_start_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_start_order(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_update_brief_status(
  p_brief_id uuid,
  p_status text,
  p_note text DEFAULT NULL
)
RETURNS public.briefs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_row public.briefs;
  v_now timestamptz := now();
  v_raw_status text := trim(coalesce(p_status, ''));
  v_target_db_status text;
  v_target_ui_status text;
  v_note text := NULLIF(left(trim(coalesce(p_note, '')), 2000), '');
  v_data jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access denied: Active administrator authorization required.';
  END IF;

  CASE v_raw_status
    WHEN 'Under Review', 'Submitted' THEN
      v_target_db_status := 'Submitted';
      v_target_ui_status := 'Under Review';
    WHEN 'Brief Reviewed' THEN
      v_target_db_status := 'Brief Reviewed';
      v_target_ui_status := 'Under Review';
    WHEN 'Payment Pending' THEN
      v_target_db_status := 'Payment Pending';
      v_target_ui_status := 'Payment Pending';
    WHEN 'In Progress', 'Order In Progress' THEN
      v_target_db_status := 'Order In Progress';
      v_target_ui_status := 'In Progress';
    WHEN 'Delivered', 'Order Delivered' THEN
      v_target_db_status := 'Order Delivered';
      v_target_ui_status := 'Delivered';
    WHEN 'Ready for Review' THEN
      v_target_db_status := 'Ready for Review';
      v_target_ui_status := 'Delivered';
    WHEN 'In Revision', 'Revision', 'Revision Requested' THEN
      v_target_db_status := 'Revision';
      v_target_ui_status := 'In Revision';
    WHEN 'Completed', 'Order Completed' THEN
      v_target_db_status := 'Order Completed';
      v_target_ui_status := 'Completed';
    ELSE
      RAISE EXCEPTION 'Unsupported workflow status: %.', v_raw_status;
  END CASE;

  SELECT * INTO v_row FROM public.briefs WHERE id = p_brief_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Brief % not found.', p_brief_id;
  END IF;

  IF v_row.status = 'Order Completed' AND v_target_db_status <> 'Order Completed' THEN
    RAISE EXCEPTION 'Completed orders are locked and cannot be moved back.';
  END IF;

  IF v_target_db_status IN ('Order In Progress', 'Order Delivered', 'Ready for Review', 'Revision')
    AND lower(coalesce(v_row.payment_status, '')) NOT IN ('verified', 'paid', 'waived') THEN
    RAISE EXCEPTION 'Payment must be verified or waived before moving order to %.', v_target_ui_status;
  END IF;

  IF v_target_db_status = 'Order Completed' AND v_row.accepted_at IS NULL THEN
    RAISE EXCEPTION 'Final delivery must be accepted by the client before marking an order Completed.';
  END IF;

  v_data := COALESCE(v_row.brief_data, '{}'::jsonb) || jsonb_build_object(
    'status', v_target_ui_status,
    'updatedAt', to_jsonb(v_now),
    'lastSyncedBy', 'admin_panel'
  );

  IF v_note IS NOT NULL THEN
    v_data := v_data || jsonb_build_object(
      'reviewNotes', v_note,
      'clientReviewUpdate', v_note
    );
  END IF;

  UPDATE public.briefs
  SET
    status = v_target_db_status,
    brief_data = v_data,
    updated_at = v_now
  WHERE id = p_brief_id
  RETURNING * INTO v_row;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'order_events') THEN
    INSERT INTO public.order_events (brief_id, actor_id, actor_role, action, details, visible_to_client)
    VALUES (
      p_brief_id,
      auth.uid(),
      'admin',
      'status_updated',
      jsonb_build_object('status', v_target_db_status, 'note', v_note),
      true
    );
  END IF;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_brief_status(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_brief_status(uuid, text, text) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 4. SECTION D: MESSAGES & CHAT RLS, IMMUTABILITY TRIGGER & REALTIME
-- ------------------------------------------------------------------------------
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.messages FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.messages TO authenticated, service_role;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'messages'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.messages', pol.policyname);
  END LOOP;
END
$$;

CREATE POLICY messages_select
  ON public.messages
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.briefs b
      WHERE b.id = messages.brief_id
        AND b.client_id = auth.uid()
    )
  );

CREATE POLICY messages_insert
  ON public.messages
  FOR INSERT
  TO authenticated
  WITH CHECK (
    sender_id = auth.uid()
    AND (
      (public.is_admin() AND sender_role = 'admin')
      OR (
        sender_role = 'client'
        AND EXISTS (
          SELECT 1 FROM public.briefs b
          WHERE b.id = messages.brief_id
            AND b.client_id = auth.uid()
        )
      )
    )
  );

-- Allow read-receipt updates for both admins and brief-owning clients while
-- trg_guard_messages_updates locks identity, role, and message payload columns.
CREATE POLICY messages_update
  ON public.messages
  FOR UPDATE
  TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.briefs b
      WHERE b.id = messages.brief_id
        AND b.client_id = auth.uid()
    )
  )
  WITH CHECK (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.briefs b
      WHERE b.id = messages.brief_id
        AND b.client_id = auth.uid()
    )
  );

CREATE POLICY messages_delete
  ON public.messages
  FOR DELETE
  TO authenticated
  USING (public.is_admin());

CREATE OR REPLACE FUNCTION public.guard_messages_updates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' OR current_user <> 'authenticated' THEN
    RETURN NEW;
  END IF;

  -- Prevent tampering with message identity, role, content, attachments, or created_at.
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.brief_id IS DISTINCT FROM OLD.brief_id
    OR NEW.sender_id IS DISTINCT FROM OLD.sender_id
    OR NEW.sender_role IS DISTINCT FROM OLD.sender_role
    OR NEW.sender_name IS DISTINCT FROM OLD.sender_name
    OR NEW.content IS DISTINCT FROM OLD.content
    OR NEW.kind IS DISTINCT FROM OLD.kind
    OR NEW.attachments IS DISTINCT FROM OLD.attachments
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Access denied: Message sender, role, content, and attachments are immutable.';
  END IF;

  IF NOT public.is_admin() THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.briefs b
      WHERE b.id = OLD.brief_id
        AND b.client_id = auth.uid()
    ) THEN
      RAISE EXCEPTION 'Access denied: Cannot update messages outside your own brief.';
    END IF;
    IF NEW.admin_read_at IS DISTINCT FROM OLD.admin_read_at THEN
      RAISE EXCEPTION 'Access denied: Clients cannot modify admin read receipts.';
    END IF;
  ELSE
    IF NEW.client_read_at IS DISTINCT FROM OLD.client_read_at THEN
      RAISE EXCEPTION 'Access denied: Admins cannot spoof client read receipts.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_messages_updates ON public.messages;
CREATE TRIGGER trg_guard_messages_updates
  BEFORE UPDATE ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.guard_messages_updates();

REVOKE ALL ON FUNCTION public.guard_messages_updates() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.messages REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.messages;
  END IF;
END
$$;

-- ------------------------------------------------------------------------------
-- 5. SECTION B: NOTIFICATIONS RLS, RECIPIENT CHECK & READ-ONLY CLIENT UPDATES
-- ------------------------------------------------------------------------------
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.notifications FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notifications TO authenticated, service_role;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'notifications'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.notifications', pol.policyname);
  END LOOP;
END
$$;

CREATE POLICY notifications_select
  ON public.notifications
  FOR SELECT
  TO authenticated
  USING (public.is_admin() OR recipient_id = auth.uid());

CREATE POLICY notifications_insert
  ON public.notifications
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_admin()
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = notifications.recipient_id
    )
  );

CREATE POLICY notifications_update
  ON public.notifications
  FOR UPDATE
  TO authenticated
  USING (public.is_admin() OR recipient_id = auth.uid())
  WITH CHECK (public.is_admin() OR recipient_id = auth.uid());

CREATE POLICY notifications_delete
  ON public.notifications
  FOR DELETE
  TO authenticated
  USING (public.is_admin());

CREATE OR REPLACE FUNCTION public.guard_notifications_updates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' OR current_user <> 'authenticated' THEN
    RETURN NEW;
  END IF;

  IF NOT public.is_admin() THEN
    IF OLD.recipient_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Access denied: You can only update your own notifications.';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.recipient_id IS DISTINCT FROM OLD.recipient_id
      OR NEW.brief_id IS DISTINCT FROM OLD.brief_id
      OR NEW.type IS DISTINCT FROM OLD.type
      OR NEW.title IS DISTINCT FROM OLD.title
      OR NEW.body IS DISTINCT FROM OLD.body
      OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Access denied: Clients can only mark notifications as read (read_at).';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_notifications_updates ON public.notifications;
CREATE TRIGGER trg_guard_notifications_updates
  BEFORE UPDATE ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.guard_notifications_updates();

REVOKE ALL ON FUNCTION public.guard_notifications_updates() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.notifications REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'notifications'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
  END IF;
END
$$;

-- ------------------------------------------------------------------------------
-- 6. SECTION E: GLOBAL TABLE PRIVILEGE REVOKE FOR PUBLIC / ANON
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'public.brief_admin_private',
    'public.admins',
    'public.briefs',
    'public.messages',
    'public.notifications',
    'public.profiles',
    'public.deliverables',
    'public.payment_proofs',
    'public.order_events',
    'public.orders',
    'public.order_messages',
    'public.admin_login_attempts',
    'public.admin_auth_challenges',
    'public.admin_audit_logs'
  ]
  LOOP
    IF to_regclass(tbl) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC, anon', tbl);
    END IF;
  END LOOP;
END
$$;
