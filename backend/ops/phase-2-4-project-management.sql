-- LINKUP Phase 2.4: project applications, invitations, milestones and ownership records.
ALTER TABLE linkup.projects
  ADD COLUMN IF NOT EXISTS objective varchar(1200) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS expected_outcome varchar(1200) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

ALTER TABLE linkup.project_team_members
  DROP CONSTRAINT IF EXISTS project_team_members_role_check;
ALTER TABLE linkup.project_team_members
  ADD CONSTRAINT project_team_members_role_check CHECK (role IN ('member','co_lead'));

CREATE TABLE IF NOT EXISTS linkup.project_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES linkup.projects(id) ON DELETE CASCADE,
  applicant_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  motivation varchar(2000) NOT NULL,
  skills text[] NOT NULL DEFAULT '{}',
  experience varchar(2000) NOT NULL DEFAULT '',
  proposed_contribution varchar(2000) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'submitted',
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_applications_status_check CHECK(status IN ('submitted','accepted','declined','withdrawn')),
  CONSTRAINT project_applications_motivation_check CHECK(length(trim(motivation)) BETWEEN 20 AND 2000),
  CONSTRAINT project_applications_contribution_check CHECK(length(trim(proposed_contribution)) BETWEEN 10 AND 2000),
  CONSTRAINT project_applications_skills_limit CHECK(cardinality(skills) <= 20),
  UNIQUE(project_id,applicant_user_id)
);
CREATE INDEX IF NOT EXISTS project_applications_project_status_idx ON linkup.project_applications(project_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS project_applications_applicant_idx ON linkup.project_applications(applicant_user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS linkup.project_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES linkup.projects(id) ON DELETE CASCADE,
  inviter_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  invitee_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  role varchar(16) NOT NULL DEFAULT 'member',
  status varchar(16) NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_invitations_role_check CHECK(role IN ('member','co_lead')),
  CONSTRAINT project_invitations_status_check CHECK(status IN ('pending','accepted','declined','revoked')),
  UNIQUE(project_id,invitee_user_id)
);
CREATE INDEX IF NOT EXISTS project_invitations_invitee_idx ON linkup.project_invitations(invitee_user_id,status,created_at DESC);

CREATE TABLE IF NOT EXISTS linkup.project_milestones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES linkup.projects(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  title varchar(120) NOT NULL,
  description varchar(1000) NOT NULL DEFAULT '',
  due_date date,
  status varchar(20) NOT NULL DEFAULT 'not_started',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_milestones_title_check CHECK(length(trim(title)) BETWEEN 1 AND 120),
  CONSTRAINT project_milestones_status_check CHECK(status IN ('not_started','in_progress','completed'))
);
CREATE INDEX IF NOT EXISTS project_milestones_project_idx ON linkup.project_milestones(project_id,due_date,created_at);

CREATE TABLE IF NOT EXISTS linkup.project_ownership_acknowledgements (
  project_id uuid NOT NULL REFERENCES linkup.projects(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  version varchar(16) NOT NULL,
  acknowledged_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project_id,user_id,version)
);

GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE
  linkup.project_applications,linkup.project_invitations,linkup.project_milestones,
  linkup.project_ownership_acknowledgements TO linkup_api;

 
-- Phase 2.4 audit remediation: explicit responsibilities and contribution history.
ALTER TABLE linkup.project_team_members
  ADD COLUMN IF NOT EXISTS responsibility varchar(500) NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS linkup.project_contributions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES linkup.projects(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  recorded_by uuid NOT NULL REFERENCES linkup.users(id) ON DELETE RESTRICT,
  title varchar(120) NOT NULL,
  description varchar(1000) NOT NULL DEFAULT '',
  contribution_date date NOT NULL DEFAULT CURRENT_DATE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_contributions_title_check CHECK(length(trim(title)) BETWEEN 1 AND 120)
);
CREATE INDEX IF NOT EXISTS project_contributions_project_date_idx
  ON linkup.project_contributions(project_id,contribution_date DESC,created_at DESC);
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE linkup.project_contributions TO linkup_api;
