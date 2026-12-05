-- Restore the authoritative admin profile lookup RPC.
-- This RPC is used by AuthContext.verifyAdminSession() to verify the
-- signed-in user's active admin record after authentication.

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

NOTIFY pgrst, 'reload schema';
