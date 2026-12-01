-- Applied to Supabase project gjafmjbsnkkoofxhybky on 2026-12-01.
-- Harden helper function execution and search path.
REVOKE EXECUTE ON FUNCTION public.guard_client_brief_updates() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;
ALTER FUNCTION public.set_updated_at() SET search_path = public, pg_temp;
