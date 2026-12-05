-- Remove exact duplicate, non-constraint indexes after verifying equivalent
-- indexes with higher observed usage remain in place.
DROP INDEX IF EXISTS public.briefs_client_id_idx;
DROP INDEX IF EXISTS public.briefs_created_at_idx;
DROP INDEX IF EXISTS public.briefs_status_idx;
DROP INDEX IF EXISTS public.messages_brief_created_idx;
