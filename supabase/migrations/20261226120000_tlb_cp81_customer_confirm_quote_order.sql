-- =========================================================
-- CP81 — Customer-confirmed quotation-to-order conversion
--
-- Quotation acceptance records customer agreement only.
-- An order is created only by confirm_accepted_quote_order.
-- Direct cart checkout cannot create new orders.
-- Forward-only. Do not apply to hosted production from Stage B.
-- =========================================================

ALTER TABLE public.quotes
  ADD COLUMN IF NOT EXISTS pricing_released BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS source_quote_id UUID REFERENCES public.quotes (id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS orders_source_quote_id_key
  ON public.orders (source_quote_id)
  WHERE source_quote_id IS NOT NULL;

ALTER TABLE public.commerce_submissions
  DROP CONSTRAINT IF EXISTS commerce_submissions_operation_check;

ALTER TABLE public.commerce_submissions
  ADD CONSTRAINT commerce_submissions_operation_check
  CHECK (operation IN ('order', 'quote', 'quote_order'));

ALTER TABLE public.commerce_submissions
  DROP CONSTRAINT IF EXISTS commerce_submissions_operation_target;

ALTER TABLE public.commerce_submissions
  ADD CONSTRAINT commerce_submissions_operation_target CHECK (
    (operation = 'order' AND quote_id IS NULL)
    OR (operation = 'quote' AND order_id IS NULL)
    OR (operation = 'quote_order')
  );

-- Acceptance is informational. It must never insert an order or touch stock.
CREATE OR REPLACE FUNCTION public.accept_quote(p_quote_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _quote RECORD;
BEGIN
  IF p_quote_id IS NULL THEN
    RAISE EXCEPTION 'Quote not found';
  END IF;

  SELECT id, reference, status, user_id, pricing_released
  INTO _quote
  FROM public.quotes
  WHERE id = p_quote_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quote not found';
  END IF;

  IF _quote.status = 'accepted' THEN
    RETURN jsonb_build_object(
      'quote_id', _quote.id,
      'reference', _quote.reference,
      'status', _quote.status,
      'replayed', true
    );
  END IF;

  IF _quote.status IS DISTINCT FROM 'quoted' THEN
    RAISE EXCEPTION 'Quote cannot be accepted';
  END IF;

  IF NOT COALESCE(_quote.pricing_released, false) THEN
    RAISE EXCEPTION 'Quote cannot be accepted';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.quote_items qi WHERE qi.quote_id = p_quote_id) THEN
    RAISE EXCEPTION 'Quote cannot be accepted';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.quote_items qi
    WHERE qi.quote_id = p_quote_id
      AND (qi.quoted_price IS NULL OR qi.quoted_price < 0 OR qi.quantity IS NULL OR qi.quantity <= 0)
  ) THEN
    RAISE EXCEPTION 'Quote cannot be accepted';
  END IF;

  UPDATE public.quotes
  SET status = 'accepted'
  WHERE id = p_quote_id
    AND status = 'quoted';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quote cannot be accepted';
  END IF;

  RETURN jsonb_build_object(
    'quote_id', _quote.id,
    'reference', _quote.reference,
    'status', 'accepted',
    'replayed', false
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.accept_quote(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_quote(uuid)
  TO service_role;

-- Accepted quotation lines are the customer's confirmation snapshot.
CREATE OR REPLACE FUNCTION public.prevent_accepted_quote_item_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  _quote_id UUID;
  _status public.quote_status;
BEGIN
  _quote_id := COALESCE(NEW.quote_id, OLD.quote_id);

  SELECT status
  INTO _status
  FROM public.quotes
  WHERE id = _quote_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quote not found';
  END IF;

  IF _status IN ('accepted', 'declined') THEN
    RAISE EXCEPTION 'Accepted quotation items cannot be changed';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS prevent_accepted_quote_item_change ON public.quote_items;
CREATE TRIGGER prevent_accepted_quote_item_change
  BEFORE INSERT OR UPDATE OR DELETE ON public.quote_items
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_accepted_quote_item_change();

-- Direct cart checkout remains callable for historical nonce replay only.
CREATE OR REPLACE FUNCTION public.create_order_with_items(
  p_user_id UUID,
  p_institution TEXT,
  p_shipping_name TEXT,
  p_shipping_email TEXT,
  p_shipping_phone TEXT,
  p_shipping_address TEXT,
  p_shipping_city TEXT,
  p_items JSONB,
  p_submission_nonce UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _claim RECORD;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  IF p_submission_nonce IS NULL THEN
    RAISE EXCEPTION 'Invalid submission nonce';
  END IF;

  SELECT id, user_id, operation, order_id
  INTO _claim
  FROM public.commerce_submissions
  WHERE nonce = p_submission_nonce
  FOR UPDATE;

  IF FOUND
     AND _claim.user_id IS NOT DISTINCT FROM p_user_id
     AND _claim.operation = 'order'
     AND _claim.order_id IS NOT NULL THEN
    RETURN _claim.order_id;
  END IF;

  RAISE EXCEPTION 'Direct checkout is disabled. Confirm an accepted quotation to create an order.';
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_order_with_items(
  uuid, text, text, text, text, text, text, jsonb, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_order_with_items(
  uuid, text, text, text, text, text, text, jsonb, uuid
) TO service_role;

CREATE OR REPLACE FUNCTION public.confirm_accepted_quote_order(
  p_user_id UUID,
  p_quote_id UUID,
  p_shipping_name TEXT,
  p_shipping_email TEXT,
  p_shipping_phone TEXT,
  p_shipping_address TEXT,
  p_shipping_city TEXT,
  p_shipping_region TEXT,
  p_shipping_instructions TEXT,
  p_submission_nonce UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _quote RECORD;
  _existing RECORD;
  _claim RECORD;
  _order_id UUID;
  _reference TEXT;
  _line RECORD;
  _product RECORD;
  _line_total NUMERIC(12,2);
  _running NUMERIC(12,2) := 0;
  _name TEXT;
  _email TEXT;
  _phone TEXT;
  _address TEXT;
  _city TEXT;
  _region TEXT;
  _instructions TEXT;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  IF p_quote_id IS NULL THEN
    RAISE EXCEPTION 'Quote not found';
  END IF;

  IF p_submission_nonce IS NULL THEN
    RAISE EXCEPTION 'Invalid submission nonce';
  END IF;

  _name := NULLIF(btrim(COALESCE(p_shipping_name, '')), '');
  _email := NULLIF(btrim(COALESCE(p_shipping_email, '')), '');
  _phone := NULLIF(btrim(COALESCE(p_shipping_phone, '')), '');
  _address := NULLIF(btrim(COALESCE(p_shipping_address, '')), '');
  _city := NULLIF(btrim(COALESCE(p_shipping_city, '')), '');
  _region := NULLIF(btrim(COALESCE(p_shipping_region, '')), '');
  _instructions := NULLIF(btrim(COALESCE(p_shipping_instructions, '')), '');

  IF _name IS NULL OR char_length(_name) > 200 THEN
    RAISE EXCEPTION 'Invalid recipient name';
  END IF;
  IF _email IS NULL OR position('@' IN _email) = 0 OR char_length(_email) > 200 THEN
    RAISE EXCEPTION 'Invalid email';
  END IF;
  IF _phone IS NULL OR char_length(_phone) < 7 OR char_length(_phone) > 40 THEN
    RAISE EXCEPTION 'Invalid phone';
  END IF;
  IF _address IS NULL OR char_length(_address) < 5 OR char_length(_address) > 500 THEN
    RAISE EXCEPTION 'Invalid delivery address';
  END IF;
  IF _city IS NULL OR char_length(_city) > 120 THEN
    RAISE EXCEPTION 'Invalid city';
  END IF;
  IF _region IS NULL OR char_length(_region) > 80 THEN
    RAISE EXCEPTION 'Invalid region';
  END IF;
  IF _instructions IS NOT NULL AND char_length(_instructions) > 500 THEN
    RAISE EXCEPTION 'Invalid delivery instructions';
  END IF;

  BEGIN
    INSERT INTO public.commerce_submissions (user_id, operation, nonce, quote_id)
    VALUES (p_user_id, 'quote_order', p_submission_nonce, p_quote_id);
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  SELECT id, user_id, operation, order_id, quote_id
  INTO _claim
  FROM public.commerce_submissions
  WHERE nonce = p_submission_nonce
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid submission nonce';
  END IF;

  IF _claim.user_id IS DISTINCT FROM p_user_id
     OR _claim.operation IS DISTINCT FROM 'quote_order'
     OR _claim.quote_id IS DISTINCT FROM p_quote_id THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  SELECT
    id, reference, status, user_id, pricing_released,
    contact_name, contact_email, contact_phone, institution
  INTO _quote
  FROM public.quotes
  WHERE id = p_quote_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quote not found';
  END IF;

  IF _quote.user_id IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  SELECT id, reference, user_id
  INTO _existing
  FROM public.orders
  WHERE source_quote_id = p_quote_id
  FOR UPDATE;

  IF FOUND THEN
    IF _existing.user_id IS DISTINCT FROM p_user_id THEN
      RAISE EXCEPTION 'Unauthorized';
    END IF;

    UPDATE public.commerce_submissions
    SET order_id = _existing.id, quote_id = p_quote_id
    WHERE id = _claim.id;

    RETURN jsonb_build_object(
      'order_id', _existing.id,
      'order_reference', _existing.reference,
      'quote_id', _quote.id,
      'quote_reference', _quote.reference,
      'replayed', true
    );
  END IF;

  IF _claim.order_id IS NOT NULL THEN
    SELECT id, reference, user_id
    INTO _existing
    FROM public.orders
    WHERE id = _claim.order_id;

    IF NOT FOUND OR _existing.user_id IS DISTINCT FROM p_user_id THEN
      RAISE EXCEPTION 'Unauthorized';
    END IF;

    RETURN jsonb_build_object(
      'order_id', _existing.id,
      'order_reference', _existing.reference,
      'quote_id', _quote.id,
      'quote_reference', _quote.reference,
      'replayed', true
    );
  END IF;

  IF _quote.status IS DISTINCT FROM 'accepted' THEN
    RAISE EXCEPTION 'Quote has not been accepted';
  END IF;

  IF NOT COALESCE(_quote.pricing_released, false) THEN
    RAISE EXCEPTION 'Quote has not been issued';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.quote_items qi WHERE qi.quote_id = p_quote_id) THEN
    RAISE EXCEPTION 'Quote has no items';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.quote_items qi
    WHERE qi.quote_id = p_quote_id
      AND (
        qi.product_id IS NULL
        OR qi.quoted_price IS NULL
        OR qi.quoted_price < 0
        OR qi.quantity IS NULL
        OR qi.quantity <= 0
      )
  ) THEN
    RAISE EXCEPTION 'Quote prices are incomplete';
  END IF;

  -- Lock products in a stable order before checking stock.
  PERFORM 1
  FROM public.products p
  WHERE p.id IN (
    SELECT qi.product_id::text
    FROM public.quote_items qi
    WHERE qi.quote_id = p_quote_id
  )
  ORDER BY p.id
  FOR UPDATE;

  _reference := 'TLB-' || to_char(now(), 'YYYYMMDD') || '-' ||
    upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));

  INSERT INTO public.orders (
    user_id, reference, status, shipping_name, shipping_email, shipping_phone,
    shipping_address, shipping_city, shipping_region, shipping_instructions,
    institution, source_quote_id, subtotal, total, delivery_address_submitted_at
  ) VALUES (
    p_user_id, _reference, 'pending', _name, _email, _phone,
    _address, _city, _region, _instructions,
    _quote.institution, p_quote_id, 0, 0, now()
  )
  RETURNING id INTO _order_id;

  FOR _line IN
    SELECT product_id, product_name, quantity, quoted_price
    FROM public.quote_items
    WHERE quote_id = p_quote_id
    ORDER BY product_id::text, id
  LOOP
    SELECT id, name, stock_quantity, is_active, deleted_at
    INTO _product
    FROM public.products
    WHERE id = _line.product_id::text
    FOR UPDATE;

    IF _product.id IS NULL THEN
      RAISE EXCEPTION 'Product not found';
    END IF;

    IF _product.is_active IS NOT TRUE OR _product.deleted_at IS NOT NULL THEN
      RAISE EXCEPTION 'Product is not available';
    END IF;

    IF _product.stock_quantity < _line.quantity THEN
      RAISE EXCEPTION 'Insufficient stock for %: have %, need %',
        _product.name, _product.stock_quantity, _line.quantity;
    END IF;

    _line_total := _line.quoted_price * _line.quantity;
    _running := _running + _line_total;

    INSERT INTO public.order_items (
      order_id, product_id, product_name, unit_price, quantity, line_total
    ) VALUES (
      _order_id, _line.product_id, _line.product_name, _line.quoted_price, _line.quantity, _line_total
    );

    PERFORM public.decrement_stock(_product.id, _line.quantity, _order_id);
  END LOOP;

  UPDATE public.orders
  SET subtotal = _running, total = _running
  WHERE id = _order_id;

  INSERT INTO public.order_fulfillment_events (
    order_id, event_kind, from_status, to_status, actor_user_id, actor_kind, note
  ) VALUES (
    _order_id, 'address_submitted', 'pending', 'pending', p_user_id, 'customer',
    'Delivery address submitted'
  );

  UPDATE public.commerce_submissions
  SET order_id = _order_id, quote_id = p_quote_id
  WHERE id = _claim.id;

  RETURN jsonb_build_object(
    'order_id', _order_id,
    'order_reference', _reference,
    'quote_id', _quote.id,
    'quote_reference', _quote.reference,
    'replayed', false
  );
EXCEPTION
  WHEN unique_violation THEN
    SELECT id, reference, user_id
    INTO _existing
    FROM public.orders
    WHERE source_quote_id = p_quote_id;

    IF FOUND AND _existing.user_id IS NOT DISTINCT FROM p_user_id THEN
      RETURN jsonb_build_object(
        'order_id', _existing.id,
        'order_reference', _existing.reference,
        'quote_id', p_quote_id,
        'replayed', true
      );
    END IF;
    RAISE;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.confirm_accepted_quote_order(
  uuid, uuid, text, text, text, text, text, text, text, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_accepted_quote_order(
  uuid, uuid, text, text, text, text, text, text, text, uuid
) TO service_role;
