-- CP62: forward-only customer pricing boundary. Apply only after reviewing
-- the effective remote grants and dependent applications; never blanket db push.
BEGIN;

-- The existing RLS policies remain in place. Column grants apply to every
-- JWT using anon/authenticated (including staff); staff prices are obtained
-- through authenticated, role-checked service-role server functions instead.
-- Explicitly remove historical column grants as well as table SELECT grants.
DO $$
DECLARE
  _table text;
  _columns text;
BEGIN
  FOREACH _table IN ARRAY ARRAY['products', 'quotes', 'quote_items', 'orders', 'order_items'] LOOP
    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum)
      INTO _columns
      FROM pg_attribute
      WHERE attrelid = format('public.%I', _table)::regclass
        AND attnum > 0 AND NOT attisdropped;
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', _table);
    EXECUTE format('REVOKE ALL (%s) ON TABLE public.%I FROM PUBLIC, anon, authenticated', _columns, _table);
  END LOOP;
END $$;

-- Keep the existing active/non-deleted catalogue row policy and category FK.
-- SELECT, ORDER BY, WHERE and embedded joins cannot reference ungranted columns.
GRANT SELECT (id, slug, name, description, category_id, unit_label, sku,
  image_url, stock_quantity, low_stock_threshold, is_active, deleted_at, created_at)
  ON public.products TO anon, authenticated;
-- Reaffirm the existing trusted role's privileges required by the server
-- catalogue and quotation management handlers (not just their read paths).
GRANT ALL ON public.products, public.quotes, public.quote_items TO service_role;

-- Reaffirm CP34's existing read-only customer order boundary, including
-- removal of stray column-level INSERT/UPDATE grants. Existing order RLS
-- and staff order operations are unchanged.
GRANT SELECT ON public.orders, public.order_items TO authenticated;
GRANT ALL ON public.orders, public.order_items TO service_role;

-- Before trusting historical event evidence, reject drift in the existing
-- role/notification/outbox boundaries. Do not change shared application ACLs.
-- MEMBER deliberately includes NOINHERIT memberships: treat a role that the
-- client may be able to assume as untrusted as well as inherited privileges.
DO $$
DECLARE _role name; _table text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role'
    AND (rolbypassrls OR rolsuper)) THEN
    RAISE EXCEPTION 'CP62 requires service_role to bypass RLS for trusted server reads';
  END IF;

  FOR _role IN SELECT rolname FROM pg_roles
    WHERE rolname IN ('anon','authenticated')
       OR pg_has_role('anon', oid, 'MEMBER')
       OR pg_has_role('authenticated', oid, 'MEMBER')
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = _role AND (rolsuper OR rolbypassrls)) THEN
      RAISE EXCEPTION 'CP62 client has access to elevated role %', _role;
    END IF;
    FOREACH _table IN ARRAY ARRAY['user_roles','customer_notifications','transactional_email_outbox','commerce_submissions'] LOOP
      IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = format('public.%I', _table)::regclass) THEN
        RAISE EXCEPTION 'CP62 requires RLS on %', _table;
      END IF;
      IF has_any_column_privilege(_role, format('public.%I', _table), 'INSERT')
        OR has_any_column_privilege(_role, format('public.%I', _table), 'UPDATE')
        OR has_table_privilege(_role, format('public.%I', _table), 'DELETE')
        OR has_table_privilege(_role, format('public.%I', _table), 'TRUNCATE')
        OR has_table_privilege(_role, format('public.%I', _table), 'TRIGGER')
        OR has_any_column_privilege(_role, format('public.%I', _table), 'REFERENCES') THEN
        RAISE EXCEPTION 'CP62 unexpected role or release-evidence write privilege: % for %', _table, _role;
      END IF;
      IF _table IN ('transactional_email_outbox','commerce_submissions')
        AND has_any_column_privilege(_role, format('public.%I', _table), 'SELECT') THEN
        RAISE EXCEPTION 'CP62 unexpected internal metadata read privilege: % for %', _table, _role;
      END IF;
    END LOOP;
  END LOOP;
END $$;

