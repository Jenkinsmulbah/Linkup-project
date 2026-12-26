require("dotenv").config();
const config = require("./config");
const { app } = require("./app");
const { pool, checkDatabase } = require("./db");
const { attachRealtime } = require("./realtime");

let server;
let closeRealtime;

async function start() {
  const database = await checkDatabase();
  console.log(`LINKUP API database ready: ${database.database}`);
  server = app.listen(config.PORT);
  closeRealtime = await attachRealtime(server, { pool, allowedOrigins: config.allowedOrigins });
  console.log(`LINKUP API listening on port ${config.PORT} with authenticated real-time messaging`);
}

async function shutdown(signal) {
  console.log(`Received ${signal}; shutting down.`);
  if (closeRealtime) await closeRealtime();
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await pool.end();
  process.exit(0);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

start().catch((error) => {
  console.error("LINKUP API startup failed:", error.code || error.message);
  process.exit(1);
});
