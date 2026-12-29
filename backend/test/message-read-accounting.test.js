process.env.NODE_ENV = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createMessagesRouter } = require("../src/messages");

const conversationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const viewerId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const senderId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const unreadIds = Array.from({ length: 100 }, (_, index) =>
  "00000000-0000-4000-8000-" + String(index + 1).padStart(12, "0")
);

async function requestMessages() {
  const calls = [];
  const returnedMessages = unreadIds.slice(20).map((id, index) => ({
    id,
    sender_user_id: senderId,
    body: "Unread " + (index + 21),
    created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, index + 20)).toISOString(),
    deleted_at: null
  }));
  const app = express();
  app.use("/api/messages", createMessagesRouter({
    pool: {
      async query(sql, params) {
        calls.push({ sql, params });
        if (sql.includes("FROM linkup.message_conversations WHERE id=$1")) {
          return { rowCount: 1, rows: [{ id: conversationId, participant_one_id: viewerId, participant_two_id: senderId }] };
        }
        if (sql.includes("FROM (") && sql.includes("WHERE conversation_id=$1 ORDER BY created_at DESC LIMIT 80")) {
          return { rowCount: returnedMessages.length, rows: returnedMessages };
        }
        if (sql.includes("INSERT INTO linkup.message_read_receipts")) {
          return { rowCount: params[2].length, rows: [] };
        }
        throw new Error("Unexpected query: " + sql);
      },
      async connect() { throw new Error("This route must not open a transaction."); }
    },
    requireAuth(req, _res, next) { req.auth = { user_id: viewerId, session_id: "session" }; next(); },
    asyncRoute(handler) { return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next); },
    async audit() {}
  }));
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = app.listen(0);
  try {
    await new Promise(resolve => server.once("listening", resolve));
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/messages/conversations/" + conversationId + "/messages");
    return { status: response.status, body: await response.json(), calls };
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test("opening a conversation records receipts only for incoming messages returned in the latest-80 response", async () => {
  const result = await requestMessages();
  assert.equal(result.status, 200);
  assert.equal(result.body.messages.length, 80);
  const receiptCall = result.calls.find(call => call.sql.includes("INSERT INTO linkup.message_read_receipts"));
  assert.ok(receiptCall, "the route must insert read receipts for returned incoming messages");
  assert.equal(receiptCall.params[0], conversationId);
  assert.equal(receiptCall.params[1], viewerId);
  assert.deepEqual(receiptCall.params[2], unreadIds.slice(20));
  assert.equal(receiptCall.params[2].length, 80);
  assert.equal(result.calls.some(call => call.sql.includes("UPDATE linkup.message_conversations") && call.sql.includes("participant_one_read_at")), false);
});

test("conversation unread accounting excludes only messages with a receipt for the current recipient", async () => {
  const calls = [];
  const app = express();
  app.use("/api/messages", createMessagesRouter({
    pool: {
      async query(sql, params) {
        calls.push({ sql, params });
        if (sql.includes("INSERT INTO linkup.message_conversations")) return { rowCount: 0, rows: [] };
        if (sql.includes("FROM linkup.message_conversations c") && sql.includes("unread")) return { rowCount: 1, rows: [{ id: conversationId, unread_count: 20 }] };
        throw new Error("Unexpected query: " + sql);
      },
      async connect() { throw new Error("Unexpected connection."); }
    },
    requireAuth(req, _res, next) { req.auth = { user_id: viewerId, session_id: "session" }; next(); },
    asyncRoute(handler) { return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next); },
    async audit() {}
  }));
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = app.listen(0);
  try {
    await new Promise(resolve => server.once("listening", resolve));
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/messages/conversations");
    assert.equal(response.status, 200);
    const query = calls.find(call => call.sql.includes("FROM linkup.message_conversations c") && call.sql.includes("unread"));
    assert.ok(query.sql.includes("NOT EXISTS"));
    assert.ok(query.sql.includes("receipt.message_id=m.id"));
    assert.ok(query.sql.includes("receipt.recipient_user_id=$1"));
    assert.ok(query.sql.includes("m.deleted_at IS NULL"));
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
