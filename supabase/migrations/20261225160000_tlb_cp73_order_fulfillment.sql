-- =========================================================
-- CP73 — Quotation-originated order fulfillment
-- Forward-only. Does not rewrite historical migrations.
-- Does not restore client ALL grants. Does not touch warehouse tables.
-- Status values remain the established order_status enum:
--   pending → paid (confirmed) → processing → shipped (dispatched)
--   → completed (delivered), plus cancelled.
-- Stock is restored on cancel only when a sale movement exists.
-- =========================================================

BEGIN;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS shipping_region TEXT,
  ADD COLUMN IF NOT EXISTS shipping_instructions TEXT,
  ADD COLUMN IF NOT EXISTS delivery_address_submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancellation_reason TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

COMMENT ON COLUMN public.orders.shipping_region IS
  'Customer delivery region / state captured after quotation acceptance.';
COMMENT ON COLUMN public.orders.shipping_instructions IS
  'Optional delivery instructions for the courier or receiving desk.';
COMMENT ON COLUMN public.orders.delivery_address_submitted_at IS
  'When the customer last submitted a complete delivery address for this order.';
COMMENT ON COLUMN public.orders.cancellation_reason IS
  'Staff-entered reason recorded when the order was cancelled.';
COMMENT ON COLUMN public.orders.cancelled_at IS
  'Timestamp of the successful cancellation transition.';

CREATE TABLE IF NOT EXISTS public.order_fulfillment_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders (id) ON DELETE CASCADE,
  event_kind TEXT NOT NULL,
  from_status public.order_status,
  to_status public.order_status,
  actor_user_id UUID,
  actor_kind TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT order_fulfillment_events_kind_check CHECK (
    event_kind IN (
      'created',
      'address_submitted',
      'address_updated',
      'status_changed',
      'cancelled'
    )
  ),
  CONSTRAINT order_fulfillment_events_actor_kind_check CHECK (
    actor_kind IN ('customer', 'staff', 'system')
  ),
  CONSTRAINT order_fulfillment_events_note_len CHECK (
    note IS NULL OR char_length(note) BETWEEN 1 AND 500
  )
);

COMMENT ON TABLE public.order_fulfillment_events IS
  'Append-only fulfillment timeline for e-commerce orders. Separate from warehouse deliveries.';

CREATE INDEX IF NOT EXISTS order_fulfillment_events_order_created_idx
  ON public.order_fulfillment_events (order_id, created_at ASC);

ALTER TABLE public.order_fulfillment_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.order_fulfillment_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.order_fulfillment_events TO authenticated;
GRANT ALL ON TABLE public.order_fulfillment_events TO service_role;

DROP POLICY IF EXISTS "own order fulfillment events select" ON public.order_fulfillment_events;
CREATE POLICY "own order fulfillment events select"
  ON public.order_fulfillment_events
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.orders o
      WHERE o.id = order_id
        AND o.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "staff read order fulfillment events" ON public.order_fulfillment_events;
CREATE POLICY "staff read order fulfillment events"
  ON public.order_fulfillment_events
  FOR SELECT
  TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin')
    OR public.has_role(auth.uid(), 'staff')
  );

-- Backfill a created event for existing orders so timelines are not empty.
INSERT INTO public.order_fulfillment_events (
  order_id, event_kind, from_status, to_status, actor_kind, note, created_at
)
SELECT
  o.id,
  'created',
  NULL,
  o.status,
  'system',
  'Order recorded',
  o.created_at
FROM public.orders o
WHERE NOT EXISTS (
  SELECT 1
  FROM public.order_fulfillment_events e
  WHERE e.order_id = o.id
    AND e.event_kind = 'created'
);

