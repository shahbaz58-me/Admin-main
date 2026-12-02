-- ==============================================================================
-- PRESS READY ART: SECURITY HARDENING, ADMIN AUTH, PRIVATE ISOLATION & RPC REPAIR
-- Target Database: PostgreSQL (Supabase) - Project gjafmjbsnkkoofxhybky
-- Note: public.admins uses user_id as its key (no id column).
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. ENSURE REQUIRED COLUMNS & REMOVE HARDCODED EMAIL PRIVILEGE ESCALATION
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

-- Replace handle_new_user() so new Auth signups ALWAYS default to 'client'
-- without any hardcoded email privilege escalation.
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

-- ------------------------------------------------------------------------------
-- 2. AUTHORITATIVE ADMIN AUTH FUNCTIONS
-- Requires ALL:
--   - auth.uid() matches profiles.id & admins.user_id & auth.users.id
--   - profiles.role = 'admin'
--   - admins.is_active IS TRUE AND admins.role IN ('admin', 'superadmin')
--   - verified email (auth.users.email_confirmed_at IS NOT NULL)
--   - normalized email matches across auth.users, profiles, and admins
--   - auth.users account is not banned or deleted
--   - service_role remains trusted strictly for server maintenance
-- ------------------------------------------------------------------------------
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

-- Harden admin_resolve_login_target() to also verify email confirmation and unbanned status.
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

-- Harden profile role guard trigger search_path and enforce non-admin lock.
CREATE OR REPLACE FUNCTION public.guard_profile_role_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access denied: Only active administrators can modify user roles.';
  END IF;
  RETURN NEW;
END;
$$;

-- ------------------------------------------------------------------------------
-- 3. LOCK DOWN PUBLIC.ADMINS & ADMIN-ONLY SECURITY TABLES
-- ------------------------------------------------------------------------------
ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admins FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.admins TO authenticated, service_role;

DROP POLICY IF EXISTS admins_select_policy ON public.admins;
DROP POLICY IF EXISTS admins_insert_policy ON public.admins;
DROP POLICY IF EXISTS admins_update_policy ON public.admins;
DROP POLICY IF EXISTS admins_delete_policy ON public.admins;
DROP POLICY IF EXISTS admins_select_admin_only ON public.admins;
DROP POLICY IF EXISTS admins_modify_superadmin_only ON public.admins;
DROP POLICY IF EXISTS admins_insert_superadmin_only ON public.admins;
DROP POLICY IF EXISTS admins_update_superadmin_only ON public.admins;
DROP POLICY IF EXISTS admins_delete_superadmin_only ON public.admins;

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
    public.is_admin()
    AND EXISTS (
      SELECT 1 FROM public.admins me
      WHERE me.user_id = auth.uid()
        AND me.is_active IS TRUE
        AND me.role = 'superadmin'
    )
    AND role IN ('admin', 'superadmin')
  );

CREATE POLICY admins_update_superadmin_only
  ON public.admins
  FOR UPDATE
  TO authenticated
  USING (
    public.is_admin()
    AND EXISTS (
      SELECT 1 FROM public.admins me
      WHERE me.user_id = auth.uid()
        AND me.is_active IS TRUE
        AND me.role = 'superadmin'
    )
  )
  WITH CHECK (
    public.is_admin()
    AND EXISTS (
      SELECT 1 FROM public.admins me
      WHERE me.user_id = auth.uid()
        AND me.is_active IS TRUE
        AND me.role = 'superadmin'
    )
    AND role IN ('admin', 'superadmin')
  );

