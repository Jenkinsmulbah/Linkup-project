process.env.NODE_ENV = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createMessagesRouter } = require("../src/messages");

const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const conversationId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

async function createApp() {
  const calls=[];
  const app=express();
  app.use("/api/messages",express.raw({type:"application/octet-stream",limit:"5mb"}));
  app.use(express.json());
  app.use("/api/messages",createMessagesRouter({
    pool:{async query(sql,params){calls.push({sql,params});if(sql.includes("FROM linkup.message_conversations"))return {rowCount:0,rows:[]};throw new Error("Unexpected query: "+sql);},async connect(){throw new Error("No transaction expected.");}},
    requireAuth(req,_res,next){req.auth={user_id:userId};next();},
    asyncRoute(handler){return(req,res,next)=>Promise.resolve(handler(req,res,next)).catch(next);},
    async audit(){}
  }));
  app.use((error,_req,res,_next)=>res.status(500).json({error:error.message}));
  const server=app.listen(0);await new Promise(resolve=>server.once("listening",resolve));
  return {server,calls,base:"http://127.0.0.1:"+server.address().port};
}

test("message attachment endpoint rejects unsupported file types",async()=>{
  const app=await createApp();
  try{
    const response=await fetch(app.base+"/api/messages/conversations/"+conversationId+"/attachments",{
      method:"POST",headers:{"content-type":"application/octet-stream","x-file-type":"text/html","x-file-name":"bad.html"},body:Buffer.from("<script>alert(1)</script>")
    });
    assert.equal(response.status,415);
    assert.deepEqual(await response.json(),{error:"This file type is not supported. Use an image, PDF, text file, DOCX document or voice recording."});
    assert.equal(app.calls.length,0);
  }finally{await new Promise((resolve,reject)=>app.server.close(error=>error?reject(error):resolve()));}
});

test("message attachment endpoint does not upload to an unauthorized conversation",async()=>{
  const app=await createApp();
  try{
    const response=await fetch(app.base+"/api/messages/conversations/"+conversationId+"/attachments",{
      method:"POST",headers:{"content-type":"application/octet-stream","x-file-type":"text/plain","x-file-name":"notes.txt"},body:Buffer.from("private notes")
    });
    assert.equal(response.status,404);
    assert.deepEqual(await response.json(),{error:"Conversation not found."});
    assert.equal(app.calls.length,1);
    assert.equal(app.calls[0].sql.includes("INSERT INTO linkup.message_attachments"),false);
  }finally{await new Promise((resolve,reject)=>app.server.close(error=>error?reject(error):resolve()));}
});
