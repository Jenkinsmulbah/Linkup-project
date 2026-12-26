process.env.NODE_ENV = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createWorkspaceRouter } = require("../src/workspace");

const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const memberId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

async function createApp(canAccess) {
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use("/api/workspace", createWorkspaceRouter({
    pool: {
      async query(sql, params) {
        calls.push({sql,params});
        if (sql.includes("FROM linkup.projects p WHERE p.id=$1")) {
          return {rowCount:1,rows:[{id:projectId,owner_user_id:"cccccccc-cccc-4ccc-8ccc-cccccccccccc",visibility:"private",status:"in_progress",can_access:canAccess}]};
        }
        throw new Error("Unexpected query: "+sql);
      },
      async connect() { throw new Error("Unexpected transaction."); }
    },
    requireAuth(req,_res,next) { req.auth={user_id:memberId};next(); },
    asyncRoute(handler) { return (req,res,next)=>Promise.resolve(handler(req,res,next)).catch(next); },
    async audit() {}
  }));
  app.use((error,_req,res,_next)=>res.status(500).json({error:error.message}));
  const server=app.listen(0);
  await new Promise(resolve=>server.once("listening",resolve));
  return {server,calls,base:"http://127.0.0.1:"+server.address().port};
}

test("non-team members cannot read project team or private discussion", async () => {
  const app=await createApp(false);
  try {
    const team=await fetch(app.base+"/api/workspace/projects/"+projectId+"/team");
    const discussion=await fetch(app.base+"/api/workspace/projects/"+projectId+"/discussion");
    assert.equal(team.status,403);
    assert.equal(discussion.status,403);
    assert.equal(app.calls.length,2);
    assert.ok(app.calls.every(x=>x.sql.includes("EXISTS")));
  } finally {
    await new Promise((resolve,reject)=>app.server.close(error=>error?reject(error):resolve()));
  }
});

test("non-team members cannot post into a private project discussion", async () => {
  const app=await createApp(false);
  try {
    const response=await fetch(app.base+"/api/workspace/projects/"+projectId+"/discussion",{
      method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"This should not be stored."})
    });
    assert.equal(response.status,403);
    assert.deepEqual(await response.json(),{error:"Only approved project team members can post in this discussion."});
    assert.equal(app.calls.length,1);
    assert.equal(app.calls.some(x=>x.sql.includes("INSERT INTO linkup.project_team_messages")),false);
  } finally {
    await new Promise((resolve,reject)=>app.server.close(error=>error?reject(error):resolve()));
  }
});
