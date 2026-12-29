process.env.NODE_ENV = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const fs = require("node:fs");
const path = require("node:path");
const { createMessagesRouter } = require("../src/messages");

const conversationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const senderId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const recipientId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

async function sendMessage({ attachment = false } = {}) {
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return { rowCount: null, rows: [] };
      if (sql.includes("INSERT INTO linkup.messages")) return { rowCount: 1, rows: [{
        id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", sender_user_id: senderId,
        body: attachment ? "Attachment: test.png" : "Hello", created_at: new Date().toISOString(),
        client_message_id: null
      }] };
      if (sql.includes("INSERT INTO linkup.message_attachments")) return { rowCount: 1, rows: [{
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", file_name: "test.png", mime_type: "image/png", size_bytes: 8
      }] };
      if (sql.includes("UPDATE linkup.message_conversations")) return { rowCount: 1, rows: [] };
      if (sql.includes("pg_notify")) return { rowCount: 1, rows: [] };
      throw new Error("Unexpected transaction query: " + sql);
    },
    release() {}
  };
  const app = express();
  if (attachment) app.use(express.raw({ type: "application/octet-stream", limit: "5mb" }));
  else app.use(express.json());
  app.use("/api/messages", createMessagesRouter({
    pool: {
      async query(sql) {
        if (sql.includes("FROM linkup.message_conversations WHERE id=$1")) {
          return { rowCount: 1, rows: [{ id: conversationId, participant_one_id: senderId, participant_two_id: recipientId }] };
        }
        if (sql.includes("FROM linkup.message_blocks")) return { rowCount: 0, rows: [] };
        throw new Error("Unexpected pool query: " + sql);
      },
      async connect() { return client; }
    },
    requireAuth(req, _res, next) { req.auth = { user_id: senderId, session_id: "session" }; next(); },
    asyncRoute(handler) { return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next); },
    async audit() {}
  }));
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = app.listen(0);
  try {
    await new Promise(resolve => server.once("listening", resolve));
    const response = await fetch("http://127.0.0.1:" + server.address().port + (attachment
      ? "/api/messages/conversations/" + conversationId + "/attachments"
      : "/api/messages/conversations/" + conversationId + "/messages"), {
      method: "POST",
      headers: attachment
        ? { "content-type": "application/octet-stream", "X-File-Type": "image/png", "X-File-Name": "test.png" }
        : { "content-type": "application/json" },
      body: attachment ? Buffer.from([137,80,78,71,13,10,26,10]) : JSON.stringify({ body: "Hello" })
    });
    return { status: response.status, calls };
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test("text messages use the chat event/read model without creating orphaned notification rows", async () => {
  const result = await sendMessage();
  assert.equal(result.status, 201);
  assert.equal(result.calls.some(call => call.sql.includes("INSERT INTO linkup.notifications")), false);
  assert.ok(result.calls.some(call => call.sql.includes("pg_notify")));
});

test("attachment messages use the chat event/read model without creating orphaned notification rows", async () => {
  const result = await sendMessage({ attachment: true });
  assert.equal(result.status, 201);
  assert.equal(result.calls.some(call => call.sql.includes("INSERT INTO linkup.notifications")), false);
  assert.ok(result.calls.some(call => call.sql.includes("pg_notify")));
});

test("project team realtime events refresh the Updates feed and unread count", () => {
  const source = fs.readFileSync(path.join(__dirname, "../../assets/js/workspace-client.js"), "utf8");
  const start = source.indexOf('socket.addEventListener("message"');
  const end = source.indexOf('socket.addEventListener("close"', start);
  const handler = source.slice(start, end);
  assert.match(handler, /data\.type==="project_team_message"/);
  assert.match(handler, /void loadNotifications\(\)/);
  assert.match(handler, /void refreshOverview\(\)/);
});
