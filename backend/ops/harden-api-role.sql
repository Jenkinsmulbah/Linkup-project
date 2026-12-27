-- LINKUP API least-privilege migration.
-- Run as the Neon database owner after all application tables exist.
-- Safe to re-run. Apply to a Neon test branch first, then production during a
-- controlled deployment after the Railway API code calls assign_member_role().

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

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA linkup FROM linkup_api;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA linkup FROM linkup_api;

-- Authentication and account lifecycle.
GRANT SELECT, INSERT, UPDATE ON TABLE linkup.users TO linkup_api;
GRANT SELECT, INSERT, UPDATE ON TABLE linkup.sessions TO linkup_api;
GRANT SELECT, INSERT, UPDATE ON TABLE linkup.account_tokens TO linkup_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE linkup.user_mfa, linkup.user_mfa_recovery_codes TO linkup_api;
GRANT USAGE, SELECT ON SEQUENCE linkup.user_mfa_recovery_codes_id_seq TO linkup_api;
GRANT SELECT, INSERT ON TABLE linkup.audit_logs TO linkup_api;
GRANT USAGE, SELECT ON SEQUENCE linkup.audit_logs_id_seq TO linkup_api;

-- Member-owned workspace and collaboration data.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  linkup.member_profiles,
  linkup.projects,
  linkup.connections,
  linkup.notifications,
  linkup.project_team_members,
  linkup.project_team_messages,
  linkup.project_applications,
  linkup.project_invitations,
  linkup.project_milestones,
  linkup.project_ownership_acknowledgements,
  linkup.message_conversations,
  linkup.messages,
  linkup.message_blocks,
  linkup.message_reports,
  linkup.message_attachments
TO linkup_api;

-- Community content. Authorization remains enforced by backend membership
-- and role checks before these operations are issued.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  linkup.communities,
  linkup.community_channels,
  linkup.community_members,
  linkup.community_invitations,
  linkup.community_posts,
  linkup.community_post_replies,
  linkup.community_reports
TO linkup_api;

-- Runtime-owned identity/serial sequences required by inserts into application tables.
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA linkup TO linkup_api;

-- Authorization metadata is readable but cannot be changed by the API role.
GRANT SELECT ON TABLE
  linkup.roles,
  linkup.permissions,
  linkup.user_roles,
  linkup.role_permissions,
  linkup.platform_ownership
TO linkup_api;

COMMIT;
