SET lock_timeout = '5s';
SET statement_timeout = '30s';

-- Earlier migrations grant to roamie_* by name. In kora_* databases the runtime and
-- console roles are kora_*, so copy every grant across, move default privileges,
-- and drop the roamie_* grants. No-op anywhere else, including production.
DO $$
DECLARE
  pair text[];
  src text;
  dst text;
  r record;
BEGIN
  IF current_database() NOT LIKE 'kora\_%' THEN RETURN; END IF;
  FOREACH pair SLICE 1 IN ARRAY ARRAY[['roamie_app', 'kora_app'], ['roamie_console', 'kora_console']] LOOP
    src := pair[1];
    dst := pair[2];
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = src)
      OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = dst);

    FOR r IN
      SELECT c.relkind, n.nspname, c.relname, a.privilege_type
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE a.grantee = src::regrole AND n.nspname = 'public'
    LOOP
      EXECUTE format('GRANT %s ON %s %I.%I TO %I', r.privilege_type,
        CASE WHEN r.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, r.nspname, r.relname, dst);
      EXECUTE format('REVOKE %s ON %s %I.%I FROM %I', r.privilege_type,
        CASE WHEN r.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, r.nspname, r.relname, src);
    END LOOP;

    FOR r IN
      SELECT n.nspname, c.relname, att.attname, a.privilege_type
      FROM pg_attribute att
      JOIN pg_class c ON c.oid = att.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL aclexplode(att.attacl) a
      WHERE a.grantee = src::regrole AND n.nspname = 'public' AND NOT att.attisdropped
    LOOP
      EXECUTE format('GRANT %s (%I) ON TABLE %I.%I TO %I', r.privilege_type, r.attname, r.nspname, r.relname, dst);
      EXECUTE format('REVOKE %s (%I) ON TABLE %I.%I FROM %I', r.privilege_type, r.attname, r.nspname, r.relname, src);
    END LOOP;

    FOR r IN
      SELECT p.oid::regprocedure AS fn, a.privilege_type
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      CROSS JOIN LATERAL aclexplode(p.proacl) a
      WHERE a.grantee = src::regrole AND n.nspname = 'public'
    LOOP
      EXECUTE format('GRANT %s ON FUNCTION %s TO %I', r.privilege_type, r.fn, dst);
      EXECUTE format('REVOKE %s ON FUNCTION %s FROM %I', r.privilege_type, r.fn, src);
    END LOOP;

    IF src = 'roamie_app' THEN
      EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', dst);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', dst);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I', dst);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', src);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', src);
    END IF;
  END LOOP;
END $$;
