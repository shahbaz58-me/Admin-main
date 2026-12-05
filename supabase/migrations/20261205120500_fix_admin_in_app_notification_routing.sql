-- Align the database's single-writer notification events with the Admin Panel's
-- in-app NotificationItem contract. Keep the Client Panel's admin-to-client
-- notification type values unchanged.

CREATE OR REPLACE FUNCTION public.route_order_event_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $function$
DECLARE
  v_client_id uuid;
  v_order_number text;
  v_admin_rec record;
  v_title text;
  v_body text;
  v_notification_type text;
BEGIN
  SELECT client_id, order_number
  INTO v_client_id, v_order_number
  FROM public.briefs
  WHERE id = NEW.brief_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF NEW.actor_role = 'client' THEN
    v_notification_type := CASE NEW.action
      WHEN 'brief_submitted' THEN 'new_brief'
      WHEN 'revision_request' THEN 'revision_requested'
      WHEN 'revision_requested' THEN 'revision_requested'
      WHEN 'delivery_accepted' THEN 'order_completed'
      WHEN 'payment_made' THEN 'payment_made'
      WHEN 'payment_confirmed' THEN 'payment_made'
      ELSE NULL
    END;

    -- Chat messages are routed from public.messages, not order_events.
    -- Ignore informational edits and unsupported event types in the Admin Center.
    IF v_notification_type IS NULL THEN
      RETURN NEW;
    END IF;

    v_title := CASE v_notification_type
      WHEN 'new_brief' THEN 'New brief submitted: ' || COALESCE(v_order_number, 'New Order')
      WHEN 'revision_requested' THEN 'Revision requested: ' || COALESCE(v_order_number, 'Order Update')
      WHEN 'order_completed' THEN 'Delivery accepted: ' || COALESCE(v_order_number, 'Order Update')
      WHEN 'payment_made' THEN 'Payment confirmation submitted: ' || COALESCE(v_order_number, 'Order Update')
      ELSE COALESCE(v_order_number, 'Order Update')
    END;

    v_body := LEFT(
      COALESCE(
        NULLIF(BTRIM(NEW.details->>'body'), ''),
        CASE v_notification_type
          WHEN 'new_brief' THEN 'A client submitted a new project brief.'
          WHEN 'revision_requested' THEN 'A client requested changes to the delivered artwork.'
          WHEN 'order_completed' THEN 'A client accepted the final deliverables.'
          WHEN 'payment_made' THEN 'A client submitted a payment confirmation.'
          ELSE 'A client updated the order.'
        END
      ),
      500
    );

    FOR v_admin_rec IN
      SELECT user_id
      FROM public.admins
      WHERE is_active IS TRUE
    LOOP
      IF NEW.actor_id IS DISTINCT FROM v_admin_rec.user_id
         AND NOT EXISTS (
           SELECT 1
           FROM public.notifications n
           WHERE n.recipient_id = v_admin_rec.user_id
             AND n.brief_id = NEW.brief_id
             AND n.type = v_notification_type
             AND n.created_at >= NEW.created_at - INTERVAL '5 seconds'
             AND n.created_at <= NEW.created_at + INTERVAL '5 seconds'
         )
      THEN
        INSERT INTO public.notifications (
          recipient_id, brief_id, type, title, body, created_at
        )
        VALUES (
          v_admin_rec.user_id,
          NEW.brief_id,
          v_notification_type,
          LEFT(v_title, 180),
          v_body,
          NEW.created_at
        );
      END IF;
    END LOOP;

  ELSIF NEW.actor_role = 'admin' THEN
    -- Preserve the existing Client Panel notification event contract.
    IF v_client_id IS NOT NULL AND NEW.actor_id IS DISTINCT FROM v_client_id THEN
      v_title := CASE NEW.action
        WHEN 'proof_uploaded' THEN 'Proof Ready for Your Review'
        WHEN 'deliverable_uploaded' THEN 'Print Deliverable Ready'
        WHEN 'payment_verified' THEN 'Payment Verified'
        ELSE 'Studio Update'
      END;

      v_body := COALESCE(NEW.details->>'body', 'Press Ready Art updated your order.');

      INSERT INTO public.notifications (
        recipient_id, brief_id, type, title, body, created_at
      )
      VALUES (
        v_client_id,
        NEW.brief_id,
        NEW.action,
        v_title,
        LEFT(v_body, 500),
        NEW.created_at
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.route_chat_message_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $function$
DECLARE
  v_client_id uuid;
  v_order_number text;
  v_brief_created_at timestamptz;
  v_admin_rec record;
  v_preview text;
  v_body text;
  v_title text;
BEGIN
  SELECT client_id, order_number, created_at
  INTO v_client_id, v_order_number, v_brief_created_at
  FROM public.briefs
  WHERE id = NEW.brief_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  v_preview := LEFT(
    COALESCE(NULLIF(BTRIM(NEW.content), ''), 'Sent an attachment.'),
    140
  );

  IF NEW.sender_role = 'client' THEN
    -- The Client Panel posts the brief description as the first chat row during
    -- brief creation. The separate brief_submitted event handles that alert.
    -- Only subsequent ordinary chat messages generate a message notification.
    IF COALESCE(NEW.kind, 'message') <> 'message'
       OR (
         NEW.created_at <= v_brief_created_at + INTERVAL '2 minutes'
         AND NOT EXISTS (
           SELECT 1
           FROM public.messages previous_message
           WHERE previous_message.brief_id = NEW.brief_id
             AND previous_message.id <> NEW.id
         )
       )
    THEN
      RETURN NEW;
    END IF;

    v_title := 'New client message: ' || COALESCE(v_order_number, 'Order Update');
    v_body := LEFT(
      COALESCE(NULLIF(BTRIM(NEW.sender_name), ''), 'Client') || ': ' || v_preview,
      500
    );

    FOR v_admin_rec IN
      SELECT user_id
      FROM public.admins
      WHERE is_active IS TRUE
    LOOP
      IF NEW.sender_id IS DISTINCT FROM v_admin_rec.user_id
         AND NOT EXISTS (
           SELECT 1
           FROM public.notifications n
           WHERE n.recipient_id = v_admin_rec.user_id
             AND n.brief_id = NEW.brief_id
             AND n.type = 'message'
             AND n.body = v_body
             AND n.created_at >= NEW.created_at - INTERVAL '5 seconds'
             AND n.created_at <= NEW.created_at + INTERVAL '5 seconds'
         )
      THEN
        -- Keep the shared table's legacy 'message' value for Client Panel
        -- compatibility; the Admin Panel normalizes it to 'new_message'.
        INSERT INTO public.notifications (
          recipient_id, brief_id, type, title, body, created_at
        )
        VALUES (
          v_admin_rec.user_id,
          NEW.brief_id,
          'message',
          LEFT(v_title, 180),
          v_body,
          NEW.created_at
        );
      END IF;
    END LOOP;

  ELSIF NEW.sender_role = 'admin' AND v_client_id IS NOT NULL THEN
    -- Preserve the existing Client Panel recipient notification format.
    INSERT INTO public.notifications (
      recipient_id, brief_id, type, title, body, created_at
    )
    VALUES (
      v_client_id,
      NEW.brief_id,
      'message',
      COALESCE(v_order_number, 'Press Ready Art'),
      v_preview,
      NEW.created_at
    );
  END IF;

  RETURN NEW;
END;
$function$;

-- A client payment proof is a separate workflow row and previously had no
-- notification trigger. Notify active admins without exposing file paths or
-- payment references in the notification body.
CREATE OR REPLACE FUNCTION public.route_payment_proof_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $function$
DECLARE
  v_client_id uuid;
  v_client_name text;
  v_order_number text;
  v_admin_rec record;
  v_title text;
  v_body text;
BEGIN
  IF COALESCE(NEW.status, 'pending') <> 'pending' THEN
    RETURN NEW;
  END IF;

  SELECT client_id, client_name, order_number
  INTO v_client_id, v_client_name, v_order_number
  FROM public.briefs
  WHERE id = NEW.brief_id;

  IF NOT FOUND OR NEW.submitted_by IS DISTINCT FROM v_client_id THEN
    RETURN NEW;
  END IF;

  v_title := 'Payment confirmation submitted: ' || COALESCE(v_order_number, 'Order Update');
  v_body := LEFT(
    COALESCE(NULLIF(BTRIM(v_client_name), ''), 'Client') ||
    ' submitted payment proof. Review the payment in the Admin Panel.',
    500
  );

  FOR v_admin_rec IN
    SELECT user_id
    FROM public.admins
    WHERE is_active IS TRUE
  LOOP
    IF NEW.submitted_by IS DISTINCT FROM v_admin_rec.user_id
       AND NOT EXISTS (
         SELECT 1
         FROM public.notifications n
         WHERE n.recipient_id = v_admin_rec.user_id
           AND n.brief_id = NEW.brief_id
           AND n.type = 'payment_made'
           AND n.created_at >= NEW.created_at - INTERVAL '5 seconds'
           AND n.created_at <= NEW.created_at + INTERVAL '5 seconds'
       )
    THEN
      INSERT INTO public.notifications (
        recipient_id, brief_id, type, title, body, created_at
      )
      VALUES (
        v_admin_rec.user_id,
        NEW.brief_id,
        'payment_made',
        LEFT(v_title, 180),
        v_body,
        NEW.created_at
      );
    END IF;
  END LOOP;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_route_payment_proof_notification ON public.payment_proofs;
CREATE TRIGGER trg_route_payment_proof_notification
AFTER INSERT ON public.payment_proofs
FOR EACH ROW
EXECUTE FUNCTION public.route_payment_proof_notification();

NOTIFY pgrst, 'reload schema';
