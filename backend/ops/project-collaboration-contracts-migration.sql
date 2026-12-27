-- Replace legacy direct-join pending memberships with an explicit superseded state.
-- Active project membership remains authoritative; applications and invitations
-- are the only supported pending join workflows.
BEGIN;

ALTER TABLE linkup.project_team_members
  DROP CONSTRAINT IF EXISTS project_team_members_status_check;

UPDATE linkup.project_team_members
SET membership_status='superseded', updated_at=now()
WHERE membership_status='pending';

ALTER TABLE linkup.project_team_members
  ALTER COLUMN membership_status SET DEFAULT 'active';

ALTER TABLE linkup.project_team_members
  ADD CONSTRAINT project_team_members_status_check
  CHECK (membership_status IN ('active','declined','superseded'));

COMMIT;
