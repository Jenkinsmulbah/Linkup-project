-- Preserve existing conversation read state, then track future reads per message.
BEGIN;

CREATE TABLE IF NOT EXISTS linkup.message_read_receipts (
  message_id uuid NOT NULL REFERENCES linkup.messages(id) ON DELETE CASCADE,
  recipient_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, recipient_user_id)
);

CREATE INDEX IF NOT EXISTS message_read_receipts_recipient_idx
  ON linkup.message_read_receipts (recipient_user_id, message_id);

-- Translate the legacy per-conversation timestamp into individual receipts.
-- For each message, the recipient is the other participant; use that recipient's watermark.
INSERT INTO linkup.message_read_receipts (message_id, recipient_user_id, read_at)
SELECT
  m.id,
  CASE
    WHEN m.sender_user_id = c.participant_one_id THEN c.participant_two_id
    ELSE c.participant_one_id
  END,
  m.created_at
FROM linkup.messages m
JOIN linkup.message_conversations c ON c.id = m.conversation_id
WHERE m.deleted_at IS NULL
  AND m.sender_user_id IN (c.participant_one_id, c.participant_two_id)
  AND m.created_at <= CASE
    WHEN m.sender_user_id = c.participant_one_id THEN c.participant_two_read_at
    ELSE c.participant_one_read_at
  END
ON CONFLICT (message_id, recipient_user_id) DO NOTHING;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE linkup.message_read_receipts TO linkup_api;

COMMIT;
