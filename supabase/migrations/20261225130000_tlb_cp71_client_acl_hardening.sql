-- CP71: least-privilege client ACLs for stock_movements and experiments.
-- Forward-only. Does not rewrite historical migrations or touch application rows.
-- RLS does not protect TRUNCATE, REFERENCES, or TRIGGER.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.stock_movements') IS NULL THEN
    RAISE EXCEPTION 'CP71 requires public.stock_movements';
  END IF;
  IF to_regclass('public.experiments') IS NULL THEN
    RAISE EXCEPTION 'CP71 requires public.experiments';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.stock_movements'::regclass) THEN
    RAISE EXCEPTION 'CP71 requires RLS on public.stock_movements';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.experiments'::regclass) THEN
    RAISE EXCEPTION 'CP71 requires RLS on public.experiments';
  END IF;
END $$;

-- Inventory ledger is written only by trusted SECURITY DEFINER / service_role paths.
REVOKE ALL ON TABLE public.stock_movements FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  _columns text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum)
    INTO _columns
    FROM pg_attribute
    WHERE attrelid = 'public.stock_movements'::regclass
      AND attnum > 0
      AND NOT attisdropped;
  EXECUTE format(
    'REVOKE ALL (%s) ON TABLE public.stock_movements FROM PUBLIC, anon, authenticated',
    _columns
  );
END $$;

GRANT ALL ON TABLE public.stock_movements TO service_role;

-- Experiments remain a customer-owned browser workflow, but only for row DML.
REVOKE ALL ON TABLE public.experiments FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  _columns text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum)
    INTO _columns
    FROM pg_attribute
    WHERE attrelid = 'public.experiments'::regclass
      AND attnum > 0
      AND NOT attisdropped;
  EXECUTE format(
    'REVOKE ALL (%s) ON TABLE public.experiments FROM PUBLIC, anon, authenticated',
    _columns
  );
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.experiments TO authenticated;
GRANT ALL ON TABLE public.experiments TO service_role;

-- Close inherited memberships as well as the direct anon/authenticated grants.
DO $$
DECLARE
  _role name;
BEGIN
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

    EXECUTE format('REVOKE ALL ON TABLE public.stock_movements FROM %I', _role);
    EXECUTE format('REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE public.experiments FROM %I', _role);

    IF _role <> 'authenticated' THEN
      EXECUTE format('REVOKE ALL ON TABLE public.experiments FROM %I', _role);
    END IF;
  END LOOP;
END $$;

DO $$
DECLARE
  _role name;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'stock_movements'
      AND policyname = 'admin read stock movements'
  ) THEN
    RAISE EXCEPTION 'CP71 expected policy admin read stock movements';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'experiments'
      AND policyname = 'own experiments'
  ) THEN
    RAISE EXCEPTION 'CP71 expected policy own experiments';
  END IF;

  IF NOT has_table_privilege('service_role', 'public.stock_movements', 'SELECT')
    OR NOT has_table_privilege('service_role', 'public.stock_movements', 'INSERT')
    OR NOT has_table_privilege('service_role', 'public.stock_movements', 'UPDATE')
    OR NOT has_table_privilege('service_role', 'public.stock_movements', 'DELETE')
    OR NOT has_table_privilege('service_role', 'public.experiments', 'SELECT')
    OR NOT has_table_privilege('service_role', 'public.experiments', 'INSERT')
    OR NOT has_table_privilege('service_role', 'public.experiments', 'UPDATE')
    OR NOT has_table_privilege('service_role', 'public.experiments', 'DELETE') THEN
    RAISE EXCEPTION 'CP71 trusted server privileges missing';
  END IF;

  IF NOT has_table_privilege('authenticated', 'public.experiments', 'SELECT')
    OR NOT has_table_privilege('authenticated', 'public.experiments', 'INSERT')
    OR NOT has_table_privilege('authenticated', 'public.experiments', 'UPDATE')
    OR NOT has_table_privilege('authenticated', 'public.experiments', 'DELETE') THEN
    RAISE EXCEPTION 'CP71 authenticated experiment DML grant missing';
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

    IF has_table_privilege(_role, 'public.stock_movements', 'TRUNCATE')
      OR has_table_privilege(_role, 'public.experiments', 'TRUNCATE')
      OR has_table_privilege(_role, 'public.stock_movements', 'REFERENCES')
      OR has_table_privilege(_role, 'public.experiments', 'REFERENCES')
      OR has_table_privilege(_role, 'public.stock_movements', 'TRIGGER')
      OR has_table_privilege(_role, 'public.experiments', 'TRIGGER') THEN
      RAISE EXCEPTION 'CP71 client role % retains TRUNCATE/REFERENCES/TRIGGER', _role;
    END IF;

    IF has_table_privilege(_role, 'public.stock_movements', 'SELECT')
      OR has_table_privilege(_role, 'public.stock_movements', 'INSERT')
      OR has_table_privilege(_role, 'public.stock_movements', 'UPDATE')
      OR has_table_privilege(_role, 'public.stock_movements', 'DELETE') THEN
      RAISE EXCEPTION 'CP71 client role % retains stock_movements access', _role;
    END IF;

    IF _role <> 'authenticated' AND (
      has_table_privilege(_role, 'public.experiments', 'SELECT')
      OR has_table_privilege(_role, 'public.experiments', 'INSERT')
      OR has_table_privilege(_role, 'public.experiments', 'UPDATE')
      OR has_table_privilege(_role, 'public.experiments', 'DELETE')
    ) THEN
      RAISE EXCEPTION 'CP71 non-owner client role % retains experiments access', _role;
    END IF;
  END LOOP;
END $$;

COMMIT;
