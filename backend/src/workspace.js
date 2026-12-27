const express = require("express");
const { z } = require("zod");
const { rateLimit } = require("express-rate-limit");
const { putProfilePhoto, deleteProfilePhoto, storageConfigured } = require("./profile-storage");
const { randomUUID } = require("crypto");

const profileSchema = z.object({
  displayName: z.string().trim().min(1).max(80),
  headline: z.string().trim().max(120).default(""),
  bio: z.string().trim().max(600).default(""),
  city: z.string().trim().max(80).default(""),
  country: z.string().trim().max(80).default(""),
  skills: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  interests: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  goals: z.array(z.string().trim().min(1).max(100)).max(10).default([]),
  discoverable: z.boolean().default(true),
  openToCollaborate: z.boolean().default(true)
}).strict();

const projectSchema = z.object({
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().max(240).default(""),
  description: z.string().trim().max(2000).default(""),
  status: z.enum(["draft", "open", "in_progress", "completed", "paused"]).default("draft"),
  visibility: z.enum(["private", "public"]).default("private"),
  skillsNeeded: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  objective: z.string().trim().max(1200).default(""),
  expectedOutcome: z.string().trim().max(1200).default("")
}).strict();

const communitySchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(600).default(""),
  category: z.string().trim().min(2).max(50),
  visibility: z.enum(["public", "private"]).default("public"),
  privateVisibility: z.enum(["hidden", "discoverable"]).default("hidden"),
  rules: z.string().trim().max(4000).default("")
}).strict();

const responseSchema = z.object({ status: z.enum(["accepted", "declined"]) });
const connectionSchema = z.object({ userId: z.string().uuid() });

