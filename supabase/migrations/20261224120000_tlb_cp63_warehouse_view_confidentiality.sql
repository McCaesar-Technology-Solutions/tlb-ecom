-- CP63: Warehouse outstanding-supplies view confidentiality (forward-only).
-- Complements 20261224010000_tlb_pricing_confidentiality.sql on hybrid stacks where
-- public.v_outstanding_customer_supplies exposes unit_price using owner permissions.
-- E-com browser clients must not read warehouse fulfilment pricing; staff use service_role.
BEGIN;

DO $$
DECLARE
  _view regclass := to_regclass('public.v_outstanding_customer_supplies');
  _role name;
BEGIN
  IF _view IS NULL THEN
    RAISE NOTICE 'CP63: public.v_outstanding_customer_supplies not present; skipping view hardening';
    RETURN;
  END IF;

  EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC, anon, authenticated', _view);
  EXECUTE format('GRANT SELECT ON TABLE %s TO service_role', _view);

  -- Invoker + barrier: client roles cannot rely on the view owner's bypass of base-table RLS.
  EXECUTE format(
    'ALTER VIEW %s SET (security_invoker = true, security_barrier = true)',
    _view
  );

  FOR _role IN
    SELECT rolname FROM pg_roles
    WHERE rolname IN ('anon', 'authenticated')
       OR pg_has_role('anon', oid, 'MEMBER')
       OR pg_has_role('authenticated', oid, 'MEMBER')
  LOOP
    IF has_table_privilege(_role, _view, 'SELECT')
      OR has_any_column_privilege(_role, _view, 'SELECT') THEN
      RAISE EXCEPTION 'CP63 client role % retains SELECT on %', _role, _view;
    END IF;
  END LOOP;

  IF NOT has_table_privilege('service_role', _view, 'SELECT') THEN
    RAISE EXCEPTION 'CP63 service_role missing SELECT on %', _view;
  END IF;
END $$;

COMMIT;