-- LINKUP Communities schema
CREATE TABLE IF NOT EXISTS linkup.communities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  name varchar(80) NOT NULL,
  description varchar(600) NOT NULL DEFAULT '',
  category varchar(50) NOT NULL,
  visibility varchar(12) NOT NULL DEFAULT 'public',
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT communities_name_nonempty CHECK (length(trim(name)) BETWEEN 2 AND 80),
  CONSTRAINT communities_category_nonempty CHECK (length(trim(category)) BETWEEN 2 AND 50),
  CONSTRAINT communities_visibility_check CHECK (visibility IN ('public','private')),
  CONSTRAINT communities_status_check CHECK (status IN ('active','archived'))
);
CREATE INDEX IF NOT EXISTS communities_public_discovery_idx
  ON linkup.communities (visibility, status, created_at DESC);
CREATE INDEX IF NOT EXISTS communities_owner_idx
  ON linkup.communities (owner_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS linkup.community_members (
  community_id uuid NOT NULL REFERENCES linkup.communities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  role varchar(16) NOT NULL DEFAULT 'member',
  membership_status varchar(16) NOT NULL DEFAULT 'active',
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (community_id, user_id),
  CONSTRAINT community_members_role_check CHECK (role IN ('owner','admin','moderator','member')),
  CONSTRAINT community_members_status_check CHECK (membership_status IN ('active','pending','removed'))
);
CREATE INDEX IF NOT EXISTS community_members_user_idx
  ON linkup.community_members (user_id, membership_status, joined_at DESC);
CREATE INDEX IF NOT EXISTS community_members_community_idx
  ON linkup.community_members (community_id, membership_status, joined_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE linkup.communities, linkup.community_members TO linkup_api;
