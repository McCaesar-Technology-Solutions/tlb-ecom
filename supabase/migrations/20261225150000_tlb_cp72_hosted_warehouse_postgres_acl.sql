-- CP72R: hosted-compatible warehouse ACLs and postgres public-table defaults.
-- Forward-only replacement for the unapplied, archived CP72 migration.
-- Does not rewrite applied migrations or touch application rows.
-- RLS does not protect TRUNCATE, REFERENCES, or TRIGGER.
--
-- Residual platform-managed exposure, intentionally unchanged:
-- supabase_admin public table default privileges still grant anon and
-- authenticated ALL, including TRUNCATE. postgres is not a member of
-- supabase_admin on hosted Supabase and cannot alter those defaults.
-- They apply only to objects supabase_admin later creates. This project
-- currently has no supabase_admin-owned objects in public and no extensions
-- installed in public. Creating an extension in public can inherit those
-- grants. This migration does not claim to close that exposure.

BEGIN;

CREATE TEMP TABLE cp72r_guard (
  kind text PRIMARY KEY,
  payload text NOT NULL
) ON COMMIT DROP;

INSERT INTO cp72r_guard (kind, payload)
SELECT 'admin_table_default', coalesce((
  SELECT d.defaclacl::text
  FROM pg_default_acl d
  WHERE d.defaclrole = 'supabase_admin'::regrole
    AND d.defaclnamespace = 'public'::regnamespace
    AND d.defaclobjtype = 'r'
), '<absent>')
WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin');

INSERT INTO cp72r_guard (kind, payload)
SELECT 'rls_policies', string_agg(
  c.relname || ':' || c.relrowsecurity::text || ':' || (
    SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid
  )::text,
  ',' ORDER BY c.relname
)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'app_settings','audit_events','customer_order_lines','customer_purchase_orders',
    'customers','deliveries','delivery_items','document_counters','invoice_lines',
    'invoices','notifications','payments','receipt_lines','receipts','stock_balances',
    'stock_reservations','supplies','supply_lines','vat_rates','warehouses'
  );

DO $$
DECLARE
  _table text;
  _missing text[] := ARRAY[]::text[];
BEGIN
  FOREACH _table IN ARRAY ARRAY[
    'app_settings','audit_events','customer_order_lines','customer_purchase_orders',
    'customers','deliveries','delivery_items','document_counters','invoice_lines',
    'invoices','notifications','payments','receipt_lines','receipts','stock_balances',
    'stock_reservations','supplies','supply_lines','vat_rates','warehouses'
  ]
  LOOP
    IF to_regclass(format('public.%I', _table)) IS NULL THEN
      _missing := _missing || _table;
    ELSIF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = format('public.%I', _table)::regclass) THEN
      RAISE EXCEPTION 'CP72R requires RLS on public.%', _table;
    END IF;
  END LOOP;

  IF array_length(_missing, 1) IS NOT NULL THEN
    RAISE EXCEPTION 'CP72R requires warehouse tables: %', array_to_string(_missing, ', ');
  END IF;
END $$;

-- E-com has no browser or staff-JWT workflow on these warehouse tables.
-- RLS currently has no policies, so client DML is already denied; TRUNCATE is not.
DO $$
DECLARE
  _table text;
  _columns text;
  _role name;
BEGIN
  FOREACH _table IN ARRAY ARRAY[
    'app_settings','audit_events','customer_order_lines','customer_purchase_orders',
    'customers','deliveries','delivery_items','document_counters','invoice_lines',
    'invoices','notifications','payments','receipt_lines','receipts','stock_balances',
    'stock_reservations','supplies','supply_lines','vat_rates','warehouses'
  ]
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', _table);

    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum)
      INTO _columns
      FROM pg_attribute
      WHERE attrelid = format('public.%I', _table)::regclass
        AND attnum > 0
        AND NOT attisdropped;

    IF _columns IS NULL THEN
      RAISE EXCEPTION 'CP72R found no columns on public.%', _table;
    END IF;

    EXECUTE format(
      'REVOKE ALL (%s) ON TABLE public.%I FROM PUBLIC, anon, authenticated',
      _columns,
      _table
    );

    FOR _role IN
      SELECT rolname
      FROM pg_roles
      WHERE rolname IN ('anon', 'authenticated')
         OR pg_has_role('anon', oid, 'MEMBER')
         OR pg_has_role('authenticated', oid, 'MEMBER')
    LOOP
      IF _role IN ('postgres', 'supabase_admin', 'service_role') THEN
        CONTINUE;
      END IF;
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', _table, _role);
      EXECUTE format('REVOKE ALL (%s) ON TABLE public.%I FROM %I', _columns, _table, _role);
    END LOOP;

    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', _table);
  END LOOP;
END $$;

-- Future tables created by postgres, including SQL Editor and CLI migrations.
-- Does not alter supabase_admin default privileges.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON TABLES TO service_role;

DO $$
DECLARE
  _role name;
  _table text;
  _column name;
  _acl text;
  _before text;
  _after text;
