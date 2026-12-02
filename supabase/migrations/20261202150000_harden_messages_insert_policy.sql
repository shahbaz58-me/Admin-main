-- ==============================================================================
-- PRESS READY ART: HARDEN MESSAGES INSERT RLS POLICY FOR ADMINS & CLIENTS
-- Target Database: PostgreSQL (Supabase) - Project gjafmjbsnkkoofxhybky
-- ==============================================================================

DROP POLICY IF EXISTS "messages_insert_policy" ON public.messages;
CREATE POLICY "messages_insert_policy"
  ON public.messages
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_admin()
    OR (
      sender_id = auth.uid()
      AND EXISTS (
        SELECT 1 FROM public.briefs b
        WHERE b.id = messages.brief_id
          AND b.client_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "messages_select_policy" ON public.messages;
CREATE POLICY "messages_select_policy"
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

GRANT SELECT, INSERT, UPDATE, DELETE ON public.messages TO authenticated, service_role;
