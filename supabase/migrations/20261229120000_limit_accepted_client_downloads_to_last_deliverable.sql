-- ==============================================================================
-- Restrict accepted client deliverable downloads to ONLY the last delivered file
-- (most recent non-preview deliverable per brief), rather than all historical
-- delivered files across earlier deliveries or revisions.
-- ==============================================================================

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'deliverables'
  ) THEN
    EXECUTE 'DROP POLICY IF EXISTS deliverables_client_latest_only_restrictive ON public.deliverables';
    EXECUTE $policy$
      CREATE POLICY deliverables_client_latest_only_restrictive
        ON public.deliverables
        AS RESTRICTIVE
        FOR SELECT
        TO authenticated
        USING (
          public.is_admin()
          OR is_preview = true
          OR id = (
            SELECT d_latest.id
            FROM public.deliverables d_latest
            WHERE d_latest.brief_id = deliverables.brief_id
              AND d_latest.is_preview = false
            ORDER BY d_latest.version DESC, d_latest.created_at DESC, d_latest.id DESC
            LIMIT 1
          )
        )
    $policy$;
  END IF;
END
$$;