function createWorkspaceRouter({ pool, requireAuth, asyncRoute, audit }) {
  const router = express.Router();
  router.use(requireAuth);

  async function ensureProfile(userId) {
    await pool.query(
      `INSERT INTO linkup.member_profiles (user_id, display_name)
       SELECT id, username FROM linkup.users WHERE id = $1
       ON CONFLICT (user_id) DO NOTHING`,
      [userId]
    );
  }

  const profileSelect = `
    SELECT mp.user_id, mp.display_name, mp.headline, mp.bio, mp.city, mp.country,
      mp.skills, mp.interests, mp.goals, mp.discoverable, mp.open_to_collaborate,
      mp.updated_at, mp.profile_photo_updated_at, (mp.profile_photo_key IS NOT NULL) AS has_profile_photo, CASE WHEN mp.profile_photo_key IS NOT NULL AND mp.discoverable THEN '/api/public/people/' || mp.user_id || '/avatar?v=' || COALESCE(extract(epoch FROM mp.profile_photo_updated_at)::bigint,0) END AS profile_photo_url, u.username, u.email, u.created_at AS member_since
    FROM linkup.member_profiles mp
    JOIN linkup.users u ON u.id = mp.user_id
    WHERE mp.user_id = $1
  `;

  router.get("/overview", asyncRoute(async (req, res) => {
    await ensureProfile(req.auth.user_id);
    const [profile, stats] = await Promise.all([
      pool.query(profileSelect, [req.auth.user_id]),
      pool.query(
        `SELECT
          (SELECT count(*)::int FROM linkup.projects WHERE owner_user_id = $1) AS projects,
          (SELECT count(*)::int FROM linkup.connections WHERE status = 'accepted' AND (requester_user_id = $1 OR addressee_user_id = $1)) AS connections,
          (SELECT count(*)::int FROM linkup.connections WHERE status = 'pending' AND addressee_user_id = $1) AS incoming_requests,
          (SELECT count(*)::int FROM linkup.notifications WHERE user_id = $1 AND read_at IS NULL AND notification_type <> 'direct_message') AS unread_notifications`,
        [req.auth.user_id]
      )
    ]);
    res.set("Cache-Control", "no-store");
    res.json({ profile: profile.rows[0], stats: stats.rows[0] });
  }));


  router.post("/profile/photo", rateLimit({ windowMs: 60 * 60 * 1000, limit: 10, standardHeaders: "draft-8", legacyHeaders: false }), asyncRoute(async (req, res) => {
    if (!storageConfigured()) return res.status(503).json({ error: "Profile photo storage is not configured yet." });
    await ensureProfile(req.auth.user_id);
    if (!Buffer.isBuffer(req.body) || !req.body.length || req.body.length > 5 * 1024 * 1024) return res.status(400).json({ error: "Choose an image smaller than 5 MB." });
    const type = String(req.get("X-File-Type") || "").toLowerCase();
    const bytes = req.body;
    const valid = (type === "image/jpeg" && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
      || (type === "image/png" && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))
      || (type === "image/webp" && bytes.toString("ascii",0,4) === "RIFF" && bytes.toString("ascii",8,12) === "WEBP");
    if (!valid) return res.status(415).json({ error: "Use a valid JPEG, PNG or WebP image." });
    const extension = type === "image/jpeg" ? "jpg" : type === "image/png" ? "png" : "webp";
    const key = "profile-photos/" + req.auth.user_id + "/" + randomUUID() + "." + extension;
    const previous = await pool.query("SELECT profile_photo_key FROM linkup.member_profiles WHERE user_id=$1", [req.auth.user_id]);
    await putProfilePhoto(key, bytes, type);
    try {
      await pool.query("UPDATE linkup.member_profiles SET profile_photo_key=$1, profile_photo_updated_at=now(), updated_at=now() WHERE user_id=$2", [key, req.auth.user_id]);
    } catch (error) {
      await deleteProfilePhoto(key).catch(() => {});
      throw error;
    }
    if (previous.rows[0]?.profile_photo_key) await deleteProfilePhoto(previous.rows[0].profile_photo_key).catch(error => console.error("Old profile photo cleanup failed:", error.message));
    const updated = await pool.query("SELECT profile_photo_updated_at,discoverable FROM linkup.member_profiles WHERE user_id=$1", [req.auth.user_id]);
    const photoUrl = updated.rows[0].discoverable ? "/api/public/people/" + req.auth.user_id + "/avatar?v=" + Math.floor(new Date(updated.rows[0].profile_photo_updated_at).getTime()/1000) : null;
    res.set("Cache-Control", "no-store");
    res.json({ profile_photo_url: photoUrl, has_profile_photo: true, message: "Profile photo updated." });
  }));

  router.delete("/profile/photo", asyncRoute(async (req, res) => {
    await ensureProfile(req.auth.user_id);
    const previous = await pool.query("UPDATE linkup.member_profiles SET profile_photo_key=NULL, profile_photo_updated_at=NULL, updated_at=now() WHERE user_id=$1 RETURNING profile_photo_key", [req.auth.user_id]);
    if (previous.rows[0]?.profile_photo_key) await deleteProfilePhoto(previous.rows[0].profile_photo_key).catch(error => console.error("Profile photo cleanup failed:", error.message));
    res.set("Cache-Control", "no-store");
    res.json({ profile_photo_url: null, has_profile_photo: false, message: "Profile photo removed." });
  }));

  router.get("/profile", asyncRoute(async (req, res) => {
    await ensureProfile(req.auth.user_id);
    const result = await pool.query(profileSelect, [req.auth.user_id]);
    res.set("Cache-Control", "no-store");
    res.json({ profile: result.rows[0] });
  }));

  router.post("/profile", asyncRoute(async (req, res) => {
    const parsed = profileSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Check the profile fields and try again." });
    const p = parsed.data;
    const result = await pool.query(
      `INSERT INTO linkup.member_profiles
        (user_id, display_name, headline, bio, city, country, skills, interests, goals, discoverable, open_to_collaborate)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (user_id) DO UPDATE SET
        display_name = EXCLUDED.display_name, headline = EXCLUDED.headline, bio = EXCLUDED.bio,
        city = EXCLUDED.city, country = EXCLUDED.country, skills = EXCLUDED.skills,
        interests = EXCLUDED.interests, goals = EXCLUDED.goals,
        discoverable = EXCLUDED.discoverable, open_to_collaborate = EXCLUDED.open_to_collaborate,
        updated_at = now()
       RETURNING user_id, display_name, headline, bio, city, country, skills, interests, goals,
        discoverable, open_to_collaborate, updated_at, (profile_photo_key IS NOT NULL) AS has_profile_photo,
        profile_photo_updated_at, CASE WHEN profile_photo_key IS NOT NULL AND discoverable THEN '/api/public/people/' || user_id || '/avatar?v=' || COALESCE(extract(epoch FROM profile_photo_updated_at)::bigint,0) END AS profile_photo_url`,
      [req.auth.user_id, p.displayName, p.headline, p.bio, p.city, p.country, p.skills, p.interests, p.goals, p.discoverable, p.openToCollaborate]
    );
    await audit(pool, { actorUserId: req.auth.user_id, subjectUserId: req.auth.user_id, eventType: "workspace.profile_updated", req });
    res.json({ profile: result.rows[0], message: "Profile saved." });
  }));

  router.get("/discover", asyncRoute(async (req, res) => {
    const q = String(req.query.q || "").trim().slice(0, 80);
    const result = await pool.query(
      `SELECT mp.user_id, mp.display_name, mp.headline, mp.bio, mp.city, mp.country,
        mp.skills, mp.interests, mp.goals, mp.open_to_collaborate, u.username,
        connection.id AS connection_id, connection.status AS connection_status,
        connection.requester_user_id AS connection_requester_id
       FROM linkup.member_profiles mp
       JOIN linkup.users u ON u.id = mp.user_id
       LEFT JOIN LATERAL (
         SELECT c.id,c.status,c.requester_user_id FROM linkup.connections c
         WHERE (c.requester_user_id=$1 AND c.addressee_user_id=u.id)
            OR (c.requester_user_id=u.id AND c.addressee_user_id=$1)
         ORDER BY c.created_at DESC LIMIT 1
       ) connection ON true
       WHERE mp.discoverable = true AND u.status = 'active' AND u.id <> $1::uuid
         AND lower(u.username) <> lower((SELECT self.username FROM linkup.users self WHERE self.id = $1::uuid))
         AND ($2 = '' OR concat_ws(' ', mp.display_name, mp.headline, mp.bio, mp.city, mp.country,
           array_to_string(mp.skills, ' '), array_to_string(mp.interests, ' '), array_to_string(mp.goals, ' '))
           ILIKE '%' || $2 || '%')
       ORDER BY mp.open_to_collaborate DESC, mp.updated_at DESC
       LIMIT 40`,
      [req.auth.user_id, q]
    );
    res.set("Cache-Control", "no-store");
    res.json({ people: result.rows });
  }));

  router.get("/projects", asyncRoute(async (req, res) => {
    const result = await pool.query(
      `SELECT id, title, summary, description, status, visibility, skills_needed, created_at, updated_at
       FROM linkup.projects WHERE owner_user_id = $1 ORDER BY updated_at DESC LIMIT 50`,
      [req.auth.user_id]
    );
    res.json({ projects: result.rows });
  }));

  router.get("/discover/projects", asyncRoute(async (req, res) => {
    const q = String(req.query.q || "").trim().slice(0, 80);
    const result = await pool.query(
      `SELECT p.id, p.owner_user_id, p.title, p.summary, p.description, p.objective, p.expected_outcome, p.status, p.skills_needed, p.created_at,
        mp.display_name AS owner_name, mp.headline AS owner_headline,
        (SELECT tm.membership_status FROM linkup.project_team_members tm WHERE tm.project_id=p.id AND tm.user_id=$1) AS membership_status
       FROM linkup.projects p
       JOIN linkup.users u ON u.id = p.owner_user_id AND u.status = 'active'
       LEFT JOIN linkup.member_profiles mp ON mp.user_id = p.owner_user_id
       WHERE p.visibility = 'public' AND p.status = 'open' AND p.archived_at IS NULL AND p.owner_user_id <> $1
         AND ($2 = '' OR concat_ws(' ', p.title, p.summary, p.description, array_to_string(p.skills_needed, ' '))
           ILIKE '%' || $2 || '%')
       ORDER BY p.created_at DESC LIMIT 40`,
      [req.auth.user_id, q]
    );
    res.json({ projects: result.rows });
  }));

  router.post("/projects", asyncRoute(async (req, res) => {
    const parsed = projectSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Check the project details and try again." });
    const p = parsed.data;
    const result = await pool.query(
      `INSERT INTO linkup.projects (owner_user_id, title, summary, description, objective, expected_outcome, status, visibility, skills_needed)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING id, title, summary, description, objective, expected_outcome, status, visibility, skills_needed, created_at, updated_at`,
      [req.auth.user_id, p.title, p.summary, p.description, p.objective, p.expectedOutcome, p.status, p.visibility, p.skillsNeeded]
    );
    await audit(pool, { actorUserId: req.auth.user_id, subjectUserId: req.auth.user_id, eventType: "workspace.project_created", req, metadata: { project_id: result.rows[0].id } });
    res.status(201).json({ project: result.rows[0], message: "Project created." });
  }));




  // Phase 2.4 — structured applications, invitations, roles, milestones and ownership records.
  const applicationSchema = z.object({
    motivation: z.string().trim().min(20).max(2000),
    skills: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
    experience: z.string().trim().max(2000).default(""),
    contribution: z.string().trim().min(10).max(2000)
  }).strict();
  const inviteSchema = z.object({ username: z.string().trim().min(3).max(30), role: z.enum(["member","co_lead"]).default("member") }).strict();
  const milestoneSchema = z.object({
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().max(1000).default(""),
    dueDate: z.string().date().nullable().optional(),
    status: z.enum(["not_started","in_progress","completed"]).default("not_started")
  }).strict();
  const acknowledgementSchema = z.object({
    version: z.literal("1"),
    accepted: z.literal(true)
  }).strict();

  async function getProjectManager(projectId,userId) {
    const result=await pool.query(
      "SELECT p.owner_user_id, (p.owner_user_id=$2) AS is_owner, COALESCE(tm.role,'') AS role FROM linkup.projects p LEFT JOIN linkup.project_team_members tm ON tm.project_id=p.id AND tm.user_id=$2 AND tm.membership_status='active' WHERE p.id=$1",
      [projectId,userId]
    );
    const row=result.rows[0];
    return row ? {...row, can_manage: row.is_owner || row.role==="co_lead"} : null;
  }

  router.post("/projects/:id/applications", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id), parsed=applicationSchema.safeParse(req.body);
    if(!id.success||!parsed.success) return res.status(400).json({error:"Complete the application fields. Motivation must be at least 20 characters and contribution at least 10."});
    const client=await pool.connect();
    try{
      await client.query("BEGIN");
      const project=await client.query("SELECT id,owner_user_id FROM linkup.projects WHERE id=$1 AND visibility='public' AND status='open' AND archived_at IS NULL FOR UPDATE",[id.data]);
      if(!project.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"This project is not accepting applications."});}
      if(project.rows[0].owner_user_id===req.auth.user_id){await client.query("ROLLBACK");return res.status(409).json({error:"You cannot apply to your own project."});}
      const member=await client.query("SELECT membership_status FROM linkup.project_team_members WHERE project_id=$1 AND user_id=$2 FOR UPDATE",[id.data,req.auth.user_id]);
      if(member.rows[0]?.membership_status==="active"){await client.query("ROLLBACK");return res.status(409).json({error:"You are already a member of this project."});}
      const existing=await client.query("SELECT id,status FROM linkup.project_applications WHERE project_id=$1 AND applicant_user_id=$2 FOR UPDATE",[id.data,req.auth.user_id]);
      if(existing.rows[0]?.status==="submitted"){await client.query("ROLLBACK");return res.status(409).json({error:"You already have an application under review."});}
      const a=parsed.data;
      const result=await client.query(
        "INSERT INTO linkup.project_applications(project_id,applicant_user_id,motivation,skills,experience,proposed_contribution,status) VALUES($1,$2,$3,$4,$5,$6,'submitted') ON CONFLICT(project_id,applicant_user_id) DO UPDATE SET motivation=EXCLUDED.motivation,skills=EXCLUDED.skills,experience=EXCLUDED.experience,proposed_contribution=EXCLUDED.proposed_contribution,status='submitted',reviewed_at=NULL,updated_at=now() RETURNING id,status",
        [id.data,req.auth.user_id,a.motivation,a.skills,a.experience,a.contribution]
      );
      await client.query("INSERT INTO linkup.notifications(user_id,actor_user_id,notification_type,title,body,resource_id) VALUES($1,$2,'project_application','New project application','A member applied to join your project.',$3)",[project.rows[0].owner_user_id,req.auth.user_id,id.data]);
      await audit(client,{actorUserId:req.auth.user_id,subjectUserId:project.rows[0].owner_user_id,eventType:"workspace.project_application_submitted",req,metadata:{project_id:id.data,application_id:result.rows[0].id}});
      await client.query("COMMIT");
      res.status(201).json({application:result.rows[0],message:"Your application has been submitted."});
    }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  }));

  router.get("/projects/:id/applications", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    if(!id.success) return res.status(400).json({error:"Invalid project."});
    const manager=await getProjectManager(id.data,req.auth.user_id);
    if(!manager) return res.status(404).json({error:"Project not found."});
    if(!manager.is_owner) return res.status(403).json({error:"Only the project owner can review applications."});
    const result=await pool.query(
      "SELECT a.id,a.applicant_user_id,a.motivation,a.skills,a.experience,a.proposed_contribution,a.status,a.created_at,a.reviewed_at,COALESCE(mp.display_name,u.username) AS applicant_name,u.username FROM linkup.project_applications a JOIN linkup.users u ON u.id=a.applicant_user_id LEFT JOIN linkup.member_profiles mp ON mp.user_id=u.id WHERE a.project_id=$1 ORDER BY CASE a.status WHEN 'submitted' THEN 0 ELSE 1 END,a.created_at DESC",
      [id.data]
    );
    res.set("Cache-Control","no-store");res.json({applications:result.rows});
  }));

  router.patch("/projects/:id/applications/:applicationId", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id), appId=z.string().uuid().safeParse(req.params.applicationId);
    const parsed=z.object({status:z.enum(["accepted","declined"])}).strict().safeParse(req.body);
    if(!id.success||!appId.success||!parsed.success) return res.status(400).json({error:"Invalid application review."});
    const manager=await getProjectManager(id.data,req.auth.user_id);
    if(!manager) return res.status(404).json({error:"Project not found."});
    if(!manager.is_owner) return res.status(403).json({error:"Only the project owner can decide applications."});
    const client=await pool.connect();
    try {
      await client.query("BEGIN");
      const updated=await client.query("UPDATE linkup.project_applications SET status=$1,reviewed_at=now(),updated_at=now() WHERE id=$2 AND project_id=$3 AND status='submitted' RETURNING applicant_user_id",[parsed.data.status,appId.data,id.data]);
      if(!updated.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Application is no longer awaiting review."});}
      if(parsed.data.status==="accepted"){
        await client.query("INSERT INTO linkup.project_team_members(project_id,user_id,membership_status,role) VALUES($1,$2,'active','member') ON CONFLICT(project_id,user_id) DO UPDATE SET membership_status='active',role=CASE WHEN linkup.project_team_members.membership_status='active' THEN linkup.project_team_members.role ELSE EXCLUDED.role END,updated_at=now()",[id.data,updated.rows[0].applicant_user_id]);
      }
      await client.query("INSERT INTO linkup.notifications(user_id,actor_user_id,notification_type,title,body,resource_id) VALUES($1,$2,$3,$4,$5,$6)",[updated.rows[0].applicant_user_id,req.auth.user_id,parsed.data.status==="accepted"?"project_application_accepted":"project_application_declined",parsed.data.status==="accepted"?"Project application accepted":"Project application update",parsed.data.status==="accepted"?"Your application was accepted. You can now access the project team space.":"Your project application was declined.",id.data]);
      await audit(client,{actorUserId:req.auth.user_id,subjectUserId:updated.rows[0].applicant_user_id,eventType:"workspace.project_application_reviewed",req,metadata:{project_id:id.data,application_id:appId.data,status:parsed.data.status}});
      await client.query("COMMIT");
      res.json({message:parsed.data.status==="accepted"?"Applicant approved and added to the team.":"Application declined."});
    } catch(error){await client.query("ROLLBACK");throw error;} finally{client.release();}
  }));

  router.get("/my-project-applications", asyncRoute(async(req,res)=>{
    const result=await pool.query("SELECT a.id,a.project_id,a.status,a.created_at,a.updated_at,p.title FROM linkup.project_applications a JOIN linkup.projects p ON p.id=a.project_id WHERE a.applicant_user_id=$1 ORDER BY a.updated_at DESC LIMIT 100",[req.auth.user_id]);
    res.set("Cache-Control","no-store");res.json({applications:result.rows});
  }));

  router.delete("/projects/:id/applications/:applicationId", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id),appId=z.string().uuid().safeParse(req.params.applicationId);
    if(!id.success||!appId.success) return res.status(400).json({error:"Invalid application."});
    const result=await pool.query("UPDATE linkup.project_applications SET status='withdrawn',updated_at=now() WHERE id=$1 AND project_id=$2 AND applicant_user_id=$3 AND status='submitted' RETURNING id",[appId.data,id.data,req.auth.user_id]);
    if(!result.rowCount) return res.status(404).json({error:"An active application was not found."});
    res.json({message:"Application withdrawn."});
  }));

  router.post("/projects/:id/invitations", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id),parsed=inviteSchema.safeParse(req.body);
    if(!id.success||!parsed.success) return res.status(400).json({error:"Invalid invitation."});
    const manager=await getProjectManager(id.data,req.auth.user_id);
    if(!manager) return res.status(404).json({error:"Project not found."});
    if(!manager.can_manage) return res.status(403).json({error:"You do not have permission to invite team members."});
    if(parsed.data.role==="co_lead" && !manager.is_owner) return res.status(403).json({error:"Only the project owner can invite a co-lead."});
    if(parsed.data.userId===req.auth.user_id) return res.status(400).json({error:"You cannot invite yourself."});
    const target=await pool.query("SELECT id FROM linkup.users WHERE lower(username)=lower($1) AND status='active'",[parsed.data.username]);
    if(!target.rowCount) return res.status(404).json({error:"Member not found."});
    const activeMember=await pool.query("SELECT 1 FROM linkup.project_team_members WHERE project_id=$1 AND user_id=$2 AND membership_status='active'",[id.data,target.rows[0].id]);
    if(activeMember.rowCount) return res.status(409).json({error:"This member is already on the project team."});
    if(target.rows[0].id===req.auth.user_id) return res.status(400).json({error:"You cannot invite yourself."});
    const client=await pool.connect();
    try{
      await client.query("BEGIN");
      const result=await client.query("INSERT INTO linkup.project_invitations(project_id,inviter_user_id,invitee_user_id,role,status) VALUES($1,$2,$3,$4,'pending') ON CONFLICT(project_id,invitee_user_id) DO UPDATE SET inviter_user_id=EXCLUDED.inviter_user_id,role=EXCLUDED.role,status='pending',updated_at=now() RETURNING id",[id.data,req.auth.user_id,target.rows[0].id,parsed.data.role]);
      await client.query("INSERT INTO linkup.notifications(user_id,actor_user_id,notification_type,title,body,resource_id) VALUES($1,$2,'project_invitation','Project team invitation','You have been invited to join a project team.',$3)",[target.rows[0].id,req.auth.user_id,id.data]);
      await client.query("COMMIT");
      res.status(201).json({invitationId:result.rows[0].id,message:"Invitation sent."});
    }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  }));

  router.get("/project-invitations", asyncRoute(async(req,res)=>{
    const result=await pool.query("SELECT i.id,i.project_id,i.role,i.status,i.created_at,p.title,COALESCE(mp.display_name,u.username) AS inviter_name FROM linkup.project_invitations i JOIN linkup.projects p ON p.id=i.project_id JOIN linkup.users u ON u.id=i.inviter_user_id LEFT JOIN linkup.member_profiles mp ON mp.user_id=u.id WHERE i.invitee_user_id=$1 AND i.status='pending' ORDER BY i.created_at DESC",[req.auth.user_id]);
    res.set("Cache-Control","no-store");res.json({invitations:result.rows});
  }));

  router.patch("/project-invitations/:id", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id),parsed=z.object({status:z.enum(["accepted","declined"])}).strict().safeParse(req.body);
    if(!id.success||!parsed.success) return res.status(400).json({error:"Invalid invitation response."});
    const client=await pool.connect();
    try{
      await client.query("BEGIN");
      const inv=await client.query("UPDATE linkup.project_invitations SET status=$1,updated_at=now() WHERE id=$2 AND invitee_user_id=$3 AND status='pending' RETURNING project_id,role",[parsed.data.status,id.data,req.auth.user_id]);
      if(!inv.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Invitation not found or already handled."});}
      if(parsed.data.status==="accepted") await client.query("INSERT INTO linkup.project_team_members(project_id,user_id,membership_status,role) VALUES($1,$2,'active',$3) ON CONFLICT(project_id,user_id) DO UPDATE SET membership_status='active',role=CASE WHEN linkup.project_team_members.membership_status='active' THEN linkup.project_team_members.role ELSE EXCLUDED.role END,updated_at=now()",[inv.rows[0].project_id,req.auth.user_id,inv.rows[0].role]);
      await client.query("COMMIT");res.json({message:parsed.data.status==="accepted"?"Invitation accepted. You are now on the project team.":"Invitation declined."});
    }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  }));

  router.patch("/projects/:id/team/:userId/role", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id),userId=z.string().uuid().safeParse(req.params.userId);
    const parsed=z.object({role:z.enum(["member","co_lead"])}).strict().safeParse(req.body);
    if(!id.success||!userId.success||!parsed.success) return res.status(400).json({error:"Invalid team role."});
    const manager=await getProjectManager(id.data,req.auth.user_id);
    if(!manager) return res.status(404).json({error:"Project not found."});
    if(!manager.is_owner) return res.status(403).json({error:"Only the project owner can assign team roles."});
    const updated=await pool.query("UPDATE linkup.project_team_members SET role=$1,updated_at=now() WHERE project_id=$2 AND user_id=$3 AND membership_status='active' RETURNING user_id",[parsed.data.role,id.data,userId.data]);
    if(!updated.rowCount) return res.status(404).json({error:"Active team member not found."});
    await audit(pool,{actorUserId:req.auth.user_id,subjectUserId:userId.data,eventType:"workspace.project_team_role_changed",req,metadata:{project_id:id.data,role:parsed.data.role}});
    res.json({message:"Team role updated."});
  }));

  router.delete("/projects/:id/team/:userId", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id),userId=z.string().uuid().safeParse(req.params.userId);
    if(!id.success||!userId.success) return res.status(400).json({error:"Invalid team member."});
    const manager=await getProjectManager(id.data,req.auth.user_id);
    if(!manager) return res.status(404).json({error:"Project not found."});
    if(!manager.is_owner) return res.status(403).json({error:"Only the project owner can remove team members."});
    const result=await pool.query("DELETE FROM linkup.project_team_members WHERE project_id=$1 AND user_id=$2 AND membership_status='active' RETURNING user_id",[id.data,userId.data]);
    if(!result.rowCount) return res.status(404).json({error:"Active team member not found."});
    await audit(pool,{actorUserId:req.auth.user_id,subjectUserId:userId.data,eventType:"workspace.project_team_member_removed",req,metadata:{project_id:id.data}});
    res.json({message:"Team member removed."});
  }));

  router.get("/projects/:id/milestones", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    if(!id.success) return res.status(400).json({error:"Invalid project."});
    const access=await getProjectAccess(id.data,req.auth.user_id);
    if(!access) return res.status(404).json({error:"Project not found."});
    if(!access.can_access) return res.status(403).json({error:"Only project team members can view milestones."});
    const result=await pool.query("SELECT id,title,description,due_date,status,created_at,updated_at FROM linkup.project_milestones WHERE project_id=$1 ORDER BY due_date NULLS LAST,created_at",[id.data]);
    res.json({milestones:result.rows});
  }));

  router.post("/projects/:id/milestones", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id),parsed=milestoneSchema.safeParse(req.body);
    if(!id.success||!parsed.success) return res.status(400).json({error:"Check the milestone details."});
    const manager=await getProjectManager(id.data,req.auth.user_id);
    if(!manager) return res.status(404).json({error:"Project not found."});
    if(!manager.can_manage) return res.status(403).json({error:"Only the owner or a co-lead can manage milestones."});
    const m=parsed.data;
    const result=await pool.query("INSERT INTO linkup.project_milestones(project_id,created_by,title,description,due_date,status) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,title,description,due_date,status,created_at,updated_at",[id.data,req.auth.user_id,m.title,m.description,m.dueDate||null,m.status]);
    res.status(201).json({milestone:result.rows[0],message:"Milestone created."});
  }));

  router.patch("/projects/:id/milestones/:milestoneId", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id),mid=z.string().uuid().safeParse(req.params.milestoneId),parsed=milestoneSchema.safeParse(req.body);
    if(!id.success||!mid.success||!parsed.success) return res.status(400).json({error:"Check the milestone details."});
    const manager=await getProjectManager(id.data,req.auth.user_id);
    if(!manager) return res.status(404).json({error:"Project not found."});
    if(!manager.can_manage) return res.status(403).json({error:"Only the owner or a co-lead can update milestones."});
    const m=parsed.data;
    const result=await pool.query("UPDATE linkup.project_milestones SET title=$1,description=$2,due_date=$3,status=$4,updated_at=now() WHERE id=$5 AND project_id=$6 RETURNING id,title,description,due_date,status,created_at,updated_at",[m.title,m.description,m.dueDate||null,m.status,mid.data,id.data]);
    if(!result.rowCount) return res.status(404).json({error:"Milestone not found."});
    res.json({milestone:result.rows[0],message:"Milestone updated."});
  }));

  router.patch("/projects/:id/milestones/:milestoneId/status", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id),mid=z.string().uuid().safeParse(req.params.milestoneId);
    const parsed=z.object({status:z.enum(["not_started","in_progress","completed"])}).strict().safeParse(req.body);
    if(!id.success||!mid.success||!parsed.success) return res.status(400).json({error:"Invalid milestone status."});
    const manager=await getProjectManager(id.data,req.auth.user_id);
    if(!manager) return res.status(404).json({error:"Project not found."});
    if(!manager.can_manage) return res.status(403).json({error:"Only the owner or a co-lead can update milestones."});
    const result=await pool.query("UPDATE linkup.project_milestones SET status=$1,updated_at=now() WHERE id=$2 AND project_id=$3 RETURNING id,status",[parsed.data.status,mid.data,id.data]);
    if(!result.rowCount) return res.status(404).json({error:"Milestone not found."});
    res.json({milestone:result.rows[0],message:"Milestone status updated."});
  }));

  router.delete("/projects/:id/milestones/:milestoneId", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id),mid=z.string().uuid().safeParse(req.params.milestoneId);
    if(!id.success||!mid.success) return res.status(400).json({error:"Invalid milestone."});
    const manager=await getProjectManager(id.data,req.auth.user_id);
    if(!manager) return res.status(404).json({error:"Project not found."});
    if(!manager.can_manage) return res.status(403).json({error:"Only the owner or a co-lead can remove milestones."});
    const result=await pool.query("DELETE FROM linkup.project_milestones WHERE id=$1 AND project_id=$2 RETURNING id",[mid.data,id.data]);
    if(!result.rowCount) return res.status(404).json({error:"Milestone not found."});
    res.json({message:"Milestone removed."});
  }));

  router.post("/projects/:id/ownership-acknowledgements", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id),parsed=acknowledgementSchema.safeParse(req.body);
    if(!id.success||!parsed.success) return res.status(400).json({error:"Confirm the ownership acknowledgement."});
    const access=await getProjectAccess(id.data,req.auth.user_id);
    if(!access) return res.status(404).json({error:"Project not found."});
    if(!access.can_access) return res.status(403).json({error:"Only project team members can acknowledge project terms."});
    await pool.query("INSERT INTO linkup.project_ownership_acknowledgements(project_id,user_id,version) VALUES($1,$2,$3) ON CONFLICT(project_id,user_id,version) DO NOTHING",[id.data,req.auth.user_id,parsed.data.version]);
    res.status(201).json({message:"Acknowledgement recorded. This records acceptance of the displayed project ownership terms; it is not a substitute for a separate legal agreement."});
  }));

  router.get("/projects/:id/ownership-acknowledgements", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    if(!id.success) return res.status(400).json({error:"Invalid project."});
    const manager=await getProjectManager(id.data,req.auth.user_id);
    if(!manager) return res.status(404).json({error:"Project not found."});
    if(!manager.is_owner) return res.status(403).json({error:"Only the project owner can view acknowledgement records."});
    const result=await pool.query("SELECT a.user_id,a.version,a.acknowledged_at,COALESCE(mp.display_name,u.username) AS member_name,u.username FROM linkup.project_ownership_acknowledgements a JOIN linkup.users u ON u.id=a.user_id LEFT JOIN linkup.member_profiles mp ON mp.user_id=u.id WHERE a.project_id=$1 ORDER BY a.acknowledged_at",[id.data]);
    res.json({acknowledgements:result.rows});
  }));

  router.patch("/projects/:id/lifecycle", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id),parsed=z.object({status:z.enum(["open","in_progress","paused","completed"]),archived:z.boolean().default(false)}).strict().safeParse(req.body);
    if(!id.success||!parsed.success) return res.status(400).json({error:"Invalid project status."});
    const manager=await getProjectManager(id.data,req.auth.user_id);
    if(!manager) return res.status(404).json({error:"Project not found."});
    if(!manager.is_owner) return res.status(403).json({error:"Only the project owner can change project lifecycle."});
    if(parsed.data.archived && parsed.data.status!=="completed") return res.status(400).json({error:"Archived projects must be completed. Reopen the project before changing its status."});
    const result=await pool.query("UPDATE linkup.projects SET status=$1,archived_at=CASE WHEN $2 THEN COALESCE(archived_at,now()) ELSE NULL END,updated_at=now() WHERE id=$3 RETURNING id,status,archived_at",[parsed.data.status,parsed.data.archived,id.data]);
    res.json({project:result.rows[0],message:parsed.data.archived?"Project archived.":"Project status updated."});
  }));


  router.get("/projects/:id", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    if(!id.success) return res.status(400).json({error:"Invalid project."});
    const access=await getProjectAccess(id.data,req.auth.user_id);
    if(!access) return res.status(404).json({error:"Project not found."});
    if(!access.can_access) return res.status(403).json({error:"Only approved project team members can view project details."});
    const result=await pool.query("SELECT id,owner_user_id,title,summary,description,objective,expected_outcome,status,visibility,skills_needed,archived_at,created_at,updated_at FROM linkup.projects WHERE id=$1",[id.data]);
    res.set("Cache-Control","no-store");res.json({project:result.rows[0]});
  }));

  // Project team membership and private team discussions.
  async function getProjectAccess(projectId, userId) {
    const result = await pool.query(
      "SELECT p.id,p.owner_user_id,p.visibility,p.status,(p.owner_user_id=$2 OR EXISTS (SELECT 1 FROM linkup.project_team_members tm WHERE tm.project_id=p.id AND tm.user_id=$2 AND tm.membership_status='active')) AS can_access FROM linkup.projects p WHERE p.id=$1",
      [projectId,userId]
    );
    return result.rows[0] || null;
  }

  router.get("/projects/:id/team", asyncRoute(async (req,res) => {
    const id=z.string().uuid().safeParse(req.params.id);
    if(!id.success) return res.status(400).json({error:"Invalid project."});
    const project=await getProjectAccess(id.data,req.auth.user_id);
    if(!project) return res.status(404).json({error:"Project not found."});
    if(!project.can_access) return res.status(403).json({error:"Only project team members can view the team."});
    const result=await pool.query(
      "SELECT u.id AS user_id,COALESCE(mp.display_name,u.username) AS display_name,u.username,COALESCE(mp.headline,'') AS headline,'owner' AS role,'active' AS membership_status,p.created_at FROM linkup.projects p JOIN linkup.users u ON u.id=p.owner_user_id LEFT JOIN linkup.member_profiles mp ON mp.user_id=u.id WHERE p.id=$1 UNION ALL SELECT u.id,COALESCE(mp.display_name,u.username),u.username,COALESCE(mp.headline,''),tm.role,tm.membership_status,tm.created_at FROM linkup.project_team_members tm JOIN linkup.users u ON u.id=tm.user_id LEFT JOIN linkup.member_profiles mp ON mp.user_id=u.id WHERE tm.project_id=$1 AND tm.membership_status='active' ORDER BY role,display_name",
      [id.data]
    );
    const pending=project.owner_user_id===req.auth.user_id ? await pool.query(
      "SELECT tm.user_id,COALESCE(mp.display_name,u.username) AS display_name,u.username,tm.created_at FROM linkup.project_team_members tm JOIN linkup.users u ON u.id=tm.user_id LEFT JOIN linkup.member_profiles mp ON mp.user_id=u.id WHERE tm.project_id=$1 AND tm.membership_status='pending' ORDER BY tm.created_at",
      [id.data]) : {rows:[]};
    res.set("Cache-Control","no-store");
    res.json({members:result.rows,pendingRequests:pending.rows});
  }));

  router.post("/projects/:id/join", asyncRoute(async(_req,res)=>{
    res.status(410).json({error:"Direct join requests have been replaced by structured project applications."});
  }));

  router.patch("/projects/:id/team/:userId", asyncRoute(async(req,res) => {
    const id=z.string().uuid().safeParse(req.params.id),userId=z.string().uuid().safeParse(req.params.userId);
    const parsed=z.object({status:z.enum(["active","declined"])}).strict().safeParse(req.body);
    if(!id.success||!userId.success||!parsed.success) return res.status(400).json({error:"Invalid team membership update."});
    const project=await pool.query("SELECT owner_user_id FROM linkup.projects WHERE id=$1",[id.data]);
    if(!project.rowCount) return res.status(404).json({error:"Project not found."});
    if(project.rows[0].owner_user_id!==req.auth.user_id) return res.status(403).json({error:"Only the project owner can review join requests."});
    const updated=await pool.query("UPDATE linkup.project_team_members SET membership_status=$1,updated_at=now() WHERE project_id=$2 AND user_id=$3 AND membership_status='pending' RETURNING user_id",[parsed.data.status,id.data,userId.data]);
    if(!updated.rowCount) return res.status(404).json({error:"Pending team request not found."});
    if(parsed.data.status==="active") await pool.query(
      "INSERT INTO linkup.notifications(user_id,actor_user_id,notification_type,title,body,resource_id) VALUES($1,$2,'project_join_accepted','Project request accepted','You have been added to a project team.',$3)",
      [userId.data,req.auth.user_id,id.data]
    );
    await audit(pool,{actorUserId:req.auth.user_id,subjectUserId:userId.data,eventType:"workspace.project_team_request_reviewed",req,metadata:{project_id:id.data,status:parsed.data.status}});
    res.json({message:parsed.data.status==="active"?"Member added to the project team.":"Join request declined."});
  }));

  router.get("/projects/:id/discussion", asyncRoute(async(req,res) => {
    const id=z.string().uuid().safeParse(req.params.id);
    if(!id.success) return res.status(400).json({error:"Invalid project."});
    const project=await getProjectAccess(id.data,req.auth.user_id);
    if(!project) return res.status(404).json({error:"Project not found."});
    if(!project.can_access) return res.status(403).json({error:"Only approved project team members can view this discussion."});
    const result=await pool.query(
      "SELECT m.id,m.sender_user_id,m.body,m.created_at,COALESCE(mp.display_name,u.username) AS sender_name,u.username FROM linkup.project_team_messages m JOIN linkup.users u ON u.id=m.sender_user_id LEFT JOIN linkup.member_profiles mp ON mp.user_id=u.id WHERE m.project_id=$1 ORDER BY m.created_at DESC LIMIT 100",
      [id.data]
    );
    res.set("Cache-Control","no-store");
    res.json({messages:result.rows.reverse()});
  }));

  router.post("/projects/:id/discussion", rateLimit({
    windowMs:60000,limit:20,standardHeaders:"draft-8",legacyHeaders:false,
    message:{error:"You are posting too quickly. Wait a moment and try again."}
  }), asyncRoute(async(req,res) => {
    const id=z.string().uuid().safeParse(req.params.id);
    const parsed=z.object({body:z.string().trim().min(1).max(4000)}).strict().safeParse(req.body);
    if(!id.success||!parsed.success) return res.status(400).json({error:"Write a message of up to 4,000 characters."});
    const project=await getProjectAccess(id.data,req.auth.user_id);
    if(!project) return res.status(404).json({error:"Project not found."});
    if(!project.can_access) return res.status(403).json({error:"Only approved project team members can post in this discussion."});
    const client=await pool.connect();
    try{
      await client.query("BEGIN");
      const result=await client.query("INSERT INTO linkup.project_team_messages(project_id,sender_user_id,body) VALUES($1,$2,$3) RETURNING id,sender_user_id,body,created_at",[id.data,req.auth.user_id,parsed.data.body]);
      await client.query(
        "INSERT INTO linkup.notifications(user_id,actor_user_id,notification_type,title,body,resource_id) SELECT tm.user_id,$2,'project_team_message','Project team message',$3,$1 FROM linkup.project_team_members tm WHERE tm.project_id=$1 AND tm.membership_status='active' AND tm.user_id<>$2 UNION ALL SELECT p.owner_user_id,$2,'project_team_message','Project team message',$3,$1 FROM linkup.projects p WHERE p.id=$1 AND p.owner_user_id<>$2",
        [id.data,req.auth.user_id,"A new message was posted in your project team."]
      );
      const recipients=await client.query(
        "SELECT owner_user_id AS user_id FROM linkup.projects WHERE id=$1 UNION SELECT user_id FROM linkup.project_team_members WHERE project_id=$1 AND membership_status='active'",
        [id.data]
      );
      await client.query("SELECT pg_notify('linkup_realtime',$1)",[JSON.stringify({type:"project_team_message",projectId:id.data,recipients:recipients.rows.map(row=>row.user_id)})]);
      await audit(client,{actorUserId:req.auth.user_id,subjectUserId:req.auth.user_id,eventType:"workspace.project_team_message_sent",req,metadata:{project_id:id.data,message_id:result.rows[0].id}});
      await client.query("COMMIT");
      res.status(201).json({message:result.rows[0]});
    }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  }));

  router.patch("/projects/:id", asyncRoute(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const parsed = projectSchema.safeParse(req.body);
    if (!id.success || !parsed.success) return res.status(400).json({ error: "Check the project details and try again." });
    const p = parsed.data;
    const updated = await pool.query(
      `UPDATE linkup.projects
       SET title = $1, summary = $2, description = $3, objective = $4, expected_outcome = $5, status = $6,
           archived_at = CASE WHEN $6 = 'open' THEN NULL ELSE archived_at END,
           visibility = $7, skills_needed = $8, updated_at = now()
       WHERE id = $9 AND owner_user_id = $10
       RETURNING id, title, summary, description, objective, expected_outcome, status, visibility, skills_needed, created_at, updated_at`,
      [p.title, p.summary, p.description, p.objective, p.expectedOutcome, p.status, p.visibility, p.skillsNeeded, id.data, req.auth.user_id]
    );
    if (!updated.rowCount) return res.status(404).json({ error: "Project not found." });
    await audit(pool, { actorUserId: req.auth.user_id, subjectUserId: req.auth.user_id, eventType: "workspace.project_updated", req, metadata: { project_id: id.data } });
    res.json({ project: updated.rows[0], message: "Project updated." });
  }));

  router.delete("/projects/:id", asyncRoute(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: "Invalid project." });
    const deleted = await pool.query(
      "DELETE FROM linkup.projects WHERE id = $1 AND owner_user_id = $2 RETURNING id",
      [id.data, req.auth.user_id]
    );
    if (!deleted.rowCount) return res.status(404).json({ error: "Project not found." });
    await audit(pool, { actorUserId: req.auth.user_id, subjectUserId: req.auth.user_id, eventType: "workspace.project_deleted", req, metadata: { project_id: id.data } });
    res.json({ message: "Project deleted." });
  }));

  router.get("/connections", asyncRoute(async (req, res) => {
    const result = await pool.query(
      `SELECT c.id, c.status, c.created_at, c.requester_user_id, c.addressee_user_id,
        u.id AS member_id, u.username, COALESCE(mp.display_name, u.username) AS display_name,
        COALESCE(mp.headline, '') AS headline, COALESCE(mp.city, '') AS city,
        COALESCE(mp.country, '') AS country
       FROM linkup.connections c
       JOIN linkup.users u ON u.id = CASE WHEN c.requester_user_id = $1 THEN c.addressee_user_id ELSE c.requester_user_id END
       LEFT JOIN linkup.member_profiles mp ON mp.user_id = u.id
       WHERE c.requester_user_id = $1 OR c.addressee_user_id = $1
       ORDER BY c.created_at DESC LIMIT 100`,
      [req.auth.user_id]
    );
    res.json({ connections: result.rows });
  }));

  router.post("/connections", asyncRoute(async (req, res) => {
    const parsed = connectionSchema.safeParse(req.body);
    if (!parsed.success || parsed.data.userId === req.auth.user_id) return res.status(400).json({ error: "Choose a valid member to connect with." });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const target = await client.query(
        `SELECT u.id
         FROM linkup.users u
         LEFT JOIN linkup.member_profiles mp ON mp.user_id = u.id
         WHERE u.id = $1 AND u.status = 'active'
           AND COALESCE(mp.discoverable, true) = true
           AND COALESCE(mp.open_to_collaborate, true) = true
         FOR UPDATE OF u`,
        [parsed.data.userId]
      );
      if (!target.rowCount) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "That member could not be found." });
      }
      const created = await client.query(
        `INSERT INTO linkup.connections (requester_user_id, addressee_user_id)
         VALUES ($1,$2) ON CONFLICT DO NOTHING
         RETURNING id`,
        [req.auth.user_id, parsed.data.userId]
      );
      if (!created.rowCount) {
        const existing = await client.query(
          `SELECT id, status, requester_user_id
           FROM linkup.connections
           WHERE (requester_user_id = $1 AND addressee_user_id = $2)
              OR (requester_user_id = $2 AND addressee_user_id = $1)
           ORDER BY created_at DESC
           LIMIT 1`,
          [req.auth.user_id, parsed.data.userId]
        );
        await client.query("ROLLBACK");
        const connection = existing.rows[0] || null;
        return res.json({
          message: connection?.status === "accepted"
            ? "You are already connected to this member."
            : connection?.requester_user_id === req.auth.user_id
              ? "You have already sent a connection request to this member."
              : "This member has already sent you a connection request.",
          connection: connection ? {
            id: connection.id,
            status: connection.status,
            requester_user_id: connection.requester_user_id
          } : null
        });
      }
      await client.query(
        `INSERT INTO linkup.notifications (user_id, actor_user_id, notification_type, title, body, resource_id)
         VALUES ($1,$2,'connection_request','New connection request','Someone would like to connect with you.', $3)`,
        [parsed.data.userId, req.auth.user_id, created.rows[0].id]
      );
      await audit(client, { actorUserId: req.auth.user_id, subjectUserId: parsed.data.userId, eventType: "workspace.connection_requested", req });
      await client.query("COMMIT");
      return res.status(201).json({ message: "Connection request sent." });
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch (_rollbackError) {
        // Preserve the original database error.
      }
      throw error;
    } finally {
      client.release();
    }
  }));

  router.post("/connections/:id/respond", asyncRoute(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const parsed = responseSchema.safeParse(req.body);
    if (!id.success || !parsed.success) return res.status(400).json({ error: "Invalid connection response." });
    const updated = await pool.query(
      `UPDATE linkup.connections SET status = $1, updated_at = now()
       WHERE id = $2 AND addressee_user_id = $3 AND status = 'pending'
       RETURNING requester_user_id`,
      [parsed.data.status, id.data, req.auth.user_id]
    );
    if (!updated.rowCount) {
      const existing = await pool.query(
        `SELECT status FROM linkup.connections
         WHERE id = $1 AND addressee_user_id = $2 LIMIT 1`,
        [id.data, req.auth.user_id]
      );
      if (!existing.rowCount) return res.status(404).json({ error: "This connection request is no longer available." });
      const status = existing.rows[0].status;
      if (status === "accepted") return res.json({ message: "This connection request has already been accepted.", status });
      if (status === "declined") return res.json({ message: "This connection request has already been declined.", status });
      return res.status(409).json({ error: "This connection request is no longer pending.", status });
    }
    if (parsed.data.status === "accepted") {
      const requesterId = updated.rows[0].requester_user_id;
      await pool.query(
        `INSERT INTO linkup.message_conversations(participant_one_id,participant_two_id)
         VALUES(LEAST($1::uuid,$2::uuid),GREATEST($1::uuid,$2::uuid))
         ON CONFLICT(participant_one_id,participant_two_id) DO NOTHING`,
        [requesterId, req.auth.user_id]
      );
      await pool.query(
        `INSERT INTO linkup.notifications (user_id, actor_user_id, notification_type, title, body, resource_id)
         VALUES ($1,$2,'connection_accepted','Connection accepted','Your connection request was accepted.', $3)`,
        [requesterId, req.auth.user_id, id.data]
      );
    }
    await audit(pool, { actorUserId: req.auth.user_id, subjectUserId: updated.rows[0].requester_user_id, eventType: "workspace.connection_responded", req, metadata: { status: parsed.data.status } });
    res.json({ message: parsed.data.status === "accepted" ? "Connection accepted." : "Request declined." });
  }));

  router.get("/members/:userId/profile", asyncRoute(async (req, res) => {
    const userId = z.string().uuid().safeParse(req.params.userId);
    if (!userId.success) return res.status(400).json({ error: "Invalid member." });
    const result = await pool.query(
      `SELECT mp.user_id, mp.display_name, mp.headline, mp.bio, mp.city, mp.country,
              mp.skills, mp.interests, mp.goals, mp.open_to_collaborate, u.username,
              CASE WHEN mp.profile_photo_key IS NOT NULL AND mp.discoverable THEN '/api/public/people/' || mp.user_id || '/avatar?v=' || COALESCE(extract(epoch FROM mp.profile_photo_updated_at)::bigint,0) END AS profile_photo_url
       FROM linkup.member_profiles mp
       JOIN linkup.users u ON u.id = mp.user_id
       WHERE mp.user_id = $1 AND mp.discoverable = true AND u.status = 'active'
       LIMIT 1`,
      [userId.data]
    );
    if (!result.rowCount) return res.status(404).json({ error: "This member profile is unavailable." });
    res.set("Cache-Control", "no-store, max-age=0");
    res.json({ profile: result.rows[0] });
  }));

  router.get("/notifications", asyncRoute(async (req, res) => {
    res.set("Cache-Control", "no-store, max-age=0");
    const result = await pool.query(
      `SELECT n.id, n.notification_type, n.title,
              CASE WHEN n.notification_type='project_team_message' THEN 'A new message was posted in your project team.' ELSE n.body END AS body,
              n.resource_id, n.actor_user_id, n.read_at, n.created_at,
              CASE WHEN n.notification_type = 'connection_request' THEN c.status ELSE NULL END AS connection_status,
              COALESCE(actor_profile.display_name, actor_user.username, 'LINKUP member') AS actor_name,
              actor_user.username AS actor_username,
              CASE WHEN actor_profile.profile_photo_key IS NOT NULL AND actor_profile.discoverable THEN '/api/public/people/' || n.actor_user_id || '/avatar?v=' || COALESCE(extract(epoch FROM actor_profile.profile_photo_updated_at)::bigint,0) ELSE NULL END AS actor_photo_url
       FROM linkup.notifications n
       LEFT JOIN linkup.connections c ON n.notification_type = 'connection_request' AND c.id = n.resource_id
       LEFT JOIN linkup.users actor_user ON actor_user.id = n.actor_user_id
       LEFT JOIN linkup.member_profiles actor_profile ON actor_profile.user_id = n.actor_user_id
       WHERE n.user_id = $1 AND n.notification_type <> 'direct_message'
       ORDER BY n.created_at DESC LIMIT 50`,
      [req.auth.user_id]
    );
    res.json({ notifications: result.rows });
  }));

  router.post("/notifications/:id/read", asyncRoute(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: "Invalid notification." });
    await pool.query(
      "UPDATE linkup.notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2",
      [id.data, req.auth.user_id]
    );
    res.json({ message: "Notification marked as read." });
  }));

  router.delete("/notifications/read", asyncRoute(async (req, res) => {
    const result = await pool.query(
      `DELETE FROM linkup.notifications n
       WHERE n.user_id = $1 AND n.read_at IS NOT NULL
         AND NOT (
           n.notification_type = 'connection_request'
           AND EXISTS (
             SELECT 1 FROM linkup.connections c
             WHERE c.id = n.resource_id AND c.status = 'pending'
           )
         )
       RETURNING n.id`,
      [req.auth.user_id]
    );
    res.json({ deleted: result.rowCount, message: "Read notifications cleared." });
  }));

  router.delete("/notifications/:id", asyncRoute(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: "Invalid notification." });
    const result = await pool.query(
      "DELETE FROM linkup.notifications WHERE id = $1 AND user_id = $2 RETURNING id",
      [id.data, req.auth.user_id]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Notification not found." });
    res.json({ message: "Notification deleted." });
  }));


  // Communities: public communities are discoverable; private communities require approval.
  router.get("/communities", asyncRoute(async (req, res) => {
    const q = String(req.query.q || "").trim().slice(0, 80);
    const category = String(req.query.category || "").trim().slice(0, 50);
    const visibility = ["public", "private"].includes(String(req.query.visibility || "")) ? String(req.query.visibility) : "";
    const membership = ["joined", "pending", "not_joined"].includes(String(req.query.membership || "")) ? String(req.query.membership) : "";
    const page = Math.max(1, Math.min(100000, Number.parseInt(req.query.page, 10) || 1));
    const pageSize = Math.max(10, Math.min(40, Number.parseInt(req.query.pageSize, 10) || 24));
    const offset = (page - 1) * pageSize;
    const filters = `
      c.status = 'active'
      AND (c.visibility = 'public' OR c.private_visibility = 'discoverable' OR cm.membership_status IN ('active','pending'))
      AND ($2 = '' OR concat_ws(' ', c.name, c.description, c.category) ILIKE '%' || $2 || '%')
      AND ($3 = '' OR c.visibility = $3)
      AND ($4 = '' OR c.category ILIKE '%' || $4 || '%')
      AND ($5 = '' OR
        ($5 = 'joined' AND cm.membership_status = 'active') OR
        ($5 = 'pending' AND cm.membership_status = 'pending') OR
        ($5 = 'not_joined' AND COALESCE(cm.membership_status, '') NOT IN ('active','pending')))
    `;
    const params = [req.auth.user_id, q, visibility, category, membership];
    const count = await pool.query(
      `SELECT count(*)::int AS total
       FROM linkup.communities c
       LEFT JOIN linkup.community_members cm
         ON cm.community_id = c.id AND cm.user_id = $1
       WHERE ${filters}`,
      params
    );
    const total = count.rows[0].total;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const currentPage = Math.min(page, totalPages);
    const result = await pool.query(
      `SELECT c.id, c.owner_user_id, c.name, c.description, c.category, c.visibility, c.private_visibility, CASE WHEN cm.membership_status = 'active' THEN c.rules ELSE '' END AS rules, c.created_at,
        COALESCE(cm.membership_status, '') AS membership_status,
        COALESCE(cm.role, '') AS member_role,
        (SELECT count(*)::int FROM linkup.community_members active_members
         WHERE active_members.community_id = c.id AND active_members.membership_status = 'active') AS member_count
       FROM linkup.communities c
       LEFT JOIN linkup.community_members cm
         ON cm.community_id = c.id AND cm.user_id = $1
       WHERE ${filters}
       ORDER BY COALESCE(cm.membership_status = 'active', false) DESC, c.created_at DESC, c.id
       LIMIT $6 OFFSET $7`,
      [...params, pageSize, (currentPage - 1) * pageSize]
    );
    res.set("Cache-Control", "no-store");
    res.json({ communities: result.rows, pagination: { page: currentPage, pageSize, total, totalPages } });
  }));

  router.post("/communities", asyncRoute(async (req, res) => {
    const parsed = communitySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Check the community details and try again." });
    const community = parsed.data;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const created = await client.query(
        `INSERT INTO linkup.communities (owner_user_id, name, description, category, visibility, private_visibility, rules)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id, name, description, category, visibility, private_visibility, rules, status, created_at`,
        [req.auth.user_id, community.name, community.description, community.category, community.visibility, community.privateVisibility, community.rules]
      );
      await client.query(
        `INSERT INTO linkup.community_members (community_id, user_id, role, membership_status)
         VALUES ($1,$2,'owner','active')`,
        [created.rows[0].id, req.auth.user_id]
      );
      await client.query(
        `INSERT INTO linkup.community_channels (community_id, name, description, channel_type, position)
         VALUES ($1,'General','General community discussions.','discussion',0),
               ($1,'Learning Resources','Share useful learning materials and references.','discussion',1),
               ($1,'Ideas & Opportunities','Discuss ideas, opportunities and ways to collaborate.','discussion',2),
               ($1,'Announcements','Official updates from community leadership.','announcements',3)`,
        [created.rows[0].id]
      );
      await audit(client, { actorUserId: req.auth.user_id, subjectUserId: req.auth.user_id, eventType: "workspace.community_created", req, metadata: { community_id: created.rows[0].id, visibility: community.visibility, private_visibility: community.privateVisibility } });
      await client.query("COMMIT");
      res.status(201).json({ community: { ...created.rows[0], membership_status: "active", member_count: 1 }, message: "Community created." });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch (_) {}
      throw error;
    } finally { client.release(); }
  }));

  router.post("/communities/:id/join", asyncRoute(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: "Invalid community." });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query(
        "SELECT id, owner_user_id, visibility, private_visibility FROM linkup.communities WHERE id = $1 AND status = 'active' FOR UPDATE",
        [id.data]
      );
      if (!found.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Community not found." }); }
      if (found.rows[0].visibility === "private" && found.rows[0].private_visibility === "hidden") {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "This private community is available by invitation only." });
      }
      const membershipStatus = found.rows[0].visibility === "private" ? "pending" : "active";
      const existing = await client.query(
        "SELECT role, membership_status FROM linkup.community_members WHERE community_id = $1 AND user_id = $2 FOR UPDATE",
        [id.data, req.auth.user_id]
      );
      if (existing.rowCount && existing.rows[0].membership_status !== "removed") {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: existing.rows[0].membership_status === "pending" ? "Your request is already awaiting approval." : "You are already a member of this community." });
      }
      if (existing.rowCount) {
        await client.query(
          "UPDATE linkup.community_members SET role = 'member', membership_status = $1, joined_at = now() WHERE community_id = $2 AND user_id = $3",
          [membershipStatus, id.data, req.auth.user_id]
        );
      } else {
        await client.query(
          "INSERT INTO linkup.community_members (community_id, user_id, role, membership_status) VALUES ($1,$2,'member',$3)",
          [id.data, req.auth.user_id, membershipStatus]
        );
      }
      if (membershipStatus === "pending") {
        await client.query(
          `INSERT INTO linkup.notifications (user_id, actor_user_id, notification_type, title, body, resource_id)
           VALUES ($1,$2,'community_join_request','Community join request','A member requested to join your private community.', $3)`,
          [found.rows[0].owner_user_id, req.auth.user_id, id.data]
        );
      }
      await audit(client, { actorUserId: req.auth.user_id, subjectUserId: req.auth.user_id, eventType: membershipStatus === "pending" ? "workspace.community_join_requested" : "workspace.community_joined", req, metadata: { community_id: id.data } });
      await client.query("COMMIT");
      res.status(membershipStatus === "pending" ? 202 : 200).json({
        membership_status: membershipStatus,
        message: membershipStatus === "pending" ? "Your request was sent to the community owner." : "You joined the community."
      });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch (_) {}
      throw error;
    } finally { client.release(); }
  }));

  router.get("/communities/:id/requests", asyncRoute(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: "Invalid community." });
    const access = await pool.query(
      "SELECT 1 FROM linkup.community_members WHERE community_id = $1 AND user_id = $2 AND role IN ('owner','admin') AND membership_status = 'active'",
      [id.data, req.auth.user_id]
    );
    if (!access.rowCount) return res.status(403).json({ error: "Only community owners and administrators can review requests." });
    const result = await pool.query(
      `SELECT cm.user_id, cm.joined_at AS requested_at, u.username,
        COALESCE(mp.display_name, u.username) AS display_name,
        COALESCE(mp.headline, '') AS headline
       FROM linkup.community_members cm
       JOIN linkup.users u ON u.id = cm.user_id
       LEFT JOIN linkup.member_profiles mp ON mp.user_id = cm.user_id
       WHERE cm.community_id = $1 AND cm.membership_status = 'pending'
       ORDER BY cm.joined_at ASC LIMIT 100`,
      [id.data]
    );
    res.json({ requests: result.rows });
  }));

  router.post("/communities/:id/requests/:userId/respond", asyncRoute(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const userId = z.string().uuid().safeParse(req.params.userId);
    const parsed = z.object({ status: z.enum(["accepted", "declined"]) }).strict().safeParse(req.body);
    if (!id.success || !userId.success || !parsed.success) return res.status(400).json({ error: "Invalid community request response." });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const access = await client.query(
        "SELECT 1 FROM linkup.community_members WHERE community_id = $1 AND user_id = $2 AND role IN ('owner','admin') AND membership_status = 'active' FOR UPDATE",
        [id.data, req.auth.user_id]
      );
      if (!access.rowCount) { await client.query("ROLLBACK"); return res.status(403).json({ error: "Only community owners and administrators can review requests." }); }
      const updated = await client.query(
        "UPDATE linkup.community_members SET membership_status = $1, joined_at = CASE WHEN $1 = 'active' THEN now() ELSE joined_at END WHERE community_id = $2 AND user_id = $3 AND membership_status = 'pending' RETURNING user_id",
        [parsed.data.status === "accepted" ? "active" : "removed", id.data, userId.data]
      );
      if (!updated.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "That pending request could not be found." }); }
      await client.query(
        `INSERT INTO linkup.notifications (user_id, actor_user_id, notification_type, title, body, resource_id)
         VALUES ($1,$2,'community_join_response',$3,$4,$5)`,
        [userId.data, req.auth.user_id, parsed.data.status === "accepted" ? "Community request approved" : "Community request declined",
         parsed.data.status === "accepted" ? "Your request to join the community was approved." : "Your request to join the community was declined.", id.data]
      );
      await audit(client, { actorUserId: req.auth.user_id, subjectUserId: userId.data, eventType: "workspace.community_join_request_responded", req, metadata: { community_id: id.data, status: parsed.data.status } });
      await client.query("COMMIT");
      res.json({ message: parsed.data.status === "accepted" ? "Member approved." : "Request declined." });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch (_) {}
      throw error;
    } finally { client.release(); }
  }));

  router.delete("/communities/:id/membership", asyncRoute(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: "Invalid community." });
    const removed = await pool.query(
      "DELETE FROM linkup.community_members WHERE community_id = $1 AND user_id = $2 AND role <> 'owner' RETURNING community_id",
      [id.data, req.auth.user_id]
    );
    if (!removed.rowCount) {
      const owner = await pool.query(
        "SELECT 1 FROM linkup.community_members WHERE community_id = $1 AND user_id = $2 AND role = 'owner' AND membership_status = 'active'",
        [id.data, req.auth.user_id]
      );
      if (owner.rowCount) return res.status(409).json({ error: "Community owners cannot leave until ownership is transferred." });
      return res.status(404).json({ error: "You do not have an active membership or pending request here." });
    }
    await audit(pool, { actorUserId: req.auth.user_id, subjectUserId: req.auth.user_id, eventType: "workspace.community_left", req, metadata: { community_id: id.data } });
    res.json({ message: "You left the community or withdrew your request." });
  }));


  // Community access helpers: content and member lists require active membership.
  async function communityMember(communityId, userId) {
    const result = await pool.query(
      "SELECT c.id, c.owner_user_id, cm.role FROM linkup.communities c JOIN linkup.community_members cm ON cm.community_id = c.id WHERE c.id = $1 AND c.status = 'active' AND cm.user_id = $2 AND cm.membership_status = 'active'",
      [communityId, userId]
    );
    return result.rows[0] || null;
  }
  async function communityManager(communityId, userId, roles = ["owner","admin"]) {
    const result = await pool.query(
      "SELECT c.id, cm.role FROM linkup.communities c JOIN linkup.community_members cm ON cm.community_id = c.id WHERE c.id = $1 AND c.status = 'active' AND cm.user_id = $2 AND cm.membership_status = 'active' AND cm.role = ANY($3::varchar[])",
      [communityId, userId, roles]
    );
    return result.rows[0] || null;
  }

  router.patch("/communities/:id/settings", asyncRoute(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const parsed = z.object({
      name: z.string().trim().min(2).max(80),
      description: z.string().trim().max(600).default(""),
      category: z.string().trim().min(2).max(50),
      visibility: z.enum(["public","private"]),
      privateVisibility: z.enum(["hidden","discoverable"]).default("hidden"),
      rules: z.string().trim().max(4000).default("")
    }).strict().safeParse(req.body);
    if (!id.success || !parsed.success) return res.status(400).json({ error: "Check the community settings." });
    const manager = await communityManager(id.data, req.auth.user_id);
    if (!manager) return res.status(403).json({ error: "Only the owner or an administrator can change community settings." });
    const p = parsed.data;
    const result = await pool.query(
      `UPDATE linkup.communities SET name=$1, description=$2, category=$3, visibility=$4,
       private_visibility=$5, rules=$6, updated_at=now() WHERE id=$7
       RETURNING id,name,description,category,visibility,private_visibility,rules`,
      [p.name,p.description,p.category,p.visibility,p.privateVisibility,p.rules,id.data]
    );
    await audit(pool,{actorUserId:req.auth.user_id,subjectUserId:req.auth.user_id,eventType:"workspace.community_settings_updated",req,metadata:{community_id:id.data}});
    res.json({community:result.rows[0],message:"Community settings saved."});
  }));

  router.get("/communities/:id/members", asyncRoute(async (req,res) => {
    const id=z.string().uuid().safeParse(req.params.id);
    if(!id.success) return res.status(400).json({error:"Invalid community."});
    const access=await communityMember(id.data,req.auth.user_id);
    if(!access) return res.status(403).json({error:"Only approved community members can view the member directory."});
    const result=await pool.query(
      `SELECT cm.user_id,cm.role,cm.joined_at,u.username,
        COALESCE(mp.display_name,u.username) AS display_name,COALESCE(mp.headline,'') AS headline,
        COALESCE(mp.city,'') AS city,COALESCE(mp.country,'') AS country
       FROM linkup.community_members cm JOIN linkup.users u ON u.id=cm.user_id
       LEFT JOIN linkup.member_profiles mp ON mp.user_id=u.id
       WHERE cm.community_id=$1 AND cm.membership_status='active'
       ORDER BY CASE cm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'moderator' THEN 2 ELSE 3 END,cm.joined_at ASC
       LIMIT 200`,[id.data]);
    res.json({members:result.rows});
  }));

  router.get("/communities/:id/members/:userId/profile", asyncRoute(async (req,res) => {
    const communityId=z.string().uuid().safeParse(req.params.id);
    const userId=z.string().uuid().safeParse(req.params.userId);
    if(!communityId.success||!userId.success) return res.status(400).json({error:"Invalid member profile."});
    const access=await pool.query(
      `SELECT 1 FROM linkup.community_members viewer
       JOIN linkup.community_members target ON target.community_id=viewer.community_id
       JOIN linkup.communities c ON c.id=viewer.community_id AND c.status='active'
       WHERE viewer.community_id=$1 AND viewer.user_id=$2 AND viewer.membership_status='active'
         AND target.user_id=$3 AND target.membership_status='active'`,
      [communityId.data,req.auth.user_id,userId.data]
    );
    if(!access.rowCount) return res.status(403).json({error:"You can only view profiles of active members in a community you belong to."});
    const result=await pool.query(
      `SELECT mp.user_id,mp.display_name,mp.headline,mp.bio,mp.city,mp.country,
        mp.skills,mp.interests,mp.goals,mp.open_to_collaborate,mp.updated_at,
        u.username,u.created_at AS member_since
       FROM linkup.users u LEFT JOIN linkup.member_profiles mp ON mp.user_id=u.id
       WHERE u.id=$1 AND u.status='active'`,
      [userId.data]
    );
    if(!result.rowCount) return res.status(404).json({error:"Member profile not found."});
    res.set("Cache-Control","no-store");
    res.json({profile:result.rows[0]});
  }));

  router.post("/communities/:id/invitations", asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    const parsed=z.object({username:z.string().trim().min(3).max(30).regex(/^[A-Za-z0-9_]+$/)}).strict().safeParse(req.body);
    if(!id.success||!parsed.success) return res.status(400).json({error:"Enter a valid LINKUP username."});
    const manager=await communityManager(id.data,req.auth.user_id);
    if(!manager) return res.status(403).json({error:"Only owners and administrators can invite members."});
    const target=await pool.query("SELECT id FROM linkup.users WHERE lower(username)=lower($1) AND status='active'",[parsed.data.username]);
    if(!target.rowCount) return res.status(404).json({error:"That LINKUP member was not found."});
    const invitedUserId=target.rows[0].id;
    if(invitedUserId===req.auth.user_id) return res.status(400).json({error:"You are already the community owner or administrator."});
    const already=await pool.query("SELECT membership_status FROM linkup.community_members WHERE community_id=$1 AND user_id=$2",[id.data,invitedUserId]);
    if(already.rowCount&&already.rows[0].membership_status==="active") return res.status(409).json({error:"That person is already a member."});
    const client=await pool.connect();
    try{
      await client.query("BEGIN");
      const invite=await client.query(
        `INSERT INTO linkup.community_invitations(community_id,invited_user_id,invited_by_user_id)
         VALUES($1,$2,$3) RETURNING id`,[id.data,invitedUserId,req.auth.user_id]);
      await client.query(
        `INSERT INTO linkup.notifications(user_id,actor_user_id,notification_type,title,body,resource_id)
         VALUES($1,$2,'community_invitation','Community invitation','You have been invited to join a LINKUP community.',$3)`,
        [invitedUserId,req.auth.user_id,invite.rows[0].id]);
      await audit(client,{actorUserId:req.auth.user_id,subjectUserId:invitedUserId,eventType:"workspace.community_invitation_sent",req,metadata:{community_id:id.data}});
      await client.query("COMMIT");
      res.status(201).json({message:"Invitation sent."});
    }catch(error){try{await client.query("ROLLBACK");}catch(_){} if(error.code==="23505") return res.status(409).json({error:"A pending invitation already exists."}); throw error;}
    finally{client.release();}
  }));

  router.get("/community-invitations",asyncRoute(async(req,res)=>{
    const result=await pool.query(
      `SELECT i.id,i.community_id,i.status,i.created_at,c.name,c.description,c.category,
        COALESCE(mp.display_name,u.username) AS invited_by_name,u.username AS invited_by_username
       FROM linkup.community_invitations i JOIN linkup.communities c ON c.id=i.community_id
       JOIN linkup.users u ON u.id=i.invited_by_user_id LEFT JOIN linkup.member_profiles mp ON mp.user_id=u.id
       WHERE i.invited_user_id=$1 AND i.status='pending' AND c.status='active'
       ORDER BY i.created_at DESC LIMIT 50`,[req.auth.user_id]);
    res.json({invitations:result.rows});
  }));

  router.post("/community-invitations/:id/respond",asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    const parsed=z.object({status:z.enum(["accepted","declined"])}).strict().safeParse(req.body);
    if(!id.success||!parsed.success) return res.status(400).json({error:"Invalid invitation response."});
    const client=await pool.connect();
    try{
      await client.query("BEGIN");
      const invitation=await client.query(
        "SELECT id,community_id FROM linkup.community_invitations WHERE id=$1 AND invited_user_id=$2 AND status='pending' FOR UPDATE",
        [id.data,req.auth.user_id]);
      if(!invitation.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Pending invitation not found."});}
      if(parsed.data.status==="accepted"){
        await client.query(
          `INSERT INTO linkup.community_members(community_id,user_id,role,membership_status)
           VALUES($1,$2,'member','active')
           ON CONFLICT(community_id,user_id) DO UPDATE SET
             role=CASE WHEN linkup.community_members.membership_status='removed' THEN 'member' ELSE linkup.community_members.role END,
             membership_status='active',joined_at=CASE WHEN linkup.community_members.membership_status='removed' THEN now() ELSE COALESCE(linkup.community_members.joined_at,now()) END`,
          [invitation.rows[0].community_id,req.auth.user_id]);
      }
      await client.query("UPDATE linkup.community_invitations SET status=$1,responded_at=now() WHERE id=$2",
        [parsed.data.status,id.data]);
      await audit(client,{actorUserId:req.auth.user_id,subjectUserId:req.auth.user_id,eventType:"workspace.community_invitation_responded",req,metadata:{community_id:invitation.rows[0].community_id,status:parsed.data.status}});
      await client.query("COMMIT");
      res.json({message:parsed.data.status==="accepted"?"Invitation accepted. You are now a member.":"Invitation declined."});
    }catch(error){try{await client.query("ROLLBACK");}catch(_){}throw error;}
    finally{client.release();}
  }));

  router.get("/communities/:id/channels",asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    if(!id.success) return res.status(400).json({error:"Invalid community."});
    if(!await communityMember(id.data,req.auth.user_id)) return res.status(403).json({error:"Join this community to view its channels."});
    const result=await pool.query("SELECT id,name,description,channel_type,position FROM linkup.community_channels WHERE community_id=$1 ORDER BY position,created_at",[id.data]);
    res.json({channels:result.rows});
  }));

  router.post("/communities/:id/channels",asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    const parsed=z.object({name:z.string().trim().min(2).max(50),description:z.string().trim().max(240).default(""),channelType:z.enum(["discussion","announcements"]).default("discussion")}).strict().safeParse(req.body);
    if(!id.success||!parsed.success) return res.status(400).json({error:"Check the channel details."});
    if(!await communityManager(id.data,req.auth.user_id)) return res.status(403).json({error:"Only owners and administrators can create channels."});
    try{
      const result=await pool.query(
        "INSERT INTO linkup.community_channels(community_id,name,description,channel_type,position) VALUES($1,$2,$3,$4,COALESCE((SELECT max(position)+1 FROM linkup.community_channels WHERE community_id=$1),0)) RETURNING id,name,description,channel_type,position",
        [id.data,parsed.data.name,parsed.data.description,parsed.data.channelType]);
      res.status(201).json({channel:result.rows[0],message:"Channel created."});
    }catch(error){if(error.code==="23505") return res.status(409).json({error:"A channel with that name already exists."});throw error;}
  }));

  router.get("/communities/:id/posts",asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    const channelId=z.string().uuid().safeParse(String(req.query.channelId||""));
    if(!id.success||!channelId.success) return res.status(400).json({error:"Choose a valid channel."});
    if(!await communityMember(id.data,req.auth.user_id)) return res.status(403).json({error:"Only approved members can view discussions."});
    const channel=await pool.query("SELECT id FROM linkup.community_channels WHERE id=$1 AND community_id=$2",[channelId.data,id.data]);
    if(!channel.rowCount) return res.status(404).json({error:"Channel not found."});
    const result=await pool.query(
      `SELECT p.id,p.title,p.body,p.post_type,p.is_pinned,p.is_locked,p.created_at,p.updated_at,
        p.author_user_id,COALESCE(mp.display_name,u.username) AS author_name,u.username,
        (SELECT count(*)::int FROM linkup.community_post_replies r WHERE r.post_id=p.id AND r.deleted_at IS NULL) AS reply_count
       FROM linkup.community_posts p JOIN linkup.users u ON u.id=p.author_user_id
       LEFT JOIN linkup.member_profiles mp ON mp.user_id=u.id
       WHERE p.community_id=$1 AND p.channel_id=$2
       ORDER BY p.is_pinned DESC,p.created_at DESC LIMIT 100`,[id.data,channelId.data]);
    res.json({posts:result.rows});
  }));

  router.post("/communities/:id/posts",asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    const parsed=z.object({channelId:z.string().uuid(),title:z.string().trim().min(3).max(160),body:z.string().trim().min(1).max(10000)}).strict().safeParse(req.body);
    if(!id.success||!parsed.success) return res.status(400).json({error:"Check the discussion title and content."});
    const member=await communityMember(id.data,req.auth.user_id);
    if(!member) return res.status(403).json({error:"Only approved members can publish in this community."});
    const channel=await pool.query("SELECT channel_type FROM linkup.community_channels WHERE id=$1 AND community_id=$2",[parsed.data.channelId,id.data]);
    if(!channel.rowCount) return res.status(404).json({error:"Channel not found."});
    if(channel.rows[0].channel_type==="announcements"&&!["owner","admin","moderator"].includes(member.role)) return res.status(403).json({error:"Only community leadership can publish announcements."});
    const result=await pool.query(
      `INSERT INTO linkup.community_posts(community_id,channel_id,author_user_id,post_type,title,body)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING id,title,body,post_type,created_at`,
      [id.data,parsed.data.channelId,req.auth.user_id,channel.rows[0].channel_type==="announcements"?"announcement":"discussion",parsed.data.title,parsed.data.body]);
    await audit(pool,{actorUserId:req.auth.user_id,subjectUserId:req.auth.user_id,eventType:"workspace.community_post_created",req,metadata:{community_id:id.data,post_id:result.rows[0].id}});
    res.status(201).json({post:result.rows[0],message:"Post published."});
  }));

  router.get("/community-posts/:id/replies",asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    if(!id.success) return res.status(400).json({error:"Invalid post."});
    const post=await pool.query("SELECT community_id FROM linkup.community_posts WHERE id=$1",[id.data]);
    if(!post.rowCount) return res.status(404).json({error:"Post not found."});
    if(!await communityMember(post.rows[0].community_id,req.auth.user_id)) return res.status(403).json({error:"Only approved members can read replies."});
    const result=await pool.query(
      `SELECT r.id,r.body,r.created_at,r.author_user_id,COALESCE(mp.display_name,u.username) AS author_name,u.username
       FROM linkup.community_post_replies r JOIN linkup.users u ON u.id=r.author_user_id
       LEFT JOIN linkup.member_profiles mp ON mp.user_id=u.id
       WHERE r.post_id=$1 AND r.deleted_at IS NULL ORDER BY r.created_at ASC LIMIT 200`,[id.data]);
    res.json({replies:result.rows});
  }));

  router.post("/community-posts/:id/replies",asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    const parsed=z.object({body:z.string().trim().min(1).max(5000)}).strict().safeParse(req.body);
    if(!id.success||!parsed.success) return res.status(400).json({error:"Enter a valid reply."});
    const post=await pool.query("SELECT community_id,is_locked FROM linkup.community_posts WHERE id=$1",[id.data]);
    if(!post.rowCount) return res.status(404).json({error:"Post not found."});
    if(!await communityMember(post.rows[0].community_id,req.auth.user_id)) return res.status(403).json({error:"Only approved members can reply."});
    if(post.rows[0].is_locked) return res.status(409).json({error:"This discussion is locked."});
    const result=await pool.query("INSERT INTO linkup.community_post_replies(post_id,author_user_id,body) VALUES($1,$2,$3) RETURNING id,body,created_at",[id.data,req.auth.user_id,parsed.data.body]);
    res.status(201).json({reply:result.rows[0],message:"Reply added."});
  }));

  router.post("/communities/:id/reports",asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    const parsed=z.object({postId:z.string().uuid().optional(),reportedUserId:z.string().uuid().optional(),reason:z.enum(["spam","harassment","hate","misinformation","inappropriate","other"]),details:z.string().trim().max(1000).default("")}).strict().safeParse(req.body);
    if(!id.success||!parsed.success||(!parsed.data.postId&&!parsed.data.reportedUserId)) return res.status(400).json({error:"Choose a post or member and a report reason."});
    if(!await communityMember(id.data,req.auth.user_id)) return res.status(403).json({error:"Only community members can submit reports."});
    if(parsed.data.postId){
      const post=await pool.query("SELECT 1 FROM linkup.community_posts WHERE id=$1 AND community_id=$2",[parsed.data.postId,id.data]);
      if(!post.rowCount) return res.status(404).json({error:"That post does not belong to this community."});
    }
    if(parsed.data.reportedUserId){
      const reportedMember=await pool.query("SELECT 1 FROM linkup.community_members WHERE community_id=$1 AND user_id=$2 AND membership_status='active'",[id.data,parsed.data.reportedUserId]);
      if(!reportedMember.rowCount) return res.status(404).json({error:"That person is not an active member of this community."});
    }
    const result=await pool.query(
      `INSERT INTO linkup.community_reports(community_id,reporter_user_id,post_id,reported_user_id,reason,details)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
      [id.data,req.auth.user_id,parsed.data.postId||null,parsed.data.reportedUserId||null,parsed.data.reason,parsed.data.details]);
    await audit(pool,{actorUserId:req.auth.user_id,subjectUserId:req.auth.user_id,eventType:"workspace.community_report_submitted",req,metadata:{community_id:id.data,report_id:result.rows[0].id}});
    res.status(201).json({message:"Report submitted to community moderators."});
  }));

  router.get("/communities/:id/reports",asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    if(!id.success) return res.status(400).json({error:"Invalid community."});
    if(!await communityManager(id.data,req.auth.user_id,["owner","admin","moderator"])) return res.status(403).json({error:"Only community leadership can review reports."});
    const result=await pool.query(
      `SELECT r.id,r.reason,r.details,r.status,r.created_at,r.post_id,r.reported_user_id,
        COALESCE(reporter.display_name,ru.username) AS reporter_name
       FROM linkup.community_reports r JOIN linkup.users ru ON ru.id=r.reporter_user_id
       LEFT JOIN linkup.member_profiles reporter ON reporter.user_id=ru.id
       WHERE r.community_id=$1 ORDER BY r.created_at DESC LIMIT 100`,[id.data]);
    res.json({reports:result.rows});
  }));

  router.patch("/communities/:id/reports/:reportId",asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id),reportId=z.string().uuid().safeParse(req.params.reportId);
    const parsed=z.object({status:z.enum(["reviewed","resolved","dismissed"])}).strict().safeParse(req.body);
    if(!id.success||!reportId.success||!parsed.success) return res.status(400).json({error:"Invalid report update."});
    if(!await communityManager(id.data,req.auth.user_id,["owner","admin","moderator"])) return res.status(403).json({error:"Only community leadership can update reports."});
    const result=await pool.query(
      "UPDATE linkup.community_reports SET status=$1,reviewed_by_user_id=$2,reviewed_at=now() WHERE id=$3 AND community_id=$4 RETURNING id",
      [parsed.data.status,req.auth.user_id,reportId.data,id.data]);
    if(!result.rowCount) return res.status(404).json({error:"Report not found."});
    res.json({message:"Report status updated."});
  }));


  router.delete("/communities/:id/members/:userId",asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id),userId=z.string().uuid().safeParse(req.params.userId);
    if(!id.success||!userId.success) return res.status(400).json({error:"Invalid member."});
    const manager=await communityManager(id.data,req.auth.user_id,["owner","admin","moderator"]);
    if(!manager) return res.status(403).json({error:"Only community leadership can remove members."});
    if(userId.data===req.auth.user_id) return res.status(400).json({error:"Use Leave community to remove yourself."});
    const target=await pool.query("SELECT role FROM linkup.community_members WHERE community_id=$1 AND user_id=$2 AND membership_status='active'",[id.data,userId.data]);
    if(!target.rowCount) return res.status(404).json({error:"Active member not found."});
    if(target.rows[0].role==="owner") return res.status(409).json({error:"The community owner cannot be removed."});
    if(manager.role!=="owner"&&target.rows[0].role==="admin") return res.status(403).json({error:"Only the owner can remove an administrator."});
    await pool.query("UPDATE linkup.community_members SET membership_status='removed' WHERE community_id=$1 AND user_id=$2",[id.data,userId.data]);
    await audit(pool,{actorUserId:req.auth.user_id,subjectUserId:userId.data,eventType:"workspace.community_member_removed",req,metadata:{community_id:id.data}});
    res.json({message:"Member removed from the community."});
  }));

  router.patch("/communities/:id/members/:userId/role",asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id),userId=z.string().uuid().safeParse(req.params.userId);
    const parsed=z.object({role:z.enum(["admin","moderator","member"])}).strict().safeParse(req.body);
    if(!id.success||!userId.success||!parsed.success) return res.status(400).json({error:"Invalid role update."});
    if(!await communityManager(id.data,req.auth.user_id,["owner"])) return res.status(403).json({error:"Only the community owner can assign administrator and moderator roles."});
    const result=await pool.query(
      "UPDATE linkup.community_members SET role=$1 WHERE community_id=$2 AND user_id=$3 AND membership_status='active' AND role<>'owner' RETURNING user_id",
      [parsed.data.role,id.data,userId.data]);
    if(!result.rowCount) return res.status(404).json({error:"Active community member not found."});
    await audit(pool,{actorUserId:req.auth.user_id,subjectUserId:userId.data,eventType:"workspace.community_role_updated",req,metadata:{community_id:id.data,role:parsed.data.role}});
    res.json({message:"Member role updated."});
  }));

  router.patch("/community-posts/:id/moderation",asyncRoute(async(req,res)=>{
    const id=z.string().uuid().safeParse(req.params.id);
    const parsed=z.object({pinned:z.boolean().optional(),locked:z.boolean().optional(),remove:z.boolean().optional()}).strict().safeParse(req.body);
    if(!id.success||!parsed.success) return res.status(400).json({error:"Invalid moderation action."});
    const post=await pool.query("SELECT community_id FROM linkup.community_posts WHERE id=$1",[id.data]);
    if(!post.rowCount) return res.status(404).json({error:"Post not found."});
    if(!await communityManager(post.rows[0].community_id,req.auth.user_id,["owner","admin","moderator"])) return res.status(403).json({error:"Only community moderators can moderate posts."});
    if(parsed.data.remove){
      await pool.query("DELETE FROM linkup.community_posts WHERE id=$1",[id.data]);
      return res.json({message:"Post removed."});
    }
    const result=await pool.query(
      "UPDATE linkup.community_posts SET is_pinned=COALESCE($1,is_pinned),is_locked=COALESCE($2,is_locked),updated_at=now() WHERE id=$3 RETURNING id",
      [parsed.data.pinned??null,parsed.data.locked??null,id.data]);
    res.json({message:"Post moderation settings updated."});
  }));

  return router;
}

module.exports = { createWorkspaceRouter };
