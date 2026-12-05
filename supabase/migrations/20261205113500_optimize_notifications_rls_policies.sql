-- Optimize notifications RLS without changing effective access.
-- The former ALL policy duplicated SELECT authorization and also supplied
-- the administrator-only UPDATE/DELETE restrictions. Keep those write rules
-- as separate policies and make the SELECT identity lookup initplan-safe.

DROP POLICY IF EXISTS "admins manage notifications" ON public.notifications;

DROP POLICY IF EXISTS "admins manage notifications update" ON public.notifications;
CREATE POLICY "admins manage notifications update"
  ON public.notifications
  FOR UPDATE
  TO authenticated
  USING (
    (SELECT public.is_admin())
    AND recipient_id = (SELECT auth.uid())
  )
  WITH CHECK (
    (SELECT public.is_admin())
    AND recipient_id = (SELECT auth.uid())
  );

DROP POLICY IF EXISTS "admins manage notifications delete" ON public.notifications;
CREATE POLICY "admins manage notifications delete"
  ON public.notifications
  FOR DELETE
  TO authenticated
  USING (
    (SELECT public.is_admin())
    AND recipient_id = (SELECT auth.uid())
  );

DROP POLICY IF EXISTS notifications_select ON public.notifications;
CREATE POLICY notifications_select
  ON public.notifications
  FOR SELECT
  TO authenticated
  USING (recipient_id = (SELECT auth.uid()));
