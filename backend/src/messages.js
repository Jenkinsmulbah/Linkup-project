const express = require("express");
const { z } = require("zod");
const { rateLimit } = require("express-rate-limit");

function createMessagesRouter({ pool, requireAuth, asyncRoute, audit }) {
  const router = express.Router();
  router.use(requireAuth);

  // Messaging traffic is limited per authenticated account, not per public IP.
  // This prevents two members on the same carrier/Wi-Fi from consuming one another's allowance.
  const messagingLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 600,
    keyGenerator: req => req.auth.user_id,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Messaging is temporarily rate-limited for this account. Please wait briefly and try again.", code: "MESSAGING_RATE_LIMITED" }
  });
  router.use(messagingLimiter);

  const startSchema = z.object({ userId: z.string().uuid() }).strict();
  const messageSchema = z.object({ body: z.string().trim().min(1).max(4000), clientMessageId: z.string().uuid().optional() }).strict();
  const reportSchema = z.object({
    reason: z.enum(["spam", "harassment", "hate", "threats", "inappropriate", "other"]),
    details: z.string().trim().max(1000).default("")
  }).strict();

  async function isBlocked(a, b) {
    const result = await pool.query(
      "SELECT 1 FROM linkup.message_blocks WHERE (blocker_user_id=$1 AND blocked_user_id=$2) OR (blocker_user_id=$2 AND blocked_user_id=$1) LIMIT 1",
      [a, b]
    );
    return result.rowCount > 0;
  }

  async function getConversation(id, userId) {
    const result = await pool.query(
      "SELECT id, participant_one_id, participant_two_id FROM linkup.message_conversations WHERE id=$1 AND (participant_one_id=$2 OR participant_two_id=$2) AND closed_at IS NULL",
      [id, userId]
    );
    return result.rows[0] || null;
  }

  router.post("/presence", asyncRoute(async (req, res) => {
    await pool.query("UPDATE linkup.sessions SET last_seen_at=now() WHERE id=$1 AND revoked_at IS NULL", [req.auth.session_id]);
    res.set("Cache-Control", "no-store");
    res.json({active:true});
  }));

  router.get("/people", asyncRoute(async (req, res) => {
    const q = String(req.query.q || "").trim().slice(0, 80);
    const result = await pool.query(
      `SELECT u.id AS user_id, u.username, COALESCE(mp.display_name,u.username) AS display_name,
        mp.headline, mp.city, mp.country
       FROM linkup.connections c
       JOIN linkup.users u ON u.id = CASE WHEN c.requester_user_id=$1 THEN c.addressee_user_id ELSE c.requester_user_id END
       LEFT JOIN linkup.member_profiles mp ON mp.user_id=u.id
       WHERE c.status='accepted' AND (c.requester_user_id=$1 OR c.addressee_user_id=$1)
         AND u.status='active' AND u.id<>$1
         AND ($2='' OR concat_ws(' ',u.username,mp.display_name,mp.headline) ILIKE '%'||$2||'%')
       ORDER BY COALESCE(mp.display_name,u.username) LIMIT 50`,
      [req.auth.user_id, q]
    );
    res.set("Cache-Control", "no-store");
    res.json({ people: result.rows });
  }));

  router.get("/conversations", asyncRoute(async (req, res) => {
    // Backfill a direct-message thread for every accepted connection.
    await pool.query(
      `INSERT INTO linkup.message_conversations(participant_one_id,participant_two_id)
       SELECT LEAST(c.requester_user_id,c.addressee_user_id),GREATEST(c.requester_user_id,c.addressee_user_id)
       FROM linkup.connections c
       WHERE c.status='accepted' AND (c.requester_user_id=$1 OR c.addressee_user_id=$1)
       ON CONFLICT(participant_one_id,participant_two_id) DO NOTHING`,
      [req.auth.user_id]
    );
    const result = await pool.query(
      `SELECT c.id,
        other_user.id AS user_id, other_user.username,
        COALESCE(mp.display_name,other_user.username) AS display_name,
        mp.headline,
        EXISTS (SELECT 1 FROM linkup.sessions s WHERE s.user_id=other_user.id AND s.revoked_at IS NULL AND s.expires_at>now() AND s.last_seen_at>now()-interval '2 minutes') AS is_online,
        last_message.body AS last_message,
        last_message.created_at AS last_message_at,
        COALESCE(unread.count,0)::int AS unread_count,
        EXISTS (SELECT 1 FROM linkup.message_blocks b WHERE (b.blocker_user_id=$1 AND b.blocked_user_id=other_user.id) OR (b.blocker_user_id=other_user.id AND b.blocked_user_id=$1)) AS is_blocked
       FROM linkup.message_conversations c
       JOIN linkup.users other_user ON other_user.id =
         CASE WHEN c.participant_one_id=$1 THEN c.participant_two_id ELSE c.participant_one_id END
       LEFT JOIN linkup.member_profiles mp ON mp.user_id=other_user.id
       LEFT JOIN LATERAL (
         SELECT CASE WHEN m.deleted_at IS NULL THEN m.body ELSE 'Message deleted' END AS body, m.created_at
         FROM linkup.messages m WHERE m.conversation_id=c.id
         ORDER BY m.created_at DESC LIMIT 1
       ) last_message ON true
       LEFT JOIN LATERAL (
         SELECT count(*) AS count FROM linkup.messages m
         WHERE m.conversation_id=c.id
           AND m.sender_user_id<>$1
           AND m.deleted_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM linkup.message_read_receipts receipt
             WHERE receipt.message_id=m.id AND receipt.recipient_user_id=$1
           )
       ) unread ON true
       WHERE (c.participant_one_id=$1 OR c.participant_two_id=$1)
         AND c.closed_at IS NULL AND other_user.status='active'
       ORDER BY COALESCE(last_message.created_at,c.created_at) DESC LIMIT 100`,
      [req.auth.user_id]
    );
    res.set("Cache-Control", "no-store");
    res.json({ conversations: result.rows });
  }));

  router.post("/conversations", asyncRoute(async (req, res) => {
    const parsed = startSchema.safeParse(req.body);
    if (!parsed.success || parsed.data.userId === req.auth.user_id) {
      return res.status(400).json({ error: "Choose a valid member." });
    }
    const otherId = parsed.data.userId;
    const connection = await pool.query(
      `SELECT 1 FROM linkup.connections
       WHERE status='accepted' AND
       ((requester_user_id=$1 AND addressee_user_id=$2) OR (requester_user_id=$2 AND addressee_user_id=$1)) LIMIT 1`,
      [req.auth.user_id, otherId]
    );
    if (!connection.rowCount) return res.status(403).json({ error: "You can message members after they accept your connection request." });
    const active = await pool.query("SELECT 1 FROM linkup.users WHERE id=$1 AND status='active'", [otherId]);
    if (!active.rowCount) return res.status(404).json({ error: "Member not found." });
    if (await isBlocked(req.auth.user_id, otherId)) return res.status(403).json({ error: "Messaging is unavailable between these accounts." });
    const result = await pool.query(
      `INSERT INTO linkup.message_conversations(participant_one_id,participant_two_id)
       VALUES(LEAST($1::uuid,$2::uuid),GREATEST($1::uuid,$2::uuid))
       ON CONFLICT(participant_one_id,participant_two_id) DO UPDATE SET updated_at=now()
       RETURNING id`,
      [req.auth.user_id, otherId]
    );
    res.status(201).json({ conversationId: result.rows[0].id });
  }));

  router.get("/conversations/:id/messages", asyncRoute(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: "Invalid conversation." });
    const conversation = await getConversation(id.data, req.auth.user_id);
    if (!conversation) return res.status(404).json({ error: "Conversation not found." });
    const result = await pool.query(
      `SELECT m.id,m.sender_user_id,m.body,m.client_message_id,m.created_at,m.edited_at,m.deleted_at,
        COALESCE(mp.display_name,u.username) AS sender_name,
        a.id AS attachment_id,a.file_name AS attachment_name,a.mime_type AS attachment_type,a.size_bytes AS attachment_size
       FROM (
         SELECT * FROM linkup.messages
         WHERE conversation_id=$1 ORDER BY created_at DESC LIMIT 80
       ) m
       JOIN linkup.users u ON u.id=m.sender_user_id
       LEFT JOIN linkup.member_profiles mp ON mp.user_id=u.id
       LEFT JOIN linkup.message_attachments a ON a.message_id=m.id
       ORDER BY m.created_at ASC`,
      [id.data]
    );
    const incomingMessageIds = result.rows
      .filter(message => message.sender_user_id !== req.auth.user_id && !message.deleted_at)
      .map(message => message.id);
    if (incomingMessageIds.length) {
      await pool.query(
        `INSERT INTO linkup.message_read_receipts (message_id, recipient_user_id)
         SELECT m.id, $2
         FROM linkup.messages m
         WHERE m.conversation_id=$1 AND m.id=ANY($3::uuid[])
           AND m.sender_user_id<>$2 AND m.deleted_at IS NULL
         ON CONFLICT (message_id, recipient_user_id) DO NOTHING`,
        [id.data, req.auth.user_id, incomingMessageIds]
      );
    }
    res.set("Cache-Control", "no-store");
    res.json({ messages: result.rows });
  }));

  router.post("/conversations/:id/messages", rateLimit({
    windowMs: 60 * 1000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false,
    message: { error: "You are sending messages too quickly. Wait a moment and try again." }
  }), asyncRoute(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const parsed = messageSchema.safeParse(req.body);
    if (!id.success || !parsed.success) return res.status(400).json({ error: "Write a message of up to 4,000 characters." });
    const conversation = await getConversation(id.data, req.auth.user_id);
    if (!conversation) return res.status(404).json({ error: "Conversation not found." });
    const otherId = conversation.participant_one_id === req.auth.user_id
      ? conversation.participant_two_id : conversation.participant_one_id;
    if (await isBlocked(req.auth.user_id, otherId)) return res.status(403).json({ error: "Messaging is unavailable between these accounts." });
    const client = await pool.connect();
    let sent;
    try {
      await client.query("BEGIN");
      const result = await client.query(
        "INSERT INTO linkup.messages(conversation_id,sender_user_id,body,client_message_id) VALUES($1,$2,$3,$4) RETURNING id,sender_user_id,body,created_at,client_message_id",
        [id.data, req.auth.user_id, parsed.data.body, parsed.data.clientMessageId || null]
      );
      await client.query(
        "INSERT INTO linkup.notifications(user_id,actor_user_id,notification_type,title,body,resource_id) VALUES($1,$2,'direct_message','New message',$3,$4)",
        [otherId, req.auth.user_id, parsed.data.body.slice(0, 180), id.data]
      );
      await client.query("UPDATE linkup.message_conversations SET updated_at=now() WHERE id=$1", [id.data]);
      const realtimeEvent = {
        type:"direct_message",
        conversationId:id.data,
        recipients:[req.auth.user_id,otherId],
        message: { ...result.rows[0], sender_name: "You" }
      };
      const realtimePayload = JSON.stringify(realtimeEvent);
      // PostgreSQL NOTIFY payloads are limited to about 8 KB. Keep large
      // messages deliverable; those clients will reconcile through the API.
      const safePayload = Buffer.byteLength(realtimePayload, "utf8") <= 7500
        ? realtimePayload
        : JSON.stringify({ type:"direct_message", conversationId:id.data, recipients:[req.auth.user_id,otherId] });
      await client.query("SELECT pg_notify('linkup_realtime',$1)", [safePayload]);
      await audit(client, { actorUserId: req.auth.user_id, subjectUserId: otherId, eventType: "workspace.direct_message_sent", req, metadata: { conversation_id: id.data, message_id: result.rows[0].id } });
      await client.query("COMMIT");
      sent = result.rows[0];
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch (_) {}
      throw error;
    } finally {
      client.release();
    }
    res.status(201).json({ message: { ...sent, sender_name: "You" } });
  }));


  router.post("/conversations/:id/messages/:messageId/displayed", asyncRoute(async (req, res) => {
    const conversationId = z.string().uuid().safeParse(req.params.id);
    const messageId = z.string().uuid().safeParse(req.params.messageId);
    const parsed = z.object({ clientMessageId:z.string().uuid(), visibility:z.enum(["visible","hidden","prerender"]).default("visible"), network:z.enum(["wifi","mobile"]).default("wifi") }).strict().safeParse(req.body);
    if (!conversationId.success || !messageId.success || !parsed.success) return res.status(400).json({error:"Invalid rendered-message acknowledgement."});
    const found = await pool.query("SELECT m.id,m.client_message_id,m.sender_user_id FROM linkup.messages m JOIN linkup.message_conversations c ON c.id=m.conversation_id WHERE m.id=$1 AND m.conversation_id=$2 AND (c.participant_one_id=$3 OR c.participant_two_id=$3) AND c.closed_at IS NULL AND m.sender_user_id<>$3", [messageId.data,conversationId.data,req.auth.user_id]);
    if (!found.rowCount || found.rows[0].client_message_id !== parsed.data.clientMessageId) return res.status(404).json({error:"Message not found for this acknowledgement."});
    await pool.query("INSERT INTO linkup.message_display_acks(message_id,recipient_user_id,client_message_id,recipient_visibility,recipient_network) VALUES($1,$2,$3,$4,$5) ON CONFLICT(message_id,recipient_user_id) DO UPDATE SET client_message_id=EXCLUDED.client_message_id,recipient_visibility=EXCLUDED.recipient_visibility,recipient_network=EXCLUDED.recipient_network,rendered_at=now()", [messageId.data,req.auth.user_id,parsed.data.clientMessageId,parsed.data.visibility,parsed.data.network]);
    const event = {type:"message_displayed",conversationId:conversationId.data,messageId:messageId.data,clientMessageId:parsed.data.clientMessageId,visibility:parsed.data.visibility,network:parsed.data.network,recipients:[found.rows[0].sender_user_id]};
    await pool.query("SELECT pg_notify('linkup_realtime',$1)", [JSON.stringify(event)]);
    res.set("Cache-Control","no-store"); res.json({acknowledged:true});
  }));

  const attachmentTypes = new Set([
    "image/jpeg","image/png","image/webp","application/pdf","text/plain",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "audio/webm","audio/mp4","audio/ogg","audio/mpeg"
  ]);
  const maxAttachmentBytes = 5 * 1024 * 1024;

  router.post("/conversations/:id/attachments", rateLimit({
    windowMs:60*1000,limit:5,standardHeaders:"draft-8",legacyHeaders:false,
    message:{error:"You are uploading too quickly. Wait a moment and try again."}
  }), asyncRoute(async(req,res) => {
    const id=z.string().uuid().safeParse(req.params.id);
    if(!id.success||!Buffer.isBuffer(req.body)||!req.body.length||req.body.length>maxAttachmentBytes) {
      return res.status(400).json({error:"Choose a file smaller than 5 MB."});
    }
    const mimeType=String(req.get("X-File-Type")||"").toLowerCase();
    if(!attachmentTypes.has(mimeType)) return res.status(415).json({error:"This file type is not supported. Use an image, PDF, text file, DOCX document or voice recording."});
    let fileName=String(req.get("X-File-Name")||"attachment");
    try { fileName=decodeURIComponent(fileName); } catch { return res.status(400).json({error:"Invalid file name."}); }
    fileName=fileName.replace(/[\\/\u0000-\u001f\u007f]/g,"_").trim().slice(0,120)||"attachment";
    const conversation=await getConversation(id.data,req.auth.user_id);
    if(!conversation) return res.status(404).json({error:"Conversation not found."});
    const otherId=conversation.participant_one_id===req.auth.user_id?conversation.participant_two_id:conversation.participant_one_id;
    if(await isBlocked(req.auth.user_id,otherId)) return res.status(403).json({error:"Messaging is unavailable between these accounts."});
    const client=await pool.connect();
    let uploaded;
    try {
      await client.query("BEGIN");
      const message=await client.query(
        "INSERT INTO linkup.messages(conversation_id,sender_user_id,body) VALUES($1,$2,$3) RETURNING id,sender_user_id,body,created_at",
        [id.data,req.auth.user_id,"Attachment: "+fileName]
      );
      const attachment=await client.query(
        "INSERT INTO linkup.message_attachments(message_id,conversation_id,uploaded_by_user_id,file_name,mime_type,size_bytes,content) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,file_name,mime_type,size_bytes",
        [message.rows[0].id,id.data,req.auth.user_id,fileName,mimeType,req.body.length,req.body]
      );
      await client.query(
        "INSERT INTO linkup.notifications(user_id,actor_user_id,notification_type,title,body,resource_id) VALUES($1,$2,'direct_message','New message',$3,$4)",
        [otherId,req.auth.user_id,"Shared a file: "+fileName,id.data]
      );
      await client.query("UPDATE linkup.message_conversations SET updated_at=now() WHERE id=$1",[id.data]);
      await audit(client,{actorUserId:req.auth.user_id,subjectUserId:otherId,eventType:"workspace.direct_message_attachment_sent",req,metadata:{conversation_id:id.data,message_id:message.rows[0].id,attachment_id:attachment.rows[0].id,size_bytes:req.body.length}});
      await client.query("SELECT pg_notify('linkup_realtime',$1)",[JSON.stringify({
        type:"direct_message",
        conversationId:id.data,
        recipients:[req.auth.user_id,otherId],
        message: { ...message.rows[0], sender_name: "You", attachment_id: attachment.rows[0].id,
          attachment_name: attachment.rows[0].file_name, attachment_type: attachment.rows[0].mime_type,
          attachment_size: attachment.rows[0].size_bytes }
      })]);
      await client.query("COMMIT");
      uploaded={message:message.rows[0],attachment:attachment.rows[0]};
    } catch(error) {
      try { await client.query("ROLLBACK"); } catch (_) {}
      throw error;
    } finally { client.release(); }
    res.status(201).json({ ...uploaded, message: { ...uploaded.message, sender_name: "You",
      attachment_id: uploaded.attachment.id, attachment_name: uploaded.attachment.file_name,
      attachment_type: uploaded.attachment.mime_type, attachment_size: uploaded.attachment.size_bytes } });
  }));

  router.get("/attachments/:id", asyncRoute(async(req,res) => {
    const id=z.string().uuid().safeParse(req.params.id);
    if(!id.success) return res.status(400).json({error:"Invalid attachment."});
    const result=await pool.query(
      "SELECT a.file_name,a.mime_type,a.size_bytes,a.content FROM linkup.message_attachments a JOIN linkup.message_conversations c ON c.id=a.conversation_id JOIN linkup.messages m ON m.id=a.message_id WHERE a.id=$1 AND (c.participant_one_id=$2 OR c.participant_two_id=$2) AND c.closed_at IS NULL AND m.deleted_at IS NULL",
      [id.data,req.auth.user_id]
    );
    if(!result.rowCount) return res.status(404).json({error:"Attachment not found."});
    const file=result.rows[0];
    const safeName=file.file_name.replace(/[^A-Za-z0-9._ -]/g,"_").replace(/["\\]/g,"_").slice(0,120)||"attachment";
    const inlineImage = req.query.inline === "1" && ["image/jpeg","image/png","image/webp"].includes(String(file.mime_type).toLowerCase());
    res.set("Content-Type",file.mime_type);
    res.set("Content-Length",String(file.size_bytes));
    const inlineAudio = req.query.inline === "1" && ["audio/webm","audio/mp4","audio/ogg","audio/mpeg"].includes(String(file.mime_type).toLowerCase());
    res.set("Content-Disposition", ((inlineImage || inlineAudio) ? "inline" : "attachment") + "; filename=\"" + safeName + "\"");
    res.set("X-Content-Type-Options","nosniff");
    res.set("Cache-Control","private, no-store");
    res.send(file.content);
  }));

  router.delete("/messages/:id", asyncRoute(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: "Invalid message." });
    const result = await pool.query(
      "UPDATE linkup.messages SET body='Message deleted',deleted_at=now() WHERE id=$1 AND sender_user_id=$2 AND deleted_at IS NULL RETURNING id",
      [id.data, req.auth.user_id]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Message not found or cannot be deleted." });
    await pool.query("DELETE FROM linkup.message_attachments WHERE message_id=$1",[id.data]);
    res.json({ message: "Message deleted." });
  }));

  router.post("/blocks/:userId", asyncRoute(async (req, res) => {
    const userId = z.string().uuid().safeParse(req.params.userId);
    if (!userId.success || userId.data === req.auth.user_id) return res.status(400).json({ error: "Invalid member." });
    const target = await pool.query("SELECT 1 FROM linkup.users WHERE id=$1 AND status='active'", [userId.data]);
    if (!target.rowCount) return res.status(404).json({ error: "Member not found." });
    await pool.query(
      "INSERT INTO linkup.message_blocks(blocker_user_id,blocked_user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [req.auth.user_id, userId.data]
    );
    await audit(pool, { actorUserId: req.auth.user_id, subjectUserId: userId.data, eventType: "workspace.member_blocked", req });
    res.json({ message: "Member blocked. Messaging between these accounts is disabled." });
  }));

  router.delete("/blocks/:userId", asyncRoute(async (req, res) => {
    const userId = z.string().uuid().safeParse(req.params.userId);
    if (!userId.success) return res.status(400).json({ error: "Invalid member." });
    await pool.query("DELETE FROM linkup.message_blocks WHERE blocker_user_id=$1 AND blocked_user_id=$2", [req.auth.user_id, userId.data]);
    res.json({ message: "Member unblocked." });
  }));

  router.post("/messages/:id/report", asyncRoute(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const parsed = reportSchema.safeParse(req.body);
    if (!id.success || !parsed.success) return res.status(400).json({ error: "Choose a valid report reason." });
    const message = await pool.query(
      `SELECT m.conversation_id,m.sender_user_id,c.participant_one_id,c.participant_two_id
       FROM linkup.messages m JOIN linkup.message_conversations c ON c.id=m.conversation_id
       WHERE m.id=$1 AND (c.participant_one_id=$2 OR c.participant_two_id=$2)`,
      [id.data, req.auth.user_id]
    );
    if (!message.rowCount) return res.status(404).json({ error: "Message not found." });
    if (message.rows[0].sender_user_id === req.auth.user_id) return res.status(400).json({ error: "You cannot report your own message." });
    await pool.query(
      "INSERT INTO linkup.message_reports(message_id,conversation_id,reporter_user_id,reported_user_id,reason,details) VALUES($1,$2,$3,$4,$5,$6)",
      [id.data, message.rows[0].conversation_id, req.auth.user_id, message.rows[0].sender_user_id, parsed.data.reason, parsed.data.details]
    );
    await audit(pool, { actorUserId: req.auth.user_id, subjectUserId: message.rows[0].sender_user_id, eventType: "workspace.direct_message_reported", req, metadata: { message_id: id.data } });
    res.status(201).json({ message: "Report submitted for review." });
  }));

  return router;
}

module.exports = { createMessagesRouter };
