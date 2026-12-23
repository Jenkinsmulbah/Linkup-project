
-- LINKUP Member Workspace schema
CREATE TABLE IF NOT EXISTS linkup.member_profiles (
  user_id uuid PRIMARY KEY REFERENCES linkup.users(id) ON DELETE CASCADE,
  display_name varchar(80) NOT NULL,
  headline varchar(120) NOT NULL DEFAULT '',
  bio varchar(600) NOT NULL DEFAULT '',
  city varchar(80) NOT NULL DEFAULT '',
  country varchar(80) NOT NULL DEFAULT '',
  skills text[] NOT NULL DEFAULT '{}',
  interests text[] NOT NULL DEFAULT '{}',
  goals text[] NOT NULL DEFAULT '{}',
  discoverable boolean NOT NULL DEFAULT true,
  open_to_collaborate boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT member_profiles_display_name_nonempty CHECK (length(trim(display_name)) BETWEEN 1 AND 80),
  CONSTRAINT member_profiles_skills_limit CHECK (cardinality(skills) <= 20),
  CONSTRAINT member_profiles_interests_limit CHECK (cardinality(interests) <= 20),
  CONSTRAINT member_profiles_goals_limit CHECK (cardinality(goals) <= 10)
);
CREATE INDEX IF NOT EXISTS member_profiles_discovery_idx ON linkup.member_profiles (discoverable, open_to_collaborate, updated_at DESC);
CREATE TABLE IF NOT EXISTS linkup.projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  title varchar(120) NOT NULL,
  summary varchar(240) NOT NULL DEFAULT '',
  description varchar(2000) NOT NULL DEFAULT '',
  status varchar(20) NOT NULL DEFAULT 'draft',
  visibility varchar(20) NOT NULL DEFAULT 'private',
  skills_needed text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT projects_title_nonempty CHECK (length(trim(title)) BETWEEN 1 AND 120),
  CONSTRAINT projects_status_check CHECK (status IN ('draft','open','in_progress','completed','paused')),
  CONSTRAINT projects_visibility_check CHECK (visibility IN ('private','public')),
  CONSTRAINT projects_skills_limit CHECK (cardinality(skills_needed) <= 20)
);
CREATE INDEX IF NOT EXISTS projects_owner_updated_idx ON linkup.projects (owner_user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS projects_public_discovery_idx ON linkup.projects (visibility, status, created_at DESC);
CREATE TABLE IF NOT EXISTS linkup.connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  addressee_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  status varchar(20) NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT connections_not_self CHECK (requester_user_id <> addressee_user_id),
  CONSTRAINT connections_status_check CHECK (status IN ('pending','accepted','declined'))
);
CREATE UNIQUE INDEX IF NOT EXISTS connections_pair_uq ON linkup.connections (LEAST(requester_user_id, addressee_user_id), GREATEST(requester_user_id, addressee_user_id));
CREATE INDEX IF NOT EXISTS connections_addressee_status_idx ON linkup.connections (addressee_user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS connections_requester_status_idx ON linkup.connections (requester_user_id, status, created_at DESC);
CREATE TABLE IF NOT EXISTS linkup.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES linkup.users(id) ON DELETE SET NULL,
  notification_type varchar(40) NOT NULL,
  title varchar(120) NOT NULL,
  body varchar(300) NOT NULL DEFAULT '',
  resource_id uuid,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notifications_type_nonempty CHECK (length(trim(notification_type)) BETWEEN 1 AND 40)
);
CREATE INDEX IF NOT EXISTS notifications_user_created_idx ON linkup.notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_unread_idx ON linkup.notifications (user_id, created_at DESC) WHERE read_at IS NULL;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE linkup.member_profiles, linkup.projects, linkup.connections, linkup.notifications TO linkup_api;
