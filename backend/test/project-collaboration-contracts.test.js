process.env.NODE_ENV = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createWorkspaceRouter } = require("../src/workspace");

const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const invitationId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ownerId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const memberId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

async function startApp({ query, connect, userId = ownerId } = {}) {
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use("/api/workspace", createWorkspaceRouter({
    pool: {
      async query(sql, params) {
        calls.push({ scope: "pool", sql, params });
        if (query) {
          const result = await query(sql, params, calls);
          if (result !== undefined) return result;
        }
        if (sql.includes("SELECT p.owner_user_id")) {
          return { rowCount: 1, rows: [{ owner_user_id: ownerId, status: "open", archived_at: null, is_owner: userId === ownerId, role: "", can_manage: userId === ownerId }] };
        }
        return { rowCount: 0, rows: [] };
      },
      async connect() {
        if (!connect) throw new Error("Unexpected transaction.");
        return connect(calls);
      }
    },
    requireAuth(req, _res, next) { req.auth = { user_id: userId }; next(); },
    asyncRoute(handler) { return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next); },
    async audit() {}
  }));
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = app.listen(0);
  await new Promise(resolve => server.once("listening", resolve));
  return {
    calls,
    base: "http://127.0.0.1:" + server.address().port,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}

function transactionClient(handler) {
  return calls => ({
    async query(sql, params) {
      calls.push({ scope: "client", sql, params });
      return handler(sql, params);
    },
    release() {}
  });
}

test("completed or archived projects reject new team invitations", async t => {
  for (const state of [
    { status: "completed", archived_at: null },
    { status: "in_progress", archived_at: "2026-12-01T00:00:00Z" }
  ]) {
    await t.test(JSON.stringify(state), async () => {
      const app = await startApp({
        query: async (sql) => sql.includes("SELECT p.owner_user_id")
          ? { rowCount: 1, rows: [{ owner_user_id: ownerId, is_owner: true, role: "", can_manage: true, ...state }] }
          : { rowCount: 0, rows: [] }
      });
      try {
        const response = await fetch(app.base + "/api/workspace/projects/" + projectId + "/invitations", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ username: "targetmember", role: "member" })
        });
        assert.equal(response.status, 409);
        assert.match((await response.json()).error, /completed or archived/);
      } finally { await app.close(); }
    });
  }
});

test("an outstanding structured application blocks a second invitation workflow", async () => {
  const app = await startApp({
    connect: transactionClient(sql => {
      if (sql === "BEGIN" || sql === "ROLLBACK") return { rowCount: null, rows: [] };
      if (sql.includes("SELECT status,archived_at FROM linkup.projects")) return { rowCount: 1, rows: [{ status: "open", archived_at: null }] };
      if (sql.includes("SELECT id FROM linkup.users")) return { rowCount: 1, rows: [{ id: memberId }] };
      if (sql.includes("FROM linkup.project_team_members")) return { rowCount: 0, rows: [] };
      if (sql.includes("FROM linkup.project_applications")) return { rowCount: 1, rows: [{ id: applicationId }] };
      throw new Error("Unexpected query: " + sql);
    })
  });
  try {
    const response = await fetch(app.base + "/api/workspace/projects/" + projectId + "/invitations", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "targetmember", role: "member" })
    });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /application under review/);
    assert.equal(app.calls.some(call => call.sql.includes("INSERT INTO linkup.project_invitations")), false);
  } finally { await app.close(); }
});

test("a pending invitation blocks a second structured application workflow", async () => {
  const app = await startApp({
    userId: memberId,
    connect: transactionClient(sql => {
      if (sql === "BEGIN" || sql === "ROLLBACK") return { rowCount: null, rows: [] };
      if (sql.includes("SELECT id,owner_user_id FROM linkup.projects")) return { rowCount: 1, rows: [{ id: projectId, owner_user_id: ownerId }] };
      if (sql.includes("FROM linkup.project_team_members")) return { rowCount: 0, rows: [] };
      if (sql.includes("FROM linkup.project_invitations")) return { rowCount: 1, rows: [{ id: invitationId }] };
      throw new Error("Unexpected query: " + sql);
    })
  });
  try {
    const response = await fetch(app.base + "/api/workspace/projects/" + projectId + "/applications", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ motivation: "I can contribute to this project.", skills: ["testing"], experience: "", contribution: "I can build the test suite." })
    });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /pending invitation/);
    assert.equal(app.calls.some(call => call.sql.includes("INSERT INTO linkup.project_applications")), false);
  } finally { await app.close(); }
});

