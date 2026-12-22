-- Run this in Neon SQL Editor as the database owner.
-- Replace the placeholder with a unique, randomly generated password.
-- Do not commit a real password or paste it into ChatGPT.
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
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA linkup TO linkup_api;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA linkup TO linkup_api;

-- The API does not need CREATE, ALTER, DROP, or ownership privileges.