CREATE OR REPLACE FUNCTION public.order_has_complete_delivery_address(_order public.orders)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT
    NULLIF(btrim(COALESCE(_order.shipping_name, '')), '') IS NOT NULL
    AND NULLIF(btrim(COALESCE(_order.shipping_phone, '')), '') IS NOT NULL
    AND NULLIF(btrim(COALESCE(_order.shipping_address, '')), '') IS NOT NULL
    AND NULLIF(btrim(COALESCE(_order.shipping_city, '')), '') IS NOT NULL
    AND NULLIF(btrim(COALESCE(_order.shipping_region, '')), '') IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION public.orders_record_created_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.order_fulfillment_events (
    order_id, event_kind, from_status, to_status, actor_user_id, actor_kind, note
  ) VALUES (
    NEW.id, 'created', NULL, NEW.status, NEW.user_id, 'system', 'Order recorded'
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS orders_record_created_event ON public.orders;
CREATE TRIGGER orders_record_created_event
  AFTER INSERT ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.orders_record_created_event();

CREATE OR REPLACE FUNCTION public.save_order_delivery_address(
  p_order_id UUID,
  p_user_id UUID,
  p_recipient_name TEXT,
  p_phone TEXT,
  p_address TEXT,
  p_city TEXT,
  p_region TEXT,
  p_instructions TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _order public.orders%ROWTYPE;
  _name TEXT;
  _phone TEXT;
  _address TEXT;
  _city TEXT;
  _region TEXT;
  _instructions TEXT;
  _kind TEXT;
BEGIN
  IF p_order_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'Order not found';
  END IF;
  IF auth.uid() IS NOT NULL AND p_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  SELECT * INTO _order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found';
  END IF;
  IF _order.user_id IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  IF _order.status NOT IN ('pending', 'paid') THEN
    RAISE EXCEPTION 'Delivery address cannot be changed for this order';
  END IF;

  _name := NULLIF(btrim(COALESCE(p_recipient_name, '')), '');
  _phone := NULLIF(btrim(COALESCE(p_phone, '')), '');
  _address := NULLIF(btrim(COALESCE(p_address, '')), '');
  _city := NULLIF(btrim(COALESCE(p_city, '')), '');
  _region := NULLIF(btrim(COALESCE(p_region, '')), '');
  _instructions := NULLIF(btrim(COALESCE(p_instructions, '')), '');

  IF _name IS NULL OR char_length(_name) > 200 THEN
    RAISE EXCEPTION 'Invalid recipient name';
  END IF;
  IF _phone IS NULL OR char_length(_phone) < 7 OR char_length(_phone) > 40 THEN
    RAISE EXCEPTION 'Invalid phone number';
  END IF;
  IF _address IS NULL OR char_length(_address) < 5 OR char_length(_address) > 500 THEN
    RAISE EXCEPTION 'Invalid delivery address';
  END IF;
  IF _city IS NULL OR char_length(_city) > 120 THEN
    RAISE EXCEPTION 'Invalid city or town';
  END IF;
  IF _region IS NULL OR char_length(_region) > 80 THEN
    RAISE EXCEPTION 'Invalid region';
  END IF;
  IF _instructions IS NOT NULL AND char_length(_instructions) > 500 THEN
    RAISE EXCEPTION 'Invalid delivery instructions';
  END IF;

  _kind := CASE
    WHEN _order.delivery_address_submitted_at IS NULL THEN 'address_submitted'
    ELSE 'address_updated'
  END;

  UPDATE public.orders
  SET
    shipping_name = _name,
    shipping_phone = _phone,
    shipping_address = _address,
    shipping_city = _city,
    shipping_region = _region,
    shipping_instructions = _instructions,
    delivery_address_submitted_at = now(),
    updated_at = now()
  WHERE id = p_order_id;

  INSERT INTO public.order_fulfillment_events (
    order_id, event_kind, from_status, to_status, actor_user_id, actor_kind, note
  ) VALUES (
    p_order_id,
    _kind,
    _order.status,
    _order.status,
    p_user_id,
    'customer',
    CASE WHEN _kind = 'address_submitted' THEN 'Delivery address submitted' ELSE 'Delivery address updated' END
  );

  RETURN jsonb_build_object(
    'order_id', p_order_id,
    'reference', _order.reference,
    'status', _order.status,
    'replayed', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.staff_transition_order_status(
  p_order_id UUID,
  p_staff_user_id UUID,
  p_next_status public.order_status
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _order public.orders%ROWTYPE;
  _allowed BOOLEAN := false;
BEGIN
  IF p_order_id IS NULL OR p_staff_user_id IS NULL OR p_next_status IS NULL THEN
    RAISE EXCEPTION 'Order not found';
  END IF;
  IF auth.uid() IS NOT NULL AND p_staff_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  IF NOT (
    public.has_role(p_staff_user_id, 'admin')
    OR public.has_role(p_staff_user_id, 'staff')
  ) THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  IF p_next_status IN ('cancelled', 'payment_failed') THEN
    RAISE EXCEPTION 'Invalid order status transition';
  END IF;

  SELECT * INTO _order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  IF _order.status = p_next_status THEN
    RETURN jsonb_build_object(
      'order_id', _order.id,
      'reference', _order.reference,
      'status', _order.status,
      'user_id', _order.user_id,
      'shipping_email', _order.shipping_email,
      'previous_status', _order.status,
      'replayed', true
    );
  END IF;

  _allowed :=
    (_order.status = 'pending' AND p_next_status IN ('paid', 'processing'))
    OR (_order.status = 'paid' AND p_next_status = 'processing')
    OR (_order.status = 'processing' AND p_next_status = 'shipped')
    OR (_order.status = 'shipped' AND p_next_status = 'completed');

  IF NOT _allowed THEN
    RAISE EXCEPTION 'Invalid order status transition';
  END IF;

  IF _order.status = 'pending'
     AND NOT public.order_has_complete_delivery_address(_order) THEN
    RAISE EXCEPTION 'Delivery address is required before fulfillment';
  END IF;

  UPDATE public.orders
  SET status = p_next_status, updated_at = now()
  WHERE id = p_order_id
    AND status = _order.status;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Could not update order status';
  END IF;

  INSERT INTO public.order_fulfillment_events (
    order_id, event_kind, from_status, to_status, actor_user_id, actor_kind, note
  ) VALUES (
    p_order_id,
    'status_changed',
    _order.status,
    p_next_status,
    p_staff_user_id,
    'staff',
    'Order status updated'
  );

  RETURN jsonb_build_object(
    'order_id', _order.id,
    'reference', _order.reference,
    'status', p_next_status,
    'user_id', _order.user_id,
    'shipping_email', _order.shipping_email,
    'previous_status', _order.status,
    'replayed', false
  );
END;
$$;

DROP FUNCTION IF EXISTS public.cancel_order_and_restore_stock(uuid);

CREATE OR REPLACE FUNCTION public.cancel_order_and_restore_stock(
  p_order_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _order RECORD;
  _item RECORD;
  _product_id TEXT;
  _stock INTEGER;
  _reason TEXT;
  _had_sale BOOLEAN;
  _replayed BOOLEAN := false;
BEGIN
  IF p_order_id IS NULL THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  SELECT id, reference, status, user_id, shipping_email
  INTO _order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  IF _order.status = 'cancelled' THEN
    _replayed := true;
    RETURN jsonb_build_object(
      'order_id', _order.id,
      'reference', _order.reference,
      'status', _order.status,
      'user_id', _order.user_id,
      'shipping_email', _order.shipping_email,
      'replayed', true
    );
  END IF;

  IF _order.status NOT IN ('pending', 'paid', 'processing') THEN
    RAISE EXCEPTION 'Order cannot be cancelled';
  END IF;

  _reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  IF _reason IS NULL OR char_length(_reason) > 500 THEN
    RAISE EXCEPTION 'Cancellation reason is required';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.stock_movements sm
    WHERE sm.reference_id = p_order_id::text
      AND sm.reason = 'sale'
  ) INTO _had_sale;

  IF _had_sale THEN
    FOR _item IN
      SELECT product_id, SUM(quantity)::INTEGER AS quantity
      FROM public.order_items
      WHERE order_id = p_order_id
      GROUP BY product_id
    LOOP
      _product_id := _item.product_id::text;

      SELECT stock_quantity
      INTO _stock
      FROM public.products
      WHERE id = _product_id
      FOR UPDATE;

      IF _stock IS NULL THEN
        RAISE EXCEPTION 'Product % not found', _product_id;
      END IF;

      UPDATE public.products
      SET stock_quantity = stock_quantity + _item.quantity
      WHERE id = _product_id;

      INSERT INTO public.stock_movements (
        product_id, change_qty, reason, reference_id, note
      ) VALUES (
        _product_id, _item.quantity, 'return', p_order_id::text, 'order_cancel'
      );
    END LOOP;
  END IF;

  UPDATE public.orders
  SET
    status = 'cancelled',
    cancellation_reason = _reason,
    cancelled_at = now(),
    updated_at = now()
  WHERE id = p_order_id;

  INSERT INTO public.order_fulfillment_events (
    order_id, event_kind, from_status, to_status, actor_kind, note
  ) VALUES (
    p_order_id, 'cancelled', _order.status, 'cancelled', 'staff', _reason
  );

  RETURN jsonb_build_object(
    'order_id', _order.id,
    'reference', _order.reference,
    'status', 'cancelled',
    'user_id', _order.user_id,
    'shipping_email', _order.shipping_email,
    'replayed', false
  );
END;
$$;

ALTER TABLE public.customer_notifications
  DROP CONSTRAINT IF EXISTS customer_notifications_event_type_check;

ALTER TABLE public.customer_notifications
  ADD CONSTRAINT customer_notifications_event_type_check CHECK (
    event_type IN (
      'order.created',
      'order.confirmed',
      'order.shipped',
      'order.delivered',
      'order.cancelled',
      'order.payment_failed',
      'quote.submitted',
      'quote.quoted',
      'quote.declined',
      'profile.approved',
      'profile.rejected'
    )
  );

REVOKE ALL ON FUNCTION public.order_has_complete_delivery_address(public.orders)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_order_delivery_address(uuid, uuid, text, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.staff_transition_order_status(uuid, uuid, public.order_status)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_order_and_restore_stock(uuid, text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.save_order_delivery_address(uuid, uuid, text, text, text, text, text, text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.staff_transition_order_status(uuid, uuid, public.order_status)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_order_and_restore_stock(uuid, text)
  TO service_role;

-- Keep customer writes off the orders table. Address and status mutations
-- go through the service-role RPCs above.
REVOKE ALL ON TABLE public.orders FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.orders TO authenticated;
GRANT ALL ON TABLE public.orders TO service_role;

COMMIT;
