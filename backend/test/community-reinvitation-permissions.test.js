process.env.NODE_ENV = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createWorkspaceRouter } = require("../src/workspace");

const communityId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const invitationId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const memberId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

async function respondToInvitation({ priorMembershipStatus = "removed", priorRole = "moderator" } = {}) {
  const statements = [];
  let effectiveRole = priorRole;
  let effectiveStatus = priorMembershipStatus;
  const client = {
    async query(sql, params) {
      statements.push({ sql, params });
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return { rowCount: null, rows: [] };
      if (sql.includes("SELECT id,community_id FROM linkup.community_invitations")) {
        return { rowCount: 1, rows: [{ id: invitationId, community_id: communityId }] };
      }
      if (sql.includes("INSERT INTO linkup.community_members")) {
        assert.match(sql, /ON CONFLICT\(community_id,user_id\) DO UPDATE SET[\s\S]*role=CASE WHEN linkup\.community_members\.membership_status='removed' THEN 'member' ELSE linkup\.community_members\.role END/);
        if (effectiveStatus === "removed") effectiveRole = "member";
        effectiveStatus = "active";
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes("UPDATE linkup.community_invitations")) return { rowCount: 1, rows: [] };
      throw new Error("Unexpected query: " + sql);
    },
    release() {}
  };
  const app = express();
  app.use(express.json());
  app.use("/api/workspace", createWorkspaceRouter({
    pool: {
      async connect() { return client; },
      async query(sql, params) { throw new Error("Unexpected pool query: " + sql); }
    },
    requireAuth(req, _res, next) { req.auth = { user_id: memberId }; next(); },
    asyncRoute(handler) { return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next); },
    async audit() {}
  }));
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = app.listen(0);
  try {
    await new Promise(resolve => server.once("listening", resolve));
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/workspace/community-invitations/" + invitationId + "/respond", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "accepted" })
    });
    return { status: response.status, body: await response.json(), statements, effectiveRole, effectiveStatus };
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test("accepting an invitation resets a removed former moderator to member", async () => {
  const result = await respondToInvitation({ priorMembershipStatus: "removed", priorRole: "moderator" });
  assert.equal(result.status, 200);
  assert.equal(result.effectiveRole, "member");
  assert.equal(result.effectiveStatus, "active");
  assert.ok(result.statements.some(item => item.sql.includes("role=CASE WHEN linkup.community_members.membership_status='removed' THEN 'member'")));
});

test("accepting an invitation resets a removed former administrator to member", async () => {
  const result = await respondToInvitation({ priorMembershipStatus: "removed", priorRole: "admin" });
  assert.equal(result.status, 200);
  assert.equal(result.effectiveRole, "member");
  assert.equal(result.effectiveStatus, "active");
});

test("accepting an invitation preserves role for a membership that was not removed", async () => {
  const result = await respondToInvitation({ priorMembershipStatus: "pending", priorRole: "member" });
  assert.equal(result.status, 200);
  assert.equal(result.effectiveRole, "member");
  assert.equal(result.effectiveStatus, "active");
});
