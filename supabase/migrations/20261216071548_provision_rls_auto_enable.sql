-- Reproduce the project-level RLS event-trigger objects required by the
-- following privilege-revocation migration during a clean local replay.
-- Function body and event-trigger catalog definition were retrieved from the
-- production catalog read-only on 2026-12-28; this is not an extension object.

CREATE OR REPLACE FUNCTION public.rls_auto_enable()
 RETURNS event_trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$function$;

ALTER FUNCTION public.rls_auto_enable() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rls_auto_enable() TO service_role;

-- Keep an existing production trigger only if it exactly matches the
-- catalog-observed definition. Fail closed rather than silently accepting a
-- same-named but behaviorally different trigger.
DO $provision$
DECLARE
  existing_trigger record;
BEGIN
  SELECT evtowner, evtevent, evtenabled, evttags, evtfoid
  INTO existing_trigger
  FROM pg_event_trigger
  WHERE evtname = 'ensure_rls';

  IF NOT FOUND THEN
    IF current_user <> 'postgres' THEN
      RAISE EXCEPTION 'ensure_rls is absent; cannot create it as role % because the verified production owner is postgres', current_user;
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM pg_roles
      WHERE rolname = current_user
        AND rolsuper
    ) THEN
      RAISE EXCEPTION 'ensure_rls is absent; role % has no SUPERUSER privilege (pg_roles.rolsuper is false), and CREATE EVENT TRIGGER requires a superuser', current_user;
    END IF;

    EXECUTE $ddl$
      CREATE EVENT TRIGGER ensure_rls
      ON ddl_command_end
      WHEN TAG IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      EXECUTE FUNCTION public.rls_auto_enable()
    $ddl$;
  ELSIF existing_trigger.evtowner <> 'postgres'::regrole
    OR existing_trigger.evtevent <> 'ddl_command_end'
    OR existing_trigger.evtenabled <> 'O'
    OR existing_trigger.evttags IS DISTINCT FROM ARRAY['CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO']
    OR existing_trigger.evtfoid <> 'public.rls_auto_enable()'::regprocedure THEN
    RAISE EXCEPTION 'Existing ensure_rls event trigger differs from the verified production definition';
  END IF;
END;
$provision$;
