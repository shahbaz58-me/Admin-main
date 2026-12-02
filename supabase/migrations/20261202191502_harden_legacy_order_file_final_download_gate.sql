-- Keep the legacy private order-files bucket behind the same payment and acceptance
-- gate used by the current deliverables bucket. This prevents an old final-file
-- path from being readable merely because the order status says completed.

DROP POLICY IF EXISTS "clients read own order files by workflow stage" ON storage.objects;

CREATE POLICY "clients read own order files by workflow stage"
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'order-files'
  AND EXISTS (
    SELECT 1
    FROM public.briefs b
    WHERE b.id::text = (storage.foldername(objects.name))[1]
      AND b.client_id = (SELECT auth.uid())
      AND (
        (
          (storage.foldername(objects.name))[2] = 'previews'
          AND b.status IN (
            'Order Delivered',
            'Ready for Review',
            'Revision',
            'Order Completed'
          )
        )
        OR
        (
          (storage.foldername(objects.name))[2] = 'final'
          AND b.status = 'Order Completed'
          AND b.payment_status IN ('verified', 'waived')
          AND (b.payment_status <> 'verified' OR b.payment_verified_at IS NOT NULL)
          AND b.accepted_at IS NOT NULL
          AND b.accepted_by = b.client_id
        )
        OR (storage.foldername(objects.name))[2] = 'client-uploads'
      )
  )
);