-- A small visibility marker, NOT a formal issuance workflow or a commercial
-- terms lock. Existing `quoted` is the legacy release boundary. Remember that
-- it was reached even after a subsequent decline; an unissued rejection must
-- never reveal draft prices. No fabricated historical issuance timestamps.
ALTER TABLE public.quotes ADD COLUMN pricing_released boolean NOT NULL DEFAULT false;
-- Do not rewrite historical quote timestamps just for this metadata backfill.
-- Preserve the exact enable mode of the known existing timestamp trigger.
DO $$
DECLARE _mode "char";
BEGIN
  SELECT tgenabled INTO _mode FROM pg_trigger
    WHERE tgrelid = 'public.quotes'::regclass AND tgname = 'quotes_updated_at';
  IF _mode IS NOT NULL AND _mode <> 'D' THEN
    ALTER TABLE public.quotes DISABLE TRIGGER quotes_updated_at;
  END IF;
  UPDATE public.quotes q SET pricing_released = true
  WHERE q.status IN ('quoted', 'accepted')
   OR (q.status = 'declined' AND (
     EXISTS (SELECT 1 FROM public.customer_notifications n
       WHERE n.user_id = q.user_id AND n.target_type = 'quote'
         AND n.target_id = q.id::text AND n.event_type = 'quote.quoted'
         AND n.event_key = 'quote.status:' || q.id::text || ':quoted')
     OR EXISTS (SELECT 1 FROM public.transactional_email_outbox e
       WHERE e.entity_type = 'quote' AND e.entity_id = q.id::text
         AND e.event_type = 'quote.quoted'
         AND e.event_key = 'quote.status:' || q.id::text || ':quoted')
   ));
  IF _mode = 'O' THEN
    ALTER TABLE public.quotes ENABLE TRIGGER quotes_updated_at;
  ELSIF _mode = 'R' THEN
    ALTER TABLE public.quotes ENABLE REPLICA TRIGGER quotes_updated_at;
  ELSIF _mode = 'A' THEN
    ALTER TABLE public.quotes ENABLE ALWAYS TRIGGER quotes_updated_at;
  END IF;
END $$;

CREATE FUNCTION public.track_quote_pricing_release() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.pricing_released := NEW.status = 'quoted';
  ELSE
    NEW.pricing_released := OLD.pricing_released OR OLD.status = 'quoted' OR NEW.status = 'quoted';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.track_quote_pricing_release() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER track_quote_pricing_release
  BEFORE INSERT OR UPDATE ON public.quotes
  FOR EACH ROW EXECUTE FUNCTION public.track_quote_pricing_release();

-- Preserve the trusted legacy RPC for internal compatibility; remove client
-- execution from every extant overload (including any remote history drift).
DO $$
DECLARE _fn regprocedure;
BEGIN
  FOR _fn IN SELECT p.oid::regprocedure FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'create_order_with_items'
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', _fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', _fn);
  END LOOP;
END $$;

