-- Run as the Neon database owner after creating the linkup schema and base tables.
-- Use a unique, randomly generated password. Never commit or paste a real password.
CREATE ROLE linkup_api
  LOGIN
  PASSWORD 'REPLACE_WITH_A_LONG_RANDOM_PASSWORD'
  NOSUPERUSER
  NOCREATEDB
  NOCREATEROLE
  NOINHERIT
  CONNECTION LIMIT 20;

GRANT CONNECT ON DATABASE linkup_db TO linkup_api;
GRANT USAGE ON SCHEMA linkup TO linkup_api;

-- Table and sequence privileges are applied separately by harden-api-role.sql.
-- Do not grant ALL TABLES or ALL SEQUENCES to this runtime role.
