-- LINKUP Phase 2.3: direct messaging
CREATE TABLE IF NOT EXISTS linkup.message_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_one_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  participant_two_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  participant_one_read_at timestamptz NOT NULL DEFAULT now(),
  participant_two_read_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  CONSTRAINT message_conversations_distinct_members CHECK (participant_one_id < participant_two_id),
  CONSTRAINT message_conversations_pair_unique UNIQUE (participant_one_id, participant_two_id)
);
CREATE INDEX IF NOT EXISTS message_conversations_recent_idx
  ON linkup.message_conversations (updated_at DESC);
CREATE TABLE IF NOT EXISTS linkup.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES linkup.message_conversations(id) ON DELETE CASCADE,
  sender_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  body varchar(4000) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  deleted_at timestamptz,
  CONSTRAINT messages_body_nonempty CHECK (length(trim(body)) BETWEEN 1 AND 4000)
);
CREATE TABLE IF NOT EXISTS linkup.message_read_receipts (
  message_id uuid NOT NULL REFERENCES linkup.messages(id) ON DELETE CASCADE,
  recipient_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, recipient_user_id)
);
CREATE INDEX IF NOT EXISTS message_read_receipts_recipient_idx
  ON linkup.message_read_receipts (recipient_user_id, message_id);
CREATE INDEX IF NOT EXISTS messages_conversation_recent_idx
  ON linkup.messages (conversation_id, created_at DESC);
CREATE TABLE IF NOT EXISTS linkup.message_blocks (
  blocker_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  blocked_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_user_id, blocked_user_id),
  CONSTRAINT message_blocks_not_self CHECK (blocker_user_id <> blocked_user_id)
);
CREATE TABLE IF NOT EXISTS linkup.message_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL REFERENCES linkup.messages(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES linkup.message_conversations(id) ON DELETE CASCADE,
  reporter_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  reported_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  reason varchar(24) NOT NULL,
  details varchar(1000) NOT NULL DEFAULT '',
  status varchar(16) NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  CONSTRAINT message_reports_reason_check CHECK (reason IN ('spam','harassment','hate','threats','inappropriate','other')),
  CONSTRAINT message_reports_status_check CHECK (status IN ('open','reviewed','resolved','dismissed')),
  CONSTRAINT message_reports_not_self CHECK (reporter_user_id <> reported_user_id)
);
CREATE INDEX IF NOT EXISTS message_reports_status_idx ON linkup.message_reports (status, created_at DESC);
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  linkup.message_conversations, linkup.messages, linkup.message_read_receipts, linkup.message_blocks, linkup.message_reports
TO linkup_api;

-- Phase 2.3: private direct-message attachments (5 MB per file).
CREATE TABLE IF NOT EXISTS linkup.message_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL UNIQUE REFERENCES linkup.messages(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES linkup.message_conversations(id) ON DELETE CASCADE,
  uploaded_by_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  file_name varchar(120) NOT NULL,
  mime_type varchar(120) NOT NULL,
  size_bytes integer NOT NULL,
  content bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT message_attachments_size_check CHECK(size_bytes BETWEEN 1 AND 5242880),
  CONSTRAINT message_attachments_type_check CHECK(mime_type IN ('image/jpeg','image/png','image/webp','application/pdf','text/plain','application/vnd.openxmlformats-officedocument.wordprocessingml.document'))
);
CREATE INDEX IF NOT EXISTS message_attachments_conversation_idx ON linkup.message_attachments(conversation_id,created_at DESC);
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE linkup.message_attachments TO linkup_api;

-- Allow voice-message audio formats in private direct-message attachments.
ALTER TABLE linkup.message_attachments DROP CONSTRAINT IF EXISTS message_attachments_type_check;
ALTER TABLE linkup.message_attachments ADD CONSTRAINT message_attachments_type_check
  CHECK(mime_type IN ('image/jpeg','image/png','image/webp','application/pdf','text/plain',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'audio/webm','audio/mp4','audio/ogg','audio/mpeg'));
