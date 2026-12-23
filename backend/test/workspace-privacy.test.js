process.env.NODE_ENV = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createWorkspaceRouter } = require("../src/workspace");

test("members who disable profile discovery cannot receive direct connection requests", async () => {
  const queries = [];
  const pool = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.includes("FROM linkup.users u") && sql.includes("member_profiles")) {
        return { rowCount: 0, rows: [] };
      }
      throw new Error("Unexpected database query in privacy test.");
    }
  };

  const app = express();
  app.use(express.json());
  app.use("/api/workspace", createWorkspaceRouter({
    pool,
    requireAuth(req, _res, next) {
      req.auth = { user_id: "11111111-1111-4111-8111-111111111111" };
      next();
    },
    asyncRoute(handler) {
      return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
    },
    async audit() {}
  }));
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));

  const server = app.listen(0);
  try {
    await new Promise(resolve => server.once("listening", resolve));
    const address = server.address();
    const response = await fetch(`http://127.0.0.1:${address.port}/api/workspace/connections`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId: "22222222-2222-4222-8222-222222222222" })
    });

    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "That member could not be found." });
    assert.equal(queries.length, 1);
    assert.match(queries[0].sql, /LEFT JOIN linkup\.member_profiles mp ON mp\.user_id = u\.id/);
    assert.match(queries[0].sql, /COALESCE\(mp\.discoverable, true\) = true/);
    assert.match(queries[0].sql, /COALESCE\(mp\.open_to_collaborate, true\) = true/);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
