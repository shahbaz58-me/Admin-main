-- ==============================================================================
-- PRESS READY ART: ENSURE ADMIN ROLE & PERMISSIONS FOR TXRESPECT6@GMAIL.COM
-- Target Database: PostgreSQL (Supabase) - Project gjafmjbsnkkoofxhybky
-- ==============================================================================

-- 1. Ensure is_admin() function recognizes txrespect6@gmail.com directly from JWT email claim
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  RETURN (
    lower(coalesce(auth.jwt() ->> 'email', '')) = 'txrespect6@gmail.com'
    OR EXISTS (
      SELECT 1
      FROM public.profiles
      WHERE id = auth.uid()
        AND lower(coalesce(role, '')) IN ('admin', 'superadmin')
    )
    OR EXISTS (
      SELECT 1
      FROM public.admins
      WHERE user_id = auth.uid()
        AND is_active = true
    )
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;

-- 2. Force promotion of txrespect6@gmail.com to admin in public.profiles
UPDATE public.profiles
SET role = 'admin',
    updated_at = now()
WHERE lower(email) = 'txrespect6@gmail.com';

-- 3. Ensure admins table has record for txrespect6@gmail.com with username PressAdmin
INSERT INTO public.admins (user_id, email, role, username, is_active)
SELECT u.id, u.email, 'admin', 'PressAdmin', true
FROM auth.users u
WHERE lower(u.email) = 'txrespect6@gmail.com'
ON CONFLICT (user_id) DO UPDATE
SET email = EXCLUDED.email,
    role = 'admin',
    username = 'PressAdmin',
    is_active = true;

-- 4. Re-verify grant privileges on core tables
GRANT SELECT, INSERT, UPDATE, DELETE ON public.briefs TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.messages TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.admins TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.notifications TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.deliverables TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payment_proofs TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.order_events TO authenticated, service_role;
