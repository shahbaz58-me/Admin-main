-- ==============================================================================
-- PRESS READY ART: FIX BRIEFS & MESSAGES RLS, PERMISSIONS, AND REALTIME
-- Target Database: PostgreSQL (Supabase) - Project gjafmjbsnkkoofxhybky
-- ==============================================================================

-- 1. Ensure briefs table exists with correct columns & constraints
CREATE TABLE IF NOT EXISTS public.briefs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number text,
  client_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  client_name text NOT NULL DEFAULT '',
  client_email text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'Submitted',
  payment_status text NOT NULL DEFAULT 'Unquoted',
  quote_amount numeric DEFAULT 0,
  currency text NOT NULL DEFAULT 'USD',
  delivery_time text,
  number_of_revisions integer,
  payment_link text,
  payment_instructions text,
  brief_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  admin_notes text,
  revision_note text,
  revisions_used integer NOT NULL DEFAULT 0,
  accepted_at timestamptz,
  accepted_by text,
  payment_verified_at timestamptz,
  payment_verified_by text,
  client_payment_reference text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Ensure messages table exists for chat
CREATE TABLE IF NOT EXISTS public.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brief_id uuid NOT NULL REFERENCES public.briefs(id) ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  sender_role text NOT NULL DEFAULT 'client',
  sender_name text NOT NULL DEFAULT '',
  content text NOT NULL DEFAULT '',
  kind text NOT NULL DEFAULT 'text',
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  admin_read_at timestamptz,
  client_read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_briefs_client_id ON public.briefs(client_id);
CREATE INDEX IF NOT EXISTS idx_briefs_status ON public.briefs(status);
CREATE INDEX IF NOT EXISTS idx_briefs_created_at_desc ON public.briefs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_brief_id ON public.messages(brief_id);
CREATE INDEX IF NOT EXISTS idx_messages_created_at_asc ON public.messages(brief_id, created_at ASC);

-- Enable RLS on briefs and messages
ALTER TABLE public.briefs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

-- 3. RLS Policies for briefs
DROP POLICY IF EXISTS "briefs_select_policy" ON public.briefs;
CREATE POLICY "briefs_select_policy"
  ON public.briefs
  FOR SELECT
  TO authenticated
  USING (client_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "briefs_insert_policy" ON public.briefs;
CREATE POLICY "briefs_insert_policy"
  ON public.briefs
  FOR INSERT
  TO authenticated
  WITH CHECK (client_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "briefs_update_policy" ON public.briefs;
CREATE POLICY "briefs_update_policy"
  ON public.briefs
  FOR UPDATE
  TO authenticated
  USING (client_id = auth.uid() OR public.is_admin())
  WITH CHECK (client_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "briefs_delete_policy" ON public.briefs;
CREATE POLICY "briefs_delete_policy"
  ON public.briefs
  FOR DELETE
  TO authenticated
  USING (public.is_admin());

-- 4. RLS Policies for messages (chat)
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

DROP POLICY IF EXISTS "messages_insert_policy" ON public.messages;
CREATE POLICY "messages_insert_policy"
  ON public.messages
  FOR INSERT
  TO authenticated
  WITH CHECK (
    sender_id = auth.uid()
    AND (
      public.is_admin()
      OR EXISTS (
        SELECT 1 FROM public.briefs b
        WHERE b.id = messages.brief_id
          AND b.client_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "messages_update_policy" ON public.messages;
CREATE POLICY "messages_update_policy"
  ON public.messages
  FOR UPDATE
  TO authenticated
  USING (public.is_admin() OR sender_id = auth.uid())
  WITH CHECK (public.is_admin() OR sender_id = auth.uid());

DROP POLICY IF EXISTS "messages_delete_policy" ON public.messages;
CREATE POLICY "messages_delete_policy"
  ON public.messages
  FOR DELETE
  TO authenticated
  USING (public.is_admin());

-- 5. Grant table permissions to authenticated and service_role
GRANT SELECT, INSERT, UPDATE, DELETE ON public.briefs TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.messages TO authenticated, service_role;

-- 6. Configure Realtime Publication for briefs, messages, notifications
ALTER TABLE public.briefs REPLICA IDENTITY FULL;
ALTER TABLE public.messages REPLICA IDENTITY FULL;
ALTER TABLE public.notifications REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'briefs'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.briefs;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.messages;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'notifications'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
  END IF;
END $$;
