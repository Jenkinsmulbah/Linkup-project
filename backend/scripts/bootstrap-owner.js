require("dotenv").config();
const { pool } = require("../src/db");

async function main() {
  const emailArg = process.argv.find((arg) => arg.startsWith("--email="));
  const email = emailArg?.slice("--email=".length)?.trim().toLowerCase();
  if (!email) throw new Error("Usage: npm run bootstrap:owner -- --email=verified-account@example.com");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const user = await client.query(
      "SELECT id, email, status, email_verified_at FROM linkup.users WHERE lower(email) = $1 FOR UPDATE",
      [email]
    );
    if (!user.rowCount || user.rows[0].status !== "active" || !user.rows[0].email_verified_at) {
      throw new Error("The target account must exist, be active, and have a verified email.");
    }
    const existing = await client.query("SELECT owner_user_id FROM linkup.platform_ownership LIMIT 1 FOR UPDATE");
    if (existing.rowCount) throw new Error("Platform ownership is already assigned. Bootstrap is one-time only.");

    const ownerRole = await client.query("SELECT id FROM linkup.roles WHERE role_key = 'owner'");
    if (!ownerRole.rowCount) throw new Error("The owner role is missing from the database.");

    await client.query(
      "INSERT INTO linkup.user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [user.rows[0].id, ownerRole.rows[0].id]
    );
    await client.query(
      "INSERT INTO linkup.platform_ownership (owner_user_id) VALUES ($1)",
      [user.rows[0].id]
    );
    await client.query(
      `INSERT INTO linkup.audit_logs (actor_user_id, subject_user_id, event_type, metadata)
       VALUES ($1, $1, 'platform.owner_bootstrapped', jsonb_build_object('method', 'one_time_cli'))`,
      [user.rows[0].id]
    );
    await client.query("COMMIT");
    console.log(`Platform owner assigned to verified account: ${email}`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error("Owner bootstrap failed:", error.message);
  process.exit(1);
});