test("accepting an application revokes a pending invitation and does not downgrade an active co-lead", async () => {
  const app = await startApp({
    connect: transactionClient(sql => {
      if (sql === "BEGIN" || sql === "COMMIT") return { rowCount: null, rows: [] };
      if (sql.includes("SELECT status,archived_at FROM linkup.projects")) return { rowCount: 1, rows: [{ status: "open", archived_at: null }] };
      if (sql.includes("UPDATE linkup.project_applications")) return { rowCount: 1, rows: [{ applicant_user_id: memberId }] };
      if (sql.includes("INSERT INTO linkup.project_team_members")) {
        assert.match(sql, /role=CASE WHEN linkup\.project_team_members\.membership_status='active' THEN linkup\.project_team_members\.role ELSE 'member' END/);
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes("UPDATE linkup.project_invitations")) return { rowCount: 1, rows: [] };
      if (sql.includes("INSERT INTO linkup.notifications")) return { rowCount: 1, rows: [] };
      throw new Error("Unexpected query: " + sql);
    })
  });
  try {
    const response = await fetch(app.base + "/api/workspace/projects/" + projectId + "/applications/" + applicationId, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "accepted" })
    });
    assert.equal(response.status, 200);
    assert.ok(app.calls.some(call => call.sql.includes("UPDATE linkup.project_invitations SET status='revoked'")));
  } finally { await app.close(); }
});

test("accepting an invitation withdraws a pending application and preserves an active co-lead role", async () => {
  const app = await startApp({
    userId: memberId,
    query: async sql => sql.includes("SELECT project_id FROM linkup.project_invitations")
      ? { rowCount: 1, rows: [{ project_id: projectId }] }
      : { rowCount: 0, rows: [] },
    connect: transactionClient(sql => {
      if (sql === "BEGIN" || sql === "COMMIT") return { rowCount: null, rows: [] };
      if (sql.includes("SELECT status,archived_at FROM linkup.projects")) return { rowCount: 1, rows: [{ status: "open", archived_at: null }] };
      if (sql.includes("UPDATE linkup.project_invitations")) return { rowCount: 1, rows: [{ project_id: projectId, role: "member" }] };
      if (sql.includes("INSERT INTO linkup.project_team_members")) {
        assert.match(sql, /role=CASE WHEN linkup\.project_team_members\.membership_status='active' THEN linkup\.project_team_members\.role ELSE EXCLUDED\.role END/);
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes("UPDATE linkup.project_applications SET status='withdrawn'")) return { rowCount: 1, rows: [] };
      throw new Error("Unexpected query: " + sql);
    })
  });
  try {
    const response = await fetch(app.base + "/api/workspace/project-invitations/" + invitationId, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "accepted" })
    });
    assert.equal(response.status, 200);
    assert.ok(app.calls.some(call => call.sql.includes("UPDATE linkup.project_applications SET status='withdrawn'")));
  } finally { await app.close(); }
});

test("legacy direct-join and pending-review endpoints are retired", async () => {
  const app = await startApp();
  try {
    const join = await fetch(app.base + "/api/workspace/projects/" + projectId + "/join", { method: "POST" });
    assert.equal(join.status, 410);
    const review = await fetch(app.base + "/api/workspace/projects/" + projectId + "/team/" + memberId, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "active" })
    });
    assert.equal(review.status, 410);
  } finally { await app.close(); }
});

test("team API no longer exposes legacy pending direct-join requests", async () => {
  const app = await startApp({
    query: async sql => {
      if (sql.includes("SELECT p.id,p.owner_user_id")) return { rowCount: 1, rows: [{ id: projectId, owner_user_id: ownerId, can_access: true }] };
      if (sql.includes("SELECT u.id AS user_id")) return { rowCount: 1, rows: [{ user_id: ownerId, display_name: "Owner", username: "owner", role: "owner", membership_status: "active" }] };
      throw new Error("Unexpected query: " + sql);
    }
  });
  try {
    const response = await fetch(app.base + "/api/workspace/projects/" + projectId + "/team");
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).pendingRequests, []);
    assert.equal(app.calls.some(call => call.sql.includes("membership_status='pending'")), false);
  } finally { await app.close(); }
});