-- Fail closed if inherited privileges or disabled RLS make the proposed
-- boundary ineffective. This intentionally does not change unrelated views,
-- functions or warehouse tables; inspect their dependencies before rollout.
DO $$
DECLARE _role name; _table text; _column text; _rpc regprocedure; _view regclass;
BEGIN
  FOREACH _table IN ARRAY ARRAY['products', 'quotes', 'quote_items'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = format('public.%I', _table)::regclass) THEN
      RAISE EXCEPTION 'CP62 requires RLS on %', _table;
    END IF;
    FOR _role IN SELECT rolname FROM pg_roles
      WHERE rolname IN ('anon','authenticated')
         OR pg_has_role('anon', oid, 'MEMBER')
         OR pg_has_role('authenticated', oid, 'MEMBER')
    LOOP
      FOR _column IN SELECT attname FROM pg_attribute
        WHERE attrelid = format('public.%I', _table)::regclass AND attnum > 0 AND NOT attisdropped
          AND (_table <> 'products' OR attname NOT IN ('id','slug','name','description','category_id',
            'unit_label','sku','image_url','stock_quantity','low_stock_threshold','is_active','deleted_at','created_at'))
      LOOP
        IF has_column_privilege(_role, format('public.%I', _table), _column, 'SELECT') THEN
          RAISE EXCEPTION 'CP62 unexpected SELECT privilege: %.% for %', _table, _column, _role;
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
  FOREACH _table IN ARRAY ARRAY['products', 'quotes', 'quote_items', 'orders', 'order_items'] LOOP
    IF NOT has_table_privilege('service_role', format('public.%I', _table), 'SELECT')
      OR NOT has_table_privilege('service_role', format('public.%I', _table), 'INSERT')
      OR NOT has_table_privilege('service_role', format('public.%I', _table), 'UPDATE')
      OR NOT has_table_privilege('service_role', format('public.%I', _table), 'DELETE') THEN
      RAISE EXCEPTION 'CP62 trusted commerce privileges missing for %', _table;
    END IF;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = format('public.%I', _table)::regclass) THEN
      RAISE EXCEPTION 'CP62 requires RLS on %', _table;
    END IF;
    FOR _role IN SELECT rolname FROM pg_roles
      WHERE rolname IN ('anon','authenticated')
         OR pg_has_role('anon', oid, 'MEMBER')
         OR pg_has_role('authenticated', oid, 'MEMBER')
    LOOP
      IF has_any_column_privilege(_role, format('public.%I', _table), 'INSERT')
        OR has_any_column_privilege(_role, format('public.%I', _table), 'UPDATE')
        OR has_table_privilege(_role, format('public.%I', _table), 'DELETE')
        OR has_table_privilege(_role, format('public.%I', _table), 'TRUNCATE')
        OR has_table_privilege(_role, format('public.%I', _table), 'TRIGGER')
        OR has_any_column_privilege(_role, format('public.%I', _table), 'REFERENCES') THEN
        RAISE EXCEPTION 'CP62 unexpected commerce write privilege: % for %', _table, _role;
      END IF;
    END LOOP;
  END LOOP;
  -- A revoke on one order RPC signature is not proof that another
  -- SECURITY DEFINER entry point is inaccessible. Existing non-order RPC
  -- ACLs are not changed here; unexpected effective access blocks rollout.
  FOR _role IN SELECT rolname FROM pg_roles
    WHERE rolname IN ('anon','authenticated')
       OR pg_has_role('anon', oid, 'MEMBER')
       OR pg_has_role('authenticated', oid, 'MEMBER')
  LOOP
    FOR _rpc IN SELECT p.oid::regprocedure FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname IN (
        'create_order_with_items','create_quote_with_items','accept_quote',
        'cancel_order_and_restore_stock','decrement_stock','restock_product',
        'staff_restock_product','claim_transactional_email_outbox',
        'mark_customer_notification_read','mark_all_customer_notifications_read')
    LOOP
      IF has_function_privilege(_role, _rpc::oid, 'EXECUTE') THEN
        RAISE EXCEPTION 'CP62 unexpected client RPC execution privilege: % for %', _rpc, _role;
      END IF;
      IF NOT has_function_privilege('service_role', _rpc::oid, 'EXECUTE') THEN
        RAISE EXCEPTION 'CP62 trusted RPC execution privilege missing: %', _rpc;
      END IF;
    END LOOP;

    -- Views can use their owner's permissions and materialized views can
    -- hold copied prices. Conservatively block migration on client-readable
    -- views with a recorded dependency on restricted commerce fields, even
    -- through another view. No unrelated view is dropped or re-granted.
    -- This does not discover dynamic SQL, copies or external integrations;
    -- remote preflight and manual review remain required.
    FOR _view IN
      WITH RECURSIVE dependent_views(oid) AS (
        SELECT DISTINCT rw.ev_class
        FROM pg_depend d
        JOIN pg_rewrite rw ON d.classid = 'pg_rewrite'::regclass AND rw.oid = d.objid
        JOIN pg_class c ON d.refclassid = 'pg_class'::regclass AND c.oid = d.refobjid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = d.refobjsubid
        WHERE n.nspname = 'public'
          AND (c.relname IN ('quotes','quote_items','transactional_email_outbox')
            OR (c.relname = 'products' AND (d.refobjsubid = 0
              OR (a.attnum > 0 AND NOT a.attisdropped
              AND a.attname NOT IN ('id','slug','name','description','category_id',
                'unit_label','sku','image_url','stock_quantity','low_stock_threshold',
                'is_active','deleted_at','created_at')))))
        UNION
        SELECT rw.ev_class FROM dependent_views v
        JOIN pg_depend d ON d.refclassid = 'pg_class'::regclass AND d.refobjid = v.oid
        JOIN pg_rewrite rw ON d.classid = 'pg_rewrite'::regclass AND rw.oid = d.objid
      )
      SELECT DISTINCT c.oid::regclass FROM dependent_views v
      JOIN pg_class c ON c.oid = v.oid
      WHERE c.relkind IN ('v','m')
        AND has_schema_privilege(_role, c.relnamespace, 'USAGE')
        AND has_any_column_privilege(_role, c.oid, 'SELECT')
    LOOP
      RAISE EXCEPTION 'CP62 requires review of dependent client-readable view % for %', _view, _role;
    END LOOP;
  END LOOP;
END $$;
COMMIT;
