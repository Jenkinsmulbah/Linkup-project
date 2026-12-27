-- LINKUP Communities schema
CREATE TABLE IF NOT EXISTS linkup.communities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  name varchar(80) NOT NULL,
  description varchar(600) NOT NULL DEFAULT '',
  category varchar(50) NOT NULL,
  visibility varchar(12) NOT NULL DEFAULT 'public',
  private_visibility varchar(16) NOT NULL DEFAULT 'hidden',
  rules text NOT NULL DEFAULT '',
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT communities_name_nonempty CHECK (length(trim(name)) BETWEEN 2 AND 80),
  CONSTRAINT communities_category_nonempty CHECK (length(trim(category)) BETWEEN 2 AND 50),
  CONSTRAINT communities_visibility_check CHECK (visibility IN ('public','private')),
  CONSTRAINT communities_private_visibility_check CHECK (private_visibility IN ('hidden','discoverable')),
  CONSTRAINT communities_status_check CHECK (status IN ('active','archived'))
);
ALTER TABLE linkup.communities ADD COLUMN IF NOT EXISTS private_visibility varchar(16) NOT NULL DEFAULT 'hidden';
ALTER TABLE linkup.communities ADD COLUMN IF NOT EXISTS rules text NOT NULL DEFAULT '';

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

CREATE TABLE IF NOT EXISTS linkup.community_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id uuid NOT NULL REFERENCES linkup.communities(id) ON DELETE CASCADE,
  name varchar(80) NOT NULL,
  description varchar(300) NOT NULL DEFAULT '',
  channel_type varchar(20) NOT NULL DEFAULT 'discussion',
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_channels_type_check CHECK (channel_type IN ('discussion','announcements'))
);
CREATE INDEX IF NOT EXISTS community_channels_order_idx
  ON linkup.community_channels (community_id, position, created_at);

CREATE TABLE IF NOT EXISTS linkup.community_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id uuid NOT NULL REFERENCES linkup.communities(id) ON DELETE CASCADE,
  invited_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  invited_by_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  status varchar(16) NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  CONSTRAINT community_invitations_status_check CHECK (status IN ('pending','accepted','declined','cancelled'))
);
ALTER TABLE linkup.community_invitations DROP CONSTRAINT IF EXISTS community_invitations_unique;
ALTER TABLE linkup.community_invitations DROP CONSTRAINT IF EXISTS community_invitations_community_id_invited_user_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS community_invitations_pending_unique_idx
  ON linkup.community_invitations (community_id, invited_user_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS community_invitations_user_idx
  ON linkup.community_invitations (invited_user_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS linkup.community_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id uuid NOT NULL REFERENCES linkup.communities(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES linkup.community_channels(id) ON DELETE CASCADE,
  author_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  post_type varchar(20) NOT NULL DEFAULT 'discussion',
  title varchar(160) NOT NULL,
  body text NOT NULL,
  is_pinned boolean NOT NULL DEFAULT false,
  is_locked boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_posts_type_check CHECK (post_type IN ('discussion','announcement'))
);
CREATE INDEX IF NOT EXISTS community_posts_channel_idx
  ON linkup.community_posts (community_id, channel_id, is_pinned DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS linkup.community_post_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES linkup.community_posts(id) ON DELETE CASCADE,
  author_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS community_post_replies_post_idx
  ON linkup.community_post_replies (post_id, created_at) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS linkup.community_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id uuid NOT NULL REFERENCES linkup.communities(id) ON DELETE CASCADE,
  reporter_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  post_id uuid REFERENCES linkup.community_posts(id) ON DELETE SET NULL,
  reported_user_id uuid REFERENCES linkup.users(id) ON DELETE SET NULL,
  reason varchar(32) NOT NULL,
  details varchar(1000) NOT NULL DEFAULT '',
  status varchar(16) NOT NULL DEFAULT 'open',
  reviewed_by_user_id uuid REFERENCES linkup.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  CONSTRAINT community_reports_status_check CHECK (status IN ('open','reviewed','resolved','dismissed'))
);
CREATE INDEX IF NOT EXISTS community_reports_queue_idx
  ON linkup.community_reports (community_id, status, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  linkup.communities, linkup.community_members, linkup.community_channels,
  linkup.community_invitations, linkup.community_posts,
  linkup.community_post_replies, linkup.community_reports TO linkup_api;