BEGIN
  IF to_regclass('public.v_outstanding_customer_supplies') IS NOT NULL THEN
    IF has_table_privilege('anon', 'public.v_outstanding_customer_supplies', 'SELECT')
      OR has_table_privilege('authenticated', 'public.v_outstanding_customer_supplies', 'SELECT')
      OR has_any_column_privilege('anon', 'public.v_outstanding_customer_supplies', 'SELECT')
      OR has_any_column_privilege('authenticated', 'public.v_outstanding_customer_supplies', 'SELECT') THEN
      RAISE EXCEPTION 'CP72R warehouse view is client-readable';
    END IF;
    IF NOT has_table_privilege('service_role', 'public.v_outstanding_customer_supplies', 'SELECT') THEN
      RAISE EXCEPTION 'CP72R service_role lost warehouse view SELECT';
    END IF;
  END IF;

  SELECT string_agg(
    c.relname || ':' || c.relrowsecurity::text || ':' || (
      SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid
    )::text,
    ',' ORDER BY c.relname
  )
    INTO _after
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname IN (
      'app_settings','audit_events','customer_order_lines','customer_purchase_orders',
      'customers','deliveries','delivery_items','document_counters','invoice_lines',
      'invoices','notifications','payments','receipt_lines','receipts','stock_balances',
      'stock_reservations','supplies','supply_lines','vat_rates','warehouses'
    );

  SELECT payload INTO _before FROM cp72r_guard WHERE kind = 'rls_policies';
  IF _before IS DISTINCT FROM _after THEN
    RAISE EXCEPTION 'CP72R changed warehouse RLS or policies';
  END IF;

  FOREACH _table IN ARRAY ARRAY[
    'app_settings','audit_events','customer_order_lines','customer_purchase_orders',
    'customers','deliveries','delivery_items','document_counters','invoice_lines',
    'invoices','notifications','payments','receipt_lines','receipts','stock_balances',
    'stock_reservations','supplies','supply_lines','vat_rates','warehouses'
  ]
  LOOP
    IF NOT has_table_privilege('service_role', format('public.%I', _table), 'SELECT')
      OR NOT has_table_privilege('service_role', format('public.%I', _table), 'INSERT')
      OR NOT has_table_privilege('service_role', format('public.%I', _table), 'UPDATE')
      OR NOT has_table_privilege('service_role', format('public.%I', _table), 'DELETE') THEN
      RAISE EXCEPTION 'CP72R trusted server privileges missing on %', _table;
    END IF;

    FOR _role IN
      SELECT rolname
      FROM pg_roles
      WHERE rolname IN ('anon', 'authenticated')
         OR pg_has_role('anon', oid, 'MEMBER')
         OR pg_has_role('authenticated', oid, 'MEMBER')
    LOOP
      IF _role IN ('postgres', 'supabase_admin', 'service_role') THEN
        CONTINUE;
      END IF;

      IF has_table_privilege(_role, format('public.%I', _table), 'SELECT')
        OR has_table_privilege(_role, format('public.%I', _table), 'INSERT')
        OR has_table_privilege(_role, format('public.%I', _table), 'UPDATE')
        OR has_table_privilege(_role, format('public.%I', _table), 'DELETE')
        OR has_table_privilege(_role, format('public.%I', _table), 'TRUNCATE')
        OR has_table_privilege(_role, format('public.%I', _table), 'REFERENCES')
        OR has_table_privilege(_role, format('public.%I', _table), 'TRIGGER') THEN
        RAISE EXCEPTION 'CP72R client role % retains table privileges on %', _role, _table;
      END IF;

      FOR _column IN
        SELECT attname
        FROM pg_attribute
        WHERE attrelid = format('public.%I', _table)::regclass
          AND attnum > 0
          AND NOT attisdropped
      LOOP
        IF has_column_privilege(_role, format('public.%I', _table), _column, 'SELECT')
          OR has_column_privilege(_role, format('public.%I', _table), _column, 'INSERT')
          OR has_column_privilege(_role, format('public.%I', _table), _column, 'UPDATE')
          OR has_column_privilege(_role, format('public.%I', _table), _column, 'REFERENCES') THEN
          RAISE EXCEPTION 'CP72R client role % retains column privileges on %.%', _role, _table, _column;
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;

  SELECT defaclacl::text
    INTO _acl
    FROM pg_default_acl
    WHERE defaclrole = 'postgres'::regrole
      AND defaclnamespace = 'public'::regnamespace
      AND defaclobjtype = 'r';

  IF _acl IS NOT NULL AND (_acl LIKE '%anon=%' OR _acl LIKE '%authenticated=%') THEN
    RAISE EXCEPTION 'CP72R postgres public table defaults still grant client roles';
  END IF;

  IF NOT has_table_privilege('service_role', 'public.app_settings', 'INSERT') THEN
    RAISE EXCEPTION 'CP72R service_role lost warehouse INSERT';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN
    SELECT payload INTO _before FROM cp72r_guard WHERE kind = 'admin_table_default';
    SELECT coalesce((
      SELECT d.defaclacl::text
      FROM pg_default_acl d
      WHERE d.defaclrole = 'supabase_admin'::regrole
        AND d.defaclnamespace = 'public'::regnamespace
        AND d.defaclobjtype = 'r'
    ), '<absent>')
      INTO _after;

    IF _before IS DISTINCT FROM _after THEN
      RAISE EXCEPTION 'CP72R changed supabase_admin public table defaults';
    END IF;
  END IF;
END $$;

COMMIT;