CREATE POLICY admins_delete_superadmin_only
  ON public.admins
  FOR DELETE
  TO authenticated
  USING (
    public.is_admin()
    AND EXISTS (
      SELECT 1 FROM public.admins me
      WHERE me.user_id = auth.uid()
        AND me.is_active IS TRUE
        AND me.role = 'superadmin'
    )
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

  IF TG_OP = 'DELETE' AND OLD.user_id = auth.uid() THEN
    RAISE EXCEPTION 'Administrators cannot delete their own admin account.';
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.user_id = auth.uid() THEN
    IF NEW.is_active IS DISTINCT FROM OLD.is_active AND NEW.is_active IS FALSE THEN
      RAISE EXCEPTION 'Administrators cannot deactivate their own active session.';
    END IF;
    IF NEW.role IS DISTINCT FROM OLD.role THEN
      RAISE EXCEPTION 'Administrators cannot modify their own admin role.';
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_admins_changes ON public.admins;
CREATE TRIGGER trg_guard_admins_changes
  BEFORE UPDATE OR DELETE ON public.admins
  FOR EACH ROW EXECUTE FUNCTION public.guard_admins_changes();

-- ------------------------------------------------------------------------------
-- 4. PRIVATE ADMIN ISOLATION: brief_admin_private + LEGACY SCRUB + TRIGGER GUARD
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

-- Backfill legacy briefs.admin_notes or private keys from briefs.brief_data
-- into public.brief_admin_private without losing historical notes/references,
-- then scrub client-readable briefs columns.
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

-- Enforce private field scrubbing and block direct non-admin tampering with
-- payment, quote, delivery, and acceptance fields on public.briefs.
CREATE OR REPLACE FUNCTION public.guard_briefs_writes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  -- Never allow private admin notes or payment references in client-readable briefs.
  NEW.admin_notes := NULL;
  NEW.brief_data := COALESCE(NEW.brief_data, '{}'::jsonb)
    - 'internalAdminNotes'
    - 'admin_notes'
    - 'paymentReference'
    - 'payment_reference';

  -- Direct authenticated client writes cannot bypass server RPCs to alter
  -- administrative, pricing, payment, or delivery/acceptance fields.
  IF TG_OP = 'UPDATE' AND current_user = 'authenticated' AND NOT public.is_admin() THEN
    IF NEW.client_id IS DISTINCT FROM OLD.client_id OR OLD.client_id <> auth.uid() THEN
      RAISE EXCEPTION 'Access denied: Invalid brief ownership.';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status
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
      OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
      OR NEW.accepted_by IS DISTINCT FROM OLD.accepted_by THEN
      RAISE EXCEPTION 'Access denied: Protected quote, payment, and order workflow fields can only be updated by authorized workflows.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_briefs_writes ON public.briefs;
CREATE TRIGGER trg_guard_briefs_writes
  BEFORE INSERT OR UPDATE ON public.briefs
  FOR EACH ROW EXECUTE FUNCTION public.guard_briefs_writes();

-- ------------------------------------------------------------------------------
-- 5. WORKFLOW & PAYMENT RPC FUNCTIONS (ATOMIC, ADMIN-GATED, SEARCH_PATH HARDENED)
-- ------------------------------------------------------------------------------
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

  -- Store provider transaction reference strictly in private admin isolation table.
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
-- 6. CANONICAL MESSAGES, NOTIFICATIONS & RELATED TABLE RLS HARDENING
-- ------------------------------------------------------------------------------
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.messages FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.messages TO authenticated, service_role;

DROP POLICY IF EXISTS "messages_select_policy" ON public.messages;
DROP POLICY IF EXISTS "messages_insert_policy" ON public.messages;
DROP POLICY IF EXISTS "messages_update_policy" ON public.messages;
DROP POLICY IF EXISTS "messages_delete_policy" ON public.messages;
DROP POLICY IF EXISTS messages_select ON public.messages;
DROP POLICY IF EXISTS messages_insert ON public.messages;
DROP POLICY IF EXISTS messages_update ON public.messages;
DROP POLICY IF EXISTS messages_delete ON public.messages;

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

CREATE POLICY messages_update
  ON public.messages
  FOR UPDATE
  TO authenticated
  USING (
    public.is_admin()
    OR (
      sender_id = auth.uid()
      AND sender_role = 'client'
      AND EXISTS (
        SELECT 1 FROM public.briefs b
        WHERE b.id = messages.brief_id
          AND b.client_id = auth.uid()
      )
    )
  )
  WITH CHECK (
    public.is_admin()
    OR (
      sender_id = auth.uid()
      AND sender_role = 'client'
      AND EXISTS (
        SELECT 1 FROM public.briefs b
        WHERE b.id = messages.brief_id
          AND b.client_id = auth.uid()
      )
    )
  );

CREATE POLICY messages_delete
  ON public.messages
  FOR DELETE
  TO authenticated
  USING (public.is_admin());

-- Ensure notifications remain strictly scoped to recipient or verified active admin.
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.notifications FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notifications TO authenticated, service_role;

DROP POLICY IF EXISTS notifications_select_policy ON public.notifications;
DROP POLICY IF EXISTS notifications_insert_policy ON public.notifications;
DROP POLICY IF EXISTS notifications_update_policy ON public.notifications;
DROP POLICY IF EXISTS notifications_delete_policy ON public.notifications;
DROP POLICY IF EXISTS notifications_select ON public.notifications;
DROP POLICY IF EXISTS notifications_insert ON public.notifications;
DROP POLICY IF EXISTS notifications_update ON public.notifications;
DROP POLICY IF EXISTS notifications_delete ON public.notifications;

CREATE POLICY notifications_select
  ON public.notifications
  FOR SELECT
  TO authenticated
  USING (public.is_admin() OR recipient_id = auth.uid());

CREATE POLICY notifications_insert
  ON public.notifications
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin() OR recipient_id = auth.uid());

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
  USING (public.is_admin() OR recipient_id = auth.uid());

-- Revoke unnecessary PUBLIC / anon privileges across all portal & admin tables
-- while preserving authenticated (RLS-enforced) and service_role access.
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
