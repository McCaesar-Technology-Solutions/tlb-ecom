-- =========================================================
-- CP66 — Customer quote decline + accept-with-order conversion
-- Forward-only. service_role executes via TanStack server functions.
-- =========================================================

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS source_quote_id UUID REFERENCES public.quotes (id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS orders_source_quote_id_key
  ON public.orders (source_quote_id)
  WHERE source_quote_id IS NOT NULL;

COMMENT ON COLUMN public.orders.source_quote_id IS
  'When set, this pending order was created atomically from customer quote acceptance.';

CREATE OR REPLACE FUNCTION public.decline_quote(p_quote_id UUID)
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

  SELECT id, reference, status, pricing_released
  INTO _quote
  FROM public.quotes
  WHERE id = p_quote_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quote not found';
  END IF;

  IF _quote.status = 'declined' THEN
    RETURN jsonb_build_object(
      'quote_id', _quote.id,
      'reference', _quote.reference,
      'status', _quote.status,
      'replayed', true
    );
  END IF;

  IF _quote.status IS DISTINCT FROM 'quoted' THEN
    RAISE EXCEPTION 'Quote cannot be declined';
  END IF;

  IF NOT COALESCE(_quote.pricing_released, false) THEN
    RAISE EXCEPTION 'Quote cannot be declined';
  END IF;

  UPDATE public.quotes
  SET status = 'declined'
  WHERE id = p_quote_id
    AND status = 'quoted';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quote cannot be declined';
  END IF;

  RETURN jsonb_build_object(
    'quote_id', _quote.id,
    'reference', _quote.reference,
    'status', 'declined',
    'replayed', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.accept_quote(p_quote_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _quote RECORD;
  _order_id UUID;
  _order_reference TEXT;
  _line RECORD;
  _running NUMERIC(12,2) := 0;
  _line_total NUMERIC(12,2);
BEGIN
  IF p_quote_id IS NULL THEN
    RAISE EXCEPTION 'Quote not found';
  END IF;

  SELECT
    id,
    reference,
    status,
    user_id,
    pricing_released,
    contact_name,
    contact_email,
    contact_phone,
    institution
  INTO _quote
  FROM public.quotes
  WHERE id = p_quote_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quote not found';
  END IF;

  IF _quote.status = 'accepted' THEN
    SELECT id, reference
    INTO _order_id, _order_reference
    FROM public.orders
    WHERE source_quote_id = p_quote_id;

    IF _order_id IS NULL THEN
      RAISE EXCEPTION 'Quote cannot be accepted';
    END IF;

    RETURN jsonb_build_object(
      'quote_id', _quote.id,
      'reference', _quote.reference,
      'status', _quote.status,
      'order_id', _order_id,
      'order_reference', _order_reference,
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
      AND (qi.quoted_price IS NULL OR qi.quoted_price < 0)
  ) THEN
    RAISE EXCEPTION 'Quote cannot be accepted';
  END IF;

  _order_reference := 'TLB-' || to_char(now(), 'YYYYMMDD') || '-' ||
    upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));

  INSERT INTO public.orders (
    user_id,
    reference,
    status,
    shipping_name,
    shipping_email,
    shipping_phone,
    institution,
    source_quote_id,
    subtotal,
    total
  ) VALUES (
    _quote.user_id,
    _order_reference,
    'pending',
    _quote.contact_name,
    _quote.contact_email,
    _quote.contact_phone,
    _quote.institution,
    p_quote_id,
    0,
    0
  )
  RETURNING id INTO _order_id;

  FOR _line IN
    SELECT product_id, product_name, quantity, quoted_price
    FROM public.quote_items
    WHERE quote_id = p_quote_id
  LOOP
    _line_total := _line.quoted_price * _line.quantity;
    _running := _running + _line_total;

    INSERT INTO public.order_items (order_id, product_id, product_name, unit_price, quantity, line_total)
    VALUES (
      _order_id,
      _line.product_id,
      _line.product_name,
      _line.quoted_price,
      _line.quantity,
      _line_total
    );
  END LOOP;

  UPDATE public.orders
  SET subtotal = _running, total = _running
  WHERE id = _order_id;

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
    'order_id', _order_id,
    'order_reference', _order_reference,
    'replayed', false
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.decline_quote(uuid)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.decline_quote(uuid)
  TO service_role;

REVOKE EXECUTE ON FUNCTION public.accept_quote(uuid)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.accept_quote(uuid)
  TO service_role;