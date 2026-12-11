-- ==============================================================================
-- PRESS READY ART: REPAIR ADMIN UID MAPPING TO c48e8203-903e-4803-ab5c-586d1da7cdf0
-- ==============================================================================

-- 1. Remove stale or orphaned admin records pointing to old UIDs for txrespect6@gmail.com
DELETE FROM public.admins
WHERE lower(email) = lower('txrespect6@gmail.com')
  AND user_id <> 'c48e8203-903e-4803-ab5c-586d1da7cdf0';

-- 2. Ensure public.profiles has correct entry for the new UID
INSERT INTO public.profiles (id, email, full_name, role, updated_at)
VALUES ('c48e8203-903e-4803-ab5c-586d1da7cdf0', 'txrespect6@gmail.com', 'Press Ready Admin', 'admin', now())
ON CONFLICT (id) DO UPDATE
SET email = EXCLUDED.email,
    role = 'admin',
    updated_at = now();

-- 3. Ensure public.admins has correct entry for the new UID with username PressAdmin
INSERT INTO public.admins (user_id, email, role, username, is_active, updated_at)
VALUES ('c48e8203-903e-4803-ab5c-586d1da7cdf0', 'txrespect6@gmail.com', 'superadmin', 'PressAdmin', true, now())
ON CONFLICT (user_id) DO UPDATE
SET email = EXCLUDED.email,
    role = 'superadmin',
    username = 'PressAdmin',
    is_active = true,
    updated_at = now();

-- 4. Ensure auth.users record confirmation if present
UPDATE auth.users
SET email_confirmed_at = COALESCE(email_confirmed_at, now())
WHERE id = 'c48e8203-903e-4803-ab5c-586d1da7cdf0'
  AND lower(email) = lower('txrespect6@gmail.com');
