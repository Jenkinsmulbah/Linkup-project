-- LINKUP MFA schema. Run as the Neon database owner.
BEGIN;

CREATE TABLE IF NOT EXISTS linkup.user_mfa (
  user_id uuid PRIMARY KEY REFERENCES linkup.users(id) ON DELETE CASCADE,
  secret_ciphertext text NOT NULL,
  secret_iv text NOT NULL,
  secret_tag text NOT NULL,
  enabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS linkup.user_mfa_recovery_codes (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES linkup.users(id) ON DELETE CASCADE,
  code_hash char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz,
  CONSTRAINT user_mfa_recovery_codes_user_hash_uq UNIQUE (user_id, code_hash)
);

CREATE INDEX IF NOT EXISTS user_mfa_recovery_codes_user_idx
  ON linkup.user_mfa_recovery_codes (user_id, used_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  linkup.user_mfa,
  linkup.user_mfa_recovery_codes
TO linkup_api;
GRANT USAGE, SELECT ON SEQUENCE linkup.user_mfa_recovery_codes_id_seq TO linkup_api;

COMMIT;
