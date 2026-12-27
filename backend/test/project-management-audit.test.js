process.env.NODE_ENV = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createWorkspaceRouter } = require("../src/workspace");

const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const memberId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ownerId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

async function createApp({ manager = { owner_user_id: ownerId, is_owner: false, role: "co_lead", can_manage: true }, onQuery } = {}) {
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use("/api/workspace", createWorkspaceRouter({
    pool: {
      async query(sql, params) {
        calls.push({ sql, params });
        if (sql.includes("SELECT p.owner_user_id")) return { rowCount: 1, rows: [manager] };
        if (onQuery) return onQuery(sql, params);
        return { rowCount: 0, rows: [] };
      },
      async connect() { throw new Error("Unexpected transaction."); }
    },
    requireAuth(req, _res, next) { req.auth = { user_id: memberId }; next(); },
    asyncRoute(handler) { return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next); },
    async audit() {}
  }));
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = app.listen(0);
  await new Promise(resolve => server.once("listening", resolve));
  return {
    server, calls,
    base: "http://127.0.0.1:" + server.address().port,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}

test("co-leads cannot invite another co-lead", async () => {
  const app = await createApp();
  try {
    const response = await fetch(app.base + "/api/workspace/projects/" + projectId + "/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "newmember", role: "co_lead" })
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "Only the project owner can invite a co-lead." });
    assert.equal(app.calls.length, 1);
  } finally { await app.close(); }
});

test("archiving a project with an open status is rejected", async () => {
  const app = await createApp({ manager: { owner_user_id: memberId, is_owner: true, role: "", can_manage: true } });
  try {
    const response = await fetch(app.base + "/api/workspace/projects/" + projectId + "/lifecycle", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "open", archived: true })
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "Archived projects must have completed status." });
    assert.equal(app.calls.length, 1);
  } finally { await app.close(); }
});

test("public project discovery excludes archived projects", async () => {
  let discoverySql = "";
  const app = await createApp({
    onQuery: async sql => {
      discoverySql = sql;
      return { rowCount: 0, rows: [] };
    }
  });
  try {
    const response = await fetch(app.base + "/api/workspace/discover/projects");
    assert.equal(response.status, 200);
    assert.match(discoverySql, /p\.archived_at IS NULL/);
  } finally { await app.close(); }
});

test("ordinary members cannot assign another member's responsibility", async () => {
  const app = await createApp({ manager: { owner_user_id: ownerId, is_owner: false, role: "member", can_manage: false } });
  try {
    const response = await fetch(app.base + "/api/workspace/projects/" + projectId + "/team/" + ownerId + "/responsibility", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ responsibility: "Coordinate testing" })
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "Only the owner or a co-lead can assign responsibilities." });
    assert.equal(app.calls.length, 1);
  } finally { await app.close(); }
});
