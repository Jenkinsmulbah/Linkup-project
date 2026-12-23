process.env.NODE_ENV = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createWorkspaceRouter } = require("../src/workspace");

const requesterId = "11111111-1111-4111-8111-111111111111";
const targetId = "22222222-2222-4222-8222-222222222222";
const connectionId = "33333333-3333-4333-8333-333333333333";

async function sendConnectionRequest({ targetFound = true, failNotification = false } = {}) {
  const queries = [];
  let released = false;
  const client = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rowCount: null, rows: [] };
      if (sql.includes("FROM linkup.users u") && sql.includes("member_profiles")) {
        return targetFound ? { rowCount: 1, rows: [{ id: targetId }] } : { rowCount: 0, rows: [] };
      }
      if (sql.includes("INSERT INTO linkup.connections")) {
        return { rowCount: 1, rows: [{ id: connectionId }] };
      }
      if (sql.includes("INSERT INTO linkup.notifications")) {
        if (failNotification) throw new Error("notification insert failed");
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes("INSERT INTO linkup.audit_logs")) return { rowCount: 1, rows: [] };
      throw new Error("Unexpected database query: " + sql);
    },
    release() {
      released = true;
    }
  };

  const app = express();
  app.use(express.json());
  app.use("/api/workspace", createWorkspaceRouter({
    pool: {
      async connect() { return client; },
      async query() { throw new Error("Connection route must use a transaction client."); }
    },
    requireAuth(req, _res, next) {
      req.auth = { user_id: requesterId };
      next();
    },
    asyncRoute(handler) {
      return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
    },
    async audit(db, entry) {
      assert.equal(db, client, "Audit record must use the transaction client.");
      await db.query(
        "INSERT INTO linkup.audit_logs (actor_user_id, subject_user_id, event_type) VALUES ($1,$2,$3)",
        [entry.actorUserId, entry.subjectUserId, entry.eventType]
      );
    }
  }));
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));

  const server = app.listen(0);
  try {
    await new Promise(resolve => server.once("listening", resolve));
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/workspace/connections`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId: targetId })
    });
    return {
      status: response.status,
      body: await response.json(),
      queries,
      released
    };
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test("members who disable discovery or collaboration cannot receive direct connection requests", async () => {
  const result = await sendConnectionRequest({ targetFound: false });
  assert.equal(result.status, 404);
  assert.deepEqual(result.body, { error: "That member could not be found." });
  assert.deepEqual(result.queries.map(query => query.sql), [
    "BEGIN",
    result.queries[1].sql,
    "ROLLBACK"
  ]);
  assert.ok(result.queries[1].sql.includes("LEFT JOIN linkup.member_profiles mp ON mp.user_id = u.id"));
  assert.ok(result.queries[1].sql.includes("COALESCE(mp.discoverable, true) = true"));
  assert.ok(result.queries[1].sql.includes("COALESCE(mp.open_to_collaborate, true) = true"));
  assert.ok(result.queries[1].sql.includes("FOR UPDATE OF u"));
  assert.equal(result.released, true);
});

test("connection, notification, and audit record commit in one transaction", async () => {
  const result = await sendConnectionRequest();
  assert.equal(result.status, 201);
  assert.deepEqual(result.body, { message: "Connection request sent." });
  const sql = result.queries.map(query => query.sql);
  assert.deepEqual(sql.map(statement => statement === "BEGIN" || statement === "COMMIT" || statement === "ROLLBACK" ? statement : statement.includes("FROM linkup.users u") ? "TARGET" : statement.includes("INSERT INTO linkup.connections") ? "CONNECTION" : statement.includes("INSERT INTO linkup.notifications") ? "NOTIFICATION" : statement.includes("INSERT INTO linkup.audit_logs") ? "AUDIT" : "OTHER"),
    ["BEGIN", "TARGET", "CONNECTION", "NOTIFICATION", "AUDIT", "COMMIT"]);
  assert.equal(result.released, true);
});

test("notification failure rolls back the connection and audit record", async () => {
  const result = await sendConnectionRequest({ failNotification: true });
  assert.equal(result.status, 500);
  assert.deepEqual(result.body, { error: "notification insert failed" });
  const sql = result.queries.map(query => query.sql);
  assert.equal(sql.includes("COMMIT"), false);
  assert.equal(sql.includes("ROLLBACK"), true);
  assert.equal(sql.some(statement => statement.includes("INSERT INTO linkup.audit_logs")), false);
  assert.equal(result.released, true);
});
