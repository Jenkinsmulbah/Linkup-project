const express = require("express");
const { z } = require("zod");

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
  status: z.enum(["draft", "open"]).default("draft"),
  visibility: z.enum(["private", "public"]).default("private"),
  skillsNeeded: z.array(z.string().trim().min(1).max(40)).max(20).default([])
}).strict();

const communitySchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(600).default(""),
  category: z.string().trim().min(2).max(50),
  visibility: z.enum(["public", "private"]).default("public")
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
      mp.updated_at, u.username, u.email, u.created_at AS member_since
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
          (SELECT count(*)::int FROM linkup.notifications WHERE user_id = $1 AND read_at IS NULL) AS unread_notifications`,
        [req.auth.user_id]
      )
    ]);
    res.set("Cache-Control", "no-store");
    res.json({ profile: profile.rows[0], stats: stats.rows[0] });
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
        discoverable, open_to_collaborate, updated_at`,
      [req.auth.user_id, p.displayName, p.headline, p.bio, p.city, p.country, p.skills, p.interests, p.goals, p.discoverable, p.openToCollaborate]
    );
    await audit(pool, { actorUserId: req.auth.user_id, subjectUserId: req.auth.user_id, eventType: "workspace.profile_updated", req });
    res.json({ profile: result.rows[0], message: "Profile saved." });
  }));

  router.get("/discover", asyncRoute(async (req, res) => {
    const q = String(req.query.q || "").trim().slice(0, 80);
    const result = await pool.query(
      `SELECT mp.user_id, mp.display_name, mp.headline, mp.bio, mp.city, mp.country,
        mp.skills, mp.interests, mp.goals, mp.open_to_collaborate, u.username
       FROM linkup.member_profiles mp
       JOIN linkup.users u ON u.id = mp.user_id
       WHERE mp.discoverable = true AND u.status = 'active' AND u.id <> $1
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
      `SELECT p.id, p.owner_user_id, p.title, p.summary, p.description, p.status, p.skills_needed, p.created_at,
        mp.display_name AS owner_name, mp.headline AS owner_headline
       FROM linkup.projects p
       JOIN linkup.users u ON u.id = p.owner_user_id AND u.status = 'active'
       LEFT JOIN linkup.member_profiles mp ON mp.user_id = p.owner_user_id
       WHERE p.visibility = 'public' AND p.status = 'open' AND p.owner_user_id <> $1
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
      `INSERT INTO linkup.projects (owner_user_id, title, summary, description, status, visibility, skills_needed)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING id, title, summary, description, status, visibility, skills_needed, created_at, updated_at`,
      [req.auth.user_id, p.title, p.summary, p.description, p.status, p.visibility, p.skillsNeeded]
    );
    await audit(pool, { actorUserId: req.auth.user_id, subjectUserId: req.auth.user_id, eventType: "workspace.project_created", req, metadata: { project_id: result.rows[0].id } });
    res.status(201).json({ project: result.rows[0], message: "Project created." });
  }));


  router.patch("/projects/:id", asyncRoute(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const parsed = projectSchema.safeParse(req.body);
    if (!id.success || !parsed.success) return res.status(400).json({ error: "Check the project details and try again." });
    const p = parsed.data;
    const updated = await pool.query(
      `UPDATE linkup.projects
       SET title = $1, summary = $2, description = $3, status = $4,
           visibility = $5, skills_needed = $6, updated_at = now()
       WHERE id = $7 AND owner_user_id = $8
       RETURNING id, title, summary, description, status, visibility, skills_needed, created_at, updated_at`,
      [p.title, p.summary, p.description, p.status, p.visibility, p.skillsNeeded, id.data, req.auth.user_id]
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
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "A connection request or connection already exists." });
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
    if (!updated.rowCount) return res.status(404).json({ error: "That pending request could not be found." });
    if (parsed.data.status === "accepted") {
      await pool.query(
        `INSERT INTO linkup.notifications (user_id, actor_user_id, notification_type, title, body, resource_id)
         VALUES ($1,$2,'connection_accepted','Connection accepted','Your connection request was accepted.', $3)`,
        [updated.rows[0].requester_user_id, req.auth.user_id, id.data]
      );
    }
    await audit(pool, { actorUserId: req.auth.user_id, subjectUserId: updated.rows[0].requester_user_id, eventType: "workspace.connection_responded", req, metadata: { status: parsed.data.status } });
    res.json({ message: parsed.data.status === "accepted" ? "Connection accepted." : "Request declined." });
  }));

  router.get("/notifications", asyncRoute(async (req, res) => {
    const result = await pool.query(
      `SELECT id, notification_type, title, body, resource_id, read_at, created_at
       FROM linkup.notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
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


  // Communities: public communities are discoverable; private communities require approval.
  router.get("/communities", asyncRoute(async (req, res) => {
    const q = String(req.query.q || "").trim().slice(0, 80);
    const result = await pool.query(
      `SELECT c.id, c.owner_user_id, c.name, c.description, c.category, c.visibility, c.created_at,
        COALESCE(cm.membership_status, '') AS membership_status,
        (SELECT count(*)::int FROM linkup.community_members active_members
         WHERE active_members.community_id = c.id AND active_members.membership_status = 'active') AS member_count
       FROM linkup.communities c
       LEFT JOIN linkup.community_members cm
         ON cm.community_id = c.id AND cm.user_id = $1
       WHERE c.status = 'active'
         AND (c.visibility = 'public' OR cm.membership_status IN ('active','pending'))
         AND ($2 = '' OR concat_ws(' ', c.name, c.description, c.category) ILIKE '%' || $2 || '%')
       ORDER BY COALESCE(cm.membership_status = 'active', false) DESC, c.created_at DESC
       LIMIT 60`,
      [req.auth.user_id, q]
    );
    res.set("Cache-Control", "no-store");
    res.json({ communities: result.rows });
  }));

  router.post("/communities", asyncRoute(async (req, res) => {
    const parsed = communitySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Check the community details and try again." });
    const community = parsed.data;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const created = await client.query(
        `INSERT INTO linkup.communities (owner_user_id, name, description, category, visibility)
         VALUES ($1,$2,$3,$4,$5)
         RETURNING id, name, description, category, visibility, status, created_at`,
        [req.auth.user_id, community.name, community.description, community.category, community.visibility]
      );
      await client.query(
        `INSERT INTO linkup.community_members (community_id, user_id, role, membership_status)
         VALUES ($1,$2,'owner','active')`,
        [created.rows[0].id, req.auth.user_id]
      );
      await audit(client, { actorUserId: req.auth.user_id, subjectUserId: req.auth.user_id, eventType: "workspace.community_created", req, metadata: { community_id: created.rows[0].id, visibility: community.visibility } });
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
        "SELECT id, owner_user_id, visibility FROM linkup.communities WHERE id = $1 AND status = 'active' FOR UPDATE",
        [id.data]
      );
      if (!found.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Community not found." }); }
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

  return router;
}

module.exports = { createWorkspaceRouter };
