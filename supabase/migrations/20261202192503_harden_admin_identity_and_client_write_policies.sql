-- Align admin authorization with the live admin allowlist and verified Auth identity.
-- service_role remains trusted for server-side maintenance.
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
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
        AND lower(a.email) = lower(u.email)
        AND u.email_confirmed_at IS NOT NULL
    );
$function$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;

-- Remove the permissive duplicate brief INSERT policy. Keep briefs_insert,
-- which enforces the client's initial unpaid/submitted state.
DROP POLICY IF EXISTS briefs_insert_policy ON public.briefs;

-- Remove weaker duplicate message policies that allowed spoofed sender roles
-- and updates without proving ownership of the message's brief.
DROP POLICY IF EXISTS messages_insert_policy ON public.messages;
DROP POLICY IF EXISTS messages_update_policy ON public.messages;

-- Keep one canonical set of equivalent read/delete policies.
DROP POLICY IF EXISTS briefs_select_policy ON public.briefs;
DROP POLICY IF EXISTS briefs_update_policy ON public.briefs;
DROP POLICY IF EXISTS briefs_delete_policy ON public.briefs;
DROP POLICY IF EXISTS messages_select_policy ON public.messages;
DROP POLICY IF EXISTS messages_delete_policy ON public.messages;

-- Clients may edit only their own client-authored messages, and only while
-- the message remains attached to a brief they own. Admins retain management.
DROP POLICY IF EXISTS messages_update ON public.messages;
CREATE POLICY messages_update
ON public.messages
FOR UPDATE
TO authenticated
USING (
  (SELECT public.is_admin())
  OR (
    sender_id = (SELECT auth.uid())
    AND sender_role = 'client'
    AND EXISTS (
      SELECT 1
      FROM public.briefs AS b
      WHERE b.id = messages.brief_id
        AND b.client_id = (SELECT auth.uid())
    )
  )
)
WITH CHECK (
  (SELECT public.is_admin())
  OR (
    sender_id = (SELECT auth.uid())
    AND sender_role = 'client'
    AND EXISTS (
      SELECT 1
      FROM public.briefs AS b
      WHERE b.id = messages.brief_id
        AND b.client_id = (SELECT auth.uid())
    )
  )
);
