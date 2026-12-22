const { Pool } = require("pg");
const config = require("./config");

const pool = new Pool({
  connectionString: config.DATABASE_URL,
  ssl: { rejectUnauthorized: true },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  application_name: "linkup-auth-api"
});

pool.on("error", (error) => {
  // Do not log connection strings or query parameters.
  console.error("Unexpected idle PostgreSQL client error:", error.message);
});

async function checkDatabase() {
  const result = await pool.query("SELECT current_database() AS database, current_schema() AS schema");
  return result.rows[0];
}

module.exports = { pool, checkDatabase };
