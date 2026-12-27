-- LINKUP Stage 1: additive message correlation and rendered acknowledgement schema.
ALTER TABLE linkup.messages ADD COLUMN IF NOT EXISTS client_message_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS messages_sender_client_message_id_uidx ON linkup.messages(sender_user_id,client_message_id) WHERE client_message_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS linkup.message_display_acks (message_id uuid NOT NULL REFERENCES linkup.messages(id) ON DELETE CASCADE, recipient_user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE, client_message_id uuid NOT NULL, recipient_visibility varchar(16) NOT NULL DEFAULT 'visible', rendered_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(message_id,recipient_user_id), CONSTRAINT message_display_acks_visibility_check CHECK(recipient_visibility IN ('visible','hidden','prerender')));
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE linkup.message_display_acks TO linkup_api;

ALTER TABLE linkup.message_display_acks ADD COLUMN IF NOT EXISTS recipient_network varchar(16) NOT NULL DEFAULT 'wifi';
