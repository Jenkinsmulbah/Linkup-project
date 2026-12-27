process.env.NODE_ENV = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const fs = require("node:fs");
const path = require("node:path");
const { createWorkspaceRouter } = require("../src/workspace");

const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ownerId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const coLeadId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const inviteeId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

async function createApp({ manager, activeMember = false }) {
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use("/api/workspace", createWorkspaceRouter({
    pool: {
      async query(sql, params) {
        calls.push({ sql, params });
        if (sql.includes("FROM linkup.projects p LEFT JOIN linkup.project_team_members")) {
          return { rowCount: 1, rows: [{ owner_user_id: ownerId, is_owner: manager.is_owner, role: manager.role }] };
        }
        if (sql.includes("FROM linkup.users WHERE lower(username)")) {
          return { rowCount: 1, rows: [{ id: inviteeId }] };
        }
        if (sql.includes("FROM linkup.project_team_members WHERE project_id=$1 AND user_id=$2")) {
          return { rowCount: activeMember ? 1 : 0, rows: activeMember ? [{ user_id: inviteeId }] : [] };
        }
        throw new Error("Unexpected query: " + sql);
      },
      async connect() { throw new Error("Invitation must not open a transaction in this test."); }
    },
    requireAuth(req, _res, next) { req.auth = { user_id: manager.user_id }; next(); },
    asyncRoute(handler) { return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next); },
    async audit() {}
  }));
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = app.listen(0);
  await new Promise(resolve => server.once("listening", resolve));
  return { server, calls, base: "http://127.0.0.1:" + server.address().port };
}

async function close(app) {
  await new Promise((resolve, reject) => app.server.close(error => error ? reject(error) : resolve()));
}

test("a co-lead cannot invite another co-lead", async () => {
  const app = await createApp({ manager: { user_id: coLeadId, is_owner: false, role: "co_lead" } });
  try {
    const response = await fetch(app.base + "/api/workspace/projects/" + projectId + "/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "targetmember", role: "co_lead" })
    });
    assert.equal(response.status, 403);
    assert.match((await response.json()).error, /Only the project owner/);
    assert.equal(app.calls.some(call => call.sql.includes("INSERT INTO linkup.project_invitations")), false);
  } finally {
    await close(app);
  }
});

test("an active project member cannot receive a duplicate invitation", async () => {
  const app = await createApp({ manager: { user_id: ownerId, is_owner: true, role: "" }, activeMember: true });
  try {
    const response = await fetch(app.base + "/api/workspace/projects/" + projectId + "/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "targetmember", role: "member" })
    });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /already on the project team/);
    assert.equal(app.calls.some(call => call.sql.includes("INSERT INTO linkup.project_invitations")), false);
  } finally {
    await close(app);
  }
});

test("workspace collaboration listeners tolerate absent optional forms", () => {
  const source = fs.readFileSync(path.join(__dirname, "../../assets/js/workspace-client.js"), "utf8");
  for (const selector of ["#project-milestone-form", "#project-invite-form", "#project-ownership-submit"]) {
    assert.ok(source.includes('$("' + selector + '")?.addEventListener'), selector + " must be optional");
  }
});

 
test("workspace HTML contains every required project collaboration target", () => {
  const html = fs.readFileSync(path.join(__dirname, "../../workspace.html"), "utf8");
  for (const id of [
    "project-space-objectives",
    "project-space-milestones",
    "project-invite-panel",
    "project-lifecycle-actions",
    "project-applications-panel",
    "project-ownership-panel",
    "project-space-applications",
    "project-milestone-form",
    "project-invite-form",
    "project-ownership-submit",
    "project-ownership-accept"
  ]) {
    assert.ok(html.includes('id="' + id + '"'), "missing #" + id);
  }
});
