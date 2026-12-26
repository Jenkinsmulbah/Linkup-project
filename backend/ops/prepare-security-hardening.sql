-- Additive pre-deployment step for LINKUP security hardening.
-- Run as the Neon database owner BEFORE deploying the new API.
-- This creates the fixed-purpose registration function without revoking
-- existing user_roles privileges, so the currently deployed API keeps working.

BEGIN;

CREATE OR REPLACE FUNCTION linkup.assign_member_role(p_user_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, linkup
AS $function$
  INSERT INTO linkup.user_roles (user_id, role_id)
  SELECT p_user_id, r.id
  FROM linkup.roles AS r
  WHERE r.role_key = 'member'
  ON CONFLICT DO NOTHING;
$function$;

REVOKE ALL ON FUNCTION linkup.assign_member_role(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION linkup.assign_member_role(uuid) TO linkup_api;

COMMIT;
