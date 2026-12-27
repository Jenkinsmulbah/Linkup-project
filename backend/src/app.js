const express = require("express");
const { randomUUID } = require("crypto");
const cors = require("cors");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const { rateLimit } = require("express-rate-limit");
const { z } = require("zod");
const config = require("./config");
const { pool } = require("./db");
const {
  SESSION_COOKIE, randomToken, hashStoredToken,
  csrfTokenForNonce, verifyCsrf, hashPassword, verifyPassword,
  setSessionCookie, clearSessionCookie
} = require("./security");
const { sendVerificationEmail, sendPasswordResetEmail } = require("./mailer");
const { createWorkspaceRouter } = require("./workspace");
const { createMessagesRouter } = require("./messages");
const { isAtLeast18 } = require("./age-eligibility");
const { generateTotpSecret, verifyTotp, encryptSecret, decryptSecret, recoveryCode, provisioningUri } = require("./mfa");
const { getProfilePhoto } = require("./profile-storage");

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    if (!origin || config.allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("Origin is not allowed."));
  },
  credentials: true,
  methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "X-CSRF-Token", "X-File-Name", "X-File-Type", "X-Client-Request-ID"]
}));
app.use("/api/messages", express.raw({ type: "application/octet-stream", limit: "5mb" }));
app.use("/api/workspace/profile/photo", express.raw({ type: "application/octet-stream", limit: "5mb" }));
app.use(express.json({ limit: "16kb", strict: true }));
app.use(cookieParser());

// Shared public IPs (mobile carriers, campuses and household Wi-Fi) can serve
// many legitimate LINKUP accounts. Keep a generous edge-level safety ceiling;
// authenticated messaging has its own per-account limit in messages.js.
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 3000,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many requests from this network. Please wait briefly and try again.", code: "RATE_LIMITED" }
});
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many attempts. Try again later." }
});
app.use("/api", generalLimiter);

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function audit(db, { actorUserId = null, subjectUserId = null, eventType, outcome = "success", req, metadata = {} }) {
  return db.query(
    `INSERT INTO linkup.audit_logs
       (actor_user_id, subject_user_id, event_type, outcome, ip_address, user_agent, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [actorUserId, subjectUserId, eventType, outcome, req.ip || null, req.get("user-agent") || null, JSON.stringify(metadata)]
  );
}

function requireCsrf(req, res, next) {
  const submitted = req.get("X-CSRF-Token");
  if (!verifyCsrf(submitted)) {
    return res.status(403).json({ error: "CSRF validation failed. Refreshing secure request protection may resolve this.", code: "CSRF_EXPIRED" });
  }
  next();
}

app.use("/api", (req, res, next) => {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return requireCsrf(req, res, next);
  next();
});

const registerSchema = z.object({
  email: z.string().trim().email().max(254),
  username: z.string().trim().regex(/^[A-Za-z0-9_]{3,30}$/),
  password: z.string().min(12).max(128),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  ageConfirmed: z.literal(true)
});
const loginSchema = z.object({
  identifier: z.string().trim().min(3).max(254),
  password: z.string().min(1).max(128),
  totpCode: z.string().regex(/^(?:\d{6}|[A-Fa-f0-9]{18})$/).optional()
});
const emailSchema = z.object({ email: z.string().trim().email().max(254) });
const resetSchema = z.object({
  token: z.string().min(20).max(200),
  password: z.string().min(12).max(128)
});
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(12).max(128)
});

function makeAppUrl(page, token) {
  const base = config.APP_BASE_URL.endsWith("/") ? config.APP_BASE_URL : `${config.APP_BASE_URL}/`;
  const url = new URL(page, base);
  url.searchParams.set("token", token);
  return url.toString();
}

async function requireAuth(req, res, next) {
  try {
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return res.status(401).json({ error: "Authentication required." });
    const tokenHash = hashStoredToken(token);
    const result = await pool.query(
      `SELECT s.id AS session_id, s.user_id, u.email, u.username, u.status
       FROM linkup.sessions s
       JOIN linkup.users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL
         AND s.expires_at > now() AND u.status = 'active'
       LIMIT 1`,
      [tokenHash]
    );
    if (!result.rowCount) return res.status(401).json({ error: "Session is invalid or expired." });
    req.auth = { ...result.rows[0], token };
    await pool.query(
      "UPDATE linkup.sessions SET last_seen_at = now() WHERE id = $1 AND last_seen_at < now() - interval '5 minutes'",
      [req.auth.session_id]
    );
    next();
  } catch (error) {
    next(error);
  }
}

function requirePermission(permissionKey) {
  return asyncRoute(async (req, res, next) => {
    const result = await pool.query(
      `SELECT 1
       FROM linkup.user_roles ur
       JOIN linkup.role_permissions rp ON rp.role_id = ur.role_id
       JOIN linkup.permissions p ON p.id = rp.permission_id
       WHERE ur.user_id = $1 AND p.permission_key = $2
       LIMIT 1`,
      [req.auth.user_id, permissionKey]
    );
    if (!result.rowCount) return res.status(403).json({ error: "Insufficient permissions." });
    const privileged = await pool.query("SELECT EXISTS (SELECT 1 FROM linkup.user_roles ur JOIN linkup.roles r ON r.id = ur.role_id WHERE ur.user_id = $1 AND r.role_key IN ('owner', 'administrator')) AS is_privileged", [req.auth.user_id]);
    if (privileged.rows[0]?.is_privileged) {
      const mfa = await pool.query("SELECT enabled_at FROM linkup.user_mfa WHERE user_id = $1", [req.auth.user_id]);
      if (!mfa.rowCount || !mfa.rows[0].enabled_at) return res.status(403).json({ error: "Set up authenticator-based MFA before using privileged tools.", code: "MFA_SETUP_REQUIRED" });
    }
    next();
  });
}

app.use("/api/workspace", createWorkspaceRouter({ pool, requireAuth, asyncRoute, audit }));
app.use("/api/messages", createMessagesRouter({ pool, requireAuth, asyncRoute, audit }));

app.get("/api/public/projects", asyncRoute(async (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 80);
  const result = await pool.query(
    `SELECT p.id, p.title, p.summary, p.description, p.skills_needed, p.created_at,
       mp.display_name AS owner_name, mp.headline AS owner_headline,
       mp.city AS owner_city, mp.country AS owner_country
     FROM linkup.projects p
     JOIN linkup.users u ON u.id = p.owner_user_id AND u.status = 'active'
     LEFT JOIN linkup.member_profiles mp ON mp.user_id = p.owner_user_id
     WHERE p.visibility = 'public' AND p.status = 'open' AND p.archived_at IS NULL
       AND ($1 = '' OR concat_ws(' ', p.title, p.summary, p.description,
         array_to_string(p.skills_needed, ' '), mp.display_name, mp.headline)
         ILIKE '%' || $1 || '%')
     ORDER BY p.created_at DESC
     LIMIT 60`,
    [q]
  );
  res.set("Cache-Control", "public, max-age=60, stale-while-revalidate=120");
  res.json({ projects: result.rows });
}));



app.get("/api/public/people", asyncRoute(async (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 80);
  const openOnly = String(req.query.open || "") === "true";
  const result = await pool.query(
    "SELECT mp.user_id, mp.display_name, mp.headline, mp.bio, mp.city, mp.country, mp.skills, mp.interests, mp.goals, mp.open_to_collaborate, mp.updated_at, u.username FROM linkup.member_profiles mp JOIN linkup.users u ON u.id = mp.user_id WHERE mp.discoverable = true AND u.status = 'active' AND ($1 = false OR mp.open_to_collaborate = true) AND ($2 = '' OR concat_ws(' ', mp.display_name, mp.headline, mp.bio, mp.city, mp.country, u.username, array_to_string(mp.skills, ' '), array_to_string(mp.interests, ' '), array_to_string(mp.goals, ' ')) ILIKE '%' || $2 || '%') ORDER BY mp.open_to_collaborate DESC, mp.updated_at DESC LIMIT 60",
    [openOnly, q]
  );
  res.set("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
  res.json({ people: result.rows });
}));


app.get("/api/public/people/:id/avatar", asyncRoute(async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) return res.sendStatus(404);
  const found = await pool.query(
    "SELECT mp.profile_photo_key FROM linkup.member_profiles mp JOIN linkup.users u ON u.id=mp.user_id WHERE mp.user_id=$1 AND mp.discoverable=true AND u.status='active' AND mp.profile_photo_key IS NOT NULL LIMIT 1",
    [id.data]
  );
  if (!found.rowCount) return res.sendStatus(404);
  try {
    const photo = await getProfilePhoto(found.rows[0].profile_photo_key);
    res.set("Content-Type", photo.ContentType || "image/webp");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
    if (photo.ContentLength) res.set("Content-Length", String(photo.ContentLength));
    photo.Body.pipe(res);
  } catch (error) {
    if (error.name === "NoSuchKey" || error.$metadata?.httpStatusCode === 404) return res.sendStatus(404);
    throw error;
  }
}));

app.get("/api/public/people/:id", asyncRoute(async (req, res) => {
  const id = String(req.params.id || "");
  if (id.length !== 36 || !/^[0-9a-f-]+$/i.test(id)) return res.status(404).json({ error: "This member profile is not available." });
  const result = await pool.query(
    "SELECT mp.user_id, mp.display_name, mp.headline, mp.bio, mp.city, mp.country, mp.skills, mp.interests, mp.goals, mp.open_to_collaborate, mp.updated_at, u.username, u.created_at AS member_since FROM linkup.member_profiles mp JOIN linkup.users u ON u.id = mp.user_id WHERE mp.user_id = $1 AND mp.discoverable = true AND u.status = 'active' LIMIT 1",
    [id]
  );
  if (!result.rowCount) return res.status(404).json({ error: "This member profile is not available." });
  res.set("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
  res.json({ profile: result.rows[0] });
}));

app.get("/api/public/communities", asyncRoute(async (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 80);
  const category = String(req.query.category || "").trim().slice(0, 50);
  const result = await pool.query(
    `SELECT c.id, c.name, c.description, c.category, c.visibility, c.private_visibility, c.created_at,
      (SELECT count(*)::int FROM linkup.community_members cm
       WHERE cm.community_id = c.id AND cm.membership_status = 'active') AS member_count
     FROM linkup.communities c
     WHERE c.status = 'active'
       AND (c.visibility = 'public' OR (c.visibility = 'private' AND c.private_visibility = 'discoverable'))
       AND ($1 = '' OR concat_ws(' ', c.name, c.description, c.category) ILIKE '%' || $1 || '%')
       AND ($2 = '' OR c.category ILIKE '%' || $2 || '%')
     ORDER BY member_count DESC, c.created_at DESC
     LIMIT 60`,
    [q, category]
  );
  res.set("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
  res.json({ communities: result.rows });
}));

app.get("/api/health", asyncRoute(async (_req, res) => {
  await pool.query("SELECT 1");
  res.json({ status: "ok", service: "linkup-auth-api", database: "connected" });
}));

app.get("/api/auth/csrf", (_req, res) => {
  const nonce = randomToken();
  res.set("Cache-Control", "no-store");
  res.json({ csrfToken: csrfTokenForNonce(nonce) });
});

app.post("/api/auth/register", authLimiter, asyncRoute(async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid registration details.", details: parsed.error.issues.map(i => ({ field: i.path.join("."), message: i.message })) });
  if (!isAtLeast18(parsed.data.dateOfBirth)) return res.status(400).json({ error: "LINKUP accounts are restricted to people aged 18 or older." });
  const registrationStartedAt = performance.now();
  const registrationTimings = {};
  let registrationOutcome = "failed";
  const email = parsed.data.email.toLowerCase();
  const username = parsed.data.username;
  let stageStartedAt = performance.now();
  const passwordHash = await hashPassword(parsed.data.password);
  registrationTimings.passwordHashMs = Math.round(performance.now() - stageStartedAt);
  const rawToken = randomToken();
  const ttlMs = config.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
  let client;
  let userId;
  let verificationToken = null;

  try {
    stageStartedAt = performance.now();
    client = await pool.connect();
    registrationTimings.databaseConnectMs = Math.round(performance.now() - stageStartedAt);
    stageStartedAt = performance.now();
    await client.query("BEGIN");
    registrationTimings.beginMs = Math.round(performance.now() - stageStartedAt);
    const inserted = await client.query(
      `INSERT INTO linkup.users (email, username, password_hash, date_of_birth, status)
       VALUES ($1, $2, $3, $4, 'active')
       RETURNING id`,
      [email, username, passwordHash, parsed.data.dateOfBirth]
    );
    userId = inserted.rows[0].id;
    registrationTimings.insertUserMs = Math.round(performance.now() - stageStartedAt);
    stageStartedAt = performance.now();
    // Public registration can assign only the fixed "member" role.
    // The API role has no direct write permission on user_roles.
    await client.query("SELECT linkup.assign_member_role($1)", [userId]);
    registrationTimings.assignRoleMs = Math.round(performance.now() - stageStartedAt);
    stageStartedAt = performance.now();
    await client.query(
      `INSERT INTO linkup.sessions (user_id, token_hash, expires_at, user_agent, ip_address)
       VALUES ($1, $2, now() + ($3 * interval '1 millisecond'), $4, $5)`,
      [userId, hashStoredToken(rawToken), ttlMs, req.get("user-agent") || null, req.ip || null]
    );
    registrationTimings.createSessionMs = Math.round(performance.now() - stageStartedAt);
    stageStartedAt = performance.now();
    if (config.emailConfigured) {
      verificationToken = randomToken();
      await client.query(
        `INSERT INTO linkup.account_tokens (user_id, token_type, token_hash, expires_at)
         VALUES ($1, 'email_verification', $2, now() + ($3 * interval '1 hour'))`,
        [userId, hashStoredToken(verificationToken), config.EMAIL_VERIFICATION_TTL_HOURS]
      );
    }
    await audit(client, { subjectUserId: userId, eventType: "auth.registration_created", req, metadata: {
        email_domain: email.split("@")[1],
        age_eligibility: "18_plus_self_declaration",
        age_attestation: true,
        terms_version: "2026-12-23",
        privacy_policy_version: "2026-12-23"
      } });
    registrationTimings.auditLogMs = Math.round(performance.now() - stageStartedAt);
    stageStartedAt = performance.now();
    await client.query("COMMIT");
    registrationTimings.commitMs = Math.round(performance.now() - stageStartedAt);
    registrationOutcome = "success";
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    if (error.code === "23505") return res.status(409).json({ error: "That email address or username is already registered." });
    throw error;
  } finally {
    if (client) client.release();
    registrationTimings.totalMs = Math.round(performance.now() - registrationStartedAt);
    console.info("LINKUP registration timing:", JSON.stringify({ outcome: registrationOutcome, ...registrationTimings }));
  }

  if (verificationToken) {
    try { await sendVerificationEmail(email, makeAppUrl("verify-email.html", verificationToken)); }
    catch (error) { console.error("Post-signup verification email delivery failed:", error.code || error.message); }
  }
  setSessionCookie(res, rawToken, ttlMs);
  res.set("Cache-Control", "no-store");
  res.status(201).json({ message: verificationToken ? "Your LINKUP account is ready. Email verification can be completed later from your account." : "Your LINKUP account is ready.", user: { id: userId, email, username } });
}));

app.post("/api/auth/resend-verification", authLimiter, asyncRoute(async (req, res) => {
  const parsed = emailSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter a valid email address." });
  const generic = { message: "If an eligible unverified account exists, a verification email will be sent." };
  if (!config.emailConfigured) return res.json(generic);

  const email = parsed.data.email.toLowerCase();
  const user = await pool.query("SELECT id, email FROM linkup.users WHERE lower(email) = $1 AND status IN ('active','pending_verification') AND email_verified_at IS NULL LIMIT 1", [email]);
  if (!user.rowCount) return res.json(generic);

  const rawToken = randomToken();
  await pool.query(
    `INSERT INTO linkup.account_tokens (user_id, token_type, token_hash, expires_at)
     VALUES ($1, 'email_verification', $2, now() + ($3 * interval '1 hour'))`,
    [user.rows[0].id, hashStoredToken(rawToken), config.EMAIL_VERIFICATION_TTL_HOURS]
  );
  try {
    await sendVerificationEmail(email, makeAppUrl("verify-email.html", rawToken));
  } catch (error) {
    console.error("Verification resend failed:", error.code || error.message);
  }
  res.json(generic);
}));

app.post("/api/auth/verify-email", authLimiter, asyncRoute(async (req, res) => {
  const parsed = z.object({ token: z.string().min(20).max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Verification token is invalid or expired." });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const token = await client.query(
      `SELECT id, user_id FROM linkup.account_tokens
       WHERE token_type = 'email_verification' AND token_hash = $1
         AND consumed_at IS NULL AND expires_at > now()
       FOR UPDATE`,
      [hashStoredToken(parsed.data.token)]
    );
    if (!token.rowCount) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Verification token is invalid or expired." });
    }
    await client.query("UPDATE linkup.account_tokens SET consumed_at = now() WHERE id = $1", [token.rows[0].id]);
    await client.query(
      "UPDATE linkup.users SET status = 'active', email_verified_at = now(), updated_at = now() WHERE id = $1 AND status IN ('active','pending_verification')",
      [token.rows[0].user_id]
    );
    await audit(client, { subjectUserId: token.rows[0].user_id, eventType: "auth.email_verified", req });
    await client.query("COMMIT");
    res.json({ message: "Email verified. You can now log in." });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.post("/api/auth/login", authLimiter, asyncRoute(async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter a valid username/email and password." });

  const identifier = parsed.data.identifier.toLowerCase();
  const found = await pool.query(
    `SELECT id, email, username, password_hash, status
     FROM linkup.users WHERE lower(email) = $1 OR lower(username) = $1 LIMIT 1`,
    [identifier]
  );
  const user = found.rows[0];
  const valid = user ? await verifyPassword(user.password_hash, parsed.data.password) : false;
  if (!valid || user.status !== "active") {
    await audit(pool, { actorUserId: user?.id || null, subjectUserId: user?.id || null, eventType: "auth.login", outcome: "failure", req });
    return res.status(401).json({ error: "Invalid credentials or account not yet available." });
  }
  const enrolledMfa = await pool.query("SELECT secret_ciphertext, secret_iv, secret_tag FROM linkup.user_mfa WHERE user_id = $1 AND enabled_at IS NOT NULL", [user.id]);
  if (enrolledMfa.rowCount) {
    let validMfa = false;
    const submittedMfa = String(parsed.data.totpCode || "").toUpperCase();
    if (/^\d{6}$/.test(submittedMfa)) {
      try { validMfa = verifyTotp(decryptSecret(enrolledMfa.rows[0]), submittedMfa); } catch { validMfa = false; }
    } else if (/^[A-F0-9]{18}$/.test(submittedMfa)) {
      const recovery = await pool.query(
        "UPDATE linkup.user_mfa_recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id",
        [user.id, hashStoredToken(submittedMfa)]
      );
      validMfa = recovery.rowCount === 1;
    }
    if (!validMfa) {
      await audit(pool, { actorUserId: user.id, subjectUserId: user.id, eventType: "auth.login_mfa", outcome: "failure", req });
      return res.status(401).json({ error: "A valid authenticator or unused recovery code is required.", code: "MFA_REQUIRED" });
    }
  }

  const rawToken = randomToken();
  const ttlMs = config.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO linkup.sessions (user_id, token_hash, expires_at, user_agent, ip_address)
       VALUES ($1, $2, now() + ($3 * interval '1 millisecond'), $4, $5)`,
      [user.id, hashStoredToken(rawToken), ttlMs, req.get("user-agent") || null, req.ip || null]
    );
    await audit(client, { actorUserId: user.id, subjectUserId: user.id, eventType: "auth.login", req });
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  setSessionCookie(res, rawToken, ttlMs);
  res.set("Cache-Control", "no-store");
  res.json({ message: "Logged in.", user: { id: user.id, email: user.email, username: user.username } });
}));

app.post("/api/auth/logout", asyncRoute(async (req, res) => {
  const token = req.cookies[SESSION_COOKIE];
  if (token) {
    const result = await pool.query(
      "UPDATE linkup.sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL RETURNING user_id",
      [hashStoredToken(token)]
    );
    if (result.rowCount) await audit(pool, { actorUserId: result.rows[0].user_id, subjectUserId: result.rows[0].user_id, eventType: "auth.logout", req });
  }
  clearSessionCookie(res);
  res.json({ message: "Logged out." });
}));

app.post("/api/auth/logout-all", requireAuth, asyncRoute(async (req, res) => {
  await pool.query("UPDATE linkup.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [req.auth.user_id]);
  await audit(pool, { actorUserId: req.auth.user_id, subjectUserId: req.auth.user_id, eventType: "auth.logout_all", req });
  clearSessionCookie(res);
  res.json({ message: "All sessions have been revoked." });
}));

app.get("/api/auth/me", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query(
    `SELECT u.id, u.email, u.username, u.date_of_birth, u.email_verified_at, u.created_at,
       COALESCE(array_agg(DISTINCT r.role_key) FILTER (WHERE r.role_key IS NOT NULL), '{}') AS roles,
       COALESCE(array_agg(DISTINCT p.permission_key) FILTER (WHERE p.permission_key IS NOT NULL), '{}') AS permissions
     FROM linkup.users u
     LEFT JOIN linkup.user_roles ur ON ur.user_id = u.id
     LEFT JOIN linkup.roles r ON r.id = ur.role_id
     LEFT JOIN linkup.role_permissions rp ON rp.role_id = r.id
     LEFT JOIN linkup.permissions p ON p.id = rp.permission_id
     WHERE u.id = $1
     GROUP BY u.id`,
    [req.auth.user_id]
  );
  res.set("Cache-Control", "no-store");
  res.json({ user: result.rows[0] });
}));

app.post("/api/auth/password-reset/request", authLimiter, asyncRoute(async (req, res) => {
  const parsed = emailSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter a valid email address." });
  const generic = { message: "If an eligible account exists, password-reset instructions will be sent." };
  if (!config.emailConfigured) return res.json(generic);

  const email = parsed.data.email.toLowerCase();
  const found = await pool.query("SELECT id, email FROM linkup.users WHERE lower(email) = $1 AND status = 'active' LIMIT 1", [email]);
  if (!found.rowCount) return res.json(generic);

  const rawToken = randomToken();
  await pool.query(
    `INSERT INTO linkup.account_tokens (user_id, token_type, token_hash, expires_at)
     VALUES ($1, 'password_reset', $2, now() + ($3 * interval '1 minute'))`,
    [found.rows[0].id, hashStoredToken(rawToken), config.PASSWORD_RESET_TTL_MINUTES]
  );
  try {
    await sendPasswordResetEmail(email, makeAppUrl("reset-password.html", rawToken));
  } catch (error) {
    console.error("Password reset email delivery failed:", error.code || error.message);
  }
  res.json(generic);
}));

app.post("/api/auth/password-reset/confirm", authLimiter, asyncRoute(async (req, res) => {
  const parsed = resetSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Reset token or new password is invalid." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const token = await client.query(
      `SELECT id, user_id FROM linkup.account_tokens
       WHERE token_type = 'password_reset' AND token_hash = $1
         AND consumed_at IS NULL AND expires_at > now()
       FOR UPDATE`,
      [hashStoredToken(parsed.data.token)]
    );
    if (!token.rowCount) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Reset token is invalid or expired." });
    }
    const passwordHash = await hashPassword(parsed.data.password);
    await client.query("UPDATE linkup.users SET password_hash = $1, updated_at = now() WHERE id = $2 AND status = 'active'", [passwordHash, token.rows[0].user_id]);
    await client.query("UPDATE linkup.account_tokens SET consumed_at = now() WHERE user_id = $1 AND token_type = 'password_reset' AND consumed_at IS NULL", [token.rows[0].user_id]);
    await client.query("UPDATE linkup.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [token.rows[0].user_id]);
    await audit(client, { subjectUserId: token.rows[0].user_id, eventType: "auth.password_reset", req });
    await client.query("COMMIT");
    clearSessionCookie(res);
    res.json({ message: "Password updated. Log in with your new password." });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.post("/api/auth/password/change", requireAuth, asyncRoute(async (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Password details are invalid." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query("SELECT password_hash FROM linkup.users WHERE id = $1 FOR UPDATE", [req.auth.user_id]);
    if (!found.rowCount || !(await verifyPassword(found.rows[0].password_hash, parsed.data.currentPassword))) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Current password is incorrect." });
    }
    const passwordHash = await hashPassword(parsed.data.newPassword);
    await client.query("UPDATE linkup.users SET password_hash = $1, updated_at = now() WHERE id = $2", [passwordHash, req.auth.user_id]);
    await client.query("UPDATE linkup.account_tokens SET consumed_at = now() WHERE user_id = $1 AND token_type = 'password_reset' AND consumed_at IS NULL", [req.auth.user_id]);
    await client.query("UPDATE linkup.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [req.auth.user_id]);
    await audit(client, { actorUserId: req.auth.user_id, subjectUserId: req.auth.user_id, eventType: "auth.password_changed", req });
    await client.query("COMMIT");
    clearSessionCookie(res);
    res.json({ message: "Password changed. Log in again with your new password." });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));


app.get("/api/auth/mfa/status", requireAuth, asyncRoute(async (req, res) => {
  const [mfa, privileged] = await Promise.all([
    pool.query("SELECT enabled_at FROM linkup.user_mfa WHERE user_id = $1", [req.auth.user_id]),
    pool.query("SELECT EXISTS (SELECT 1 FROM linkup.user_roles ur JOIN linkup.roles r ON r.id = ur.role_id WHERE ur.user_id = $1 AND r.role_key IN ('owner', 'administrator')) AS is_privileged", [req.auth.user_id])
  ]);
  res.set("Cache-Control", "no-store");
  res.json({ enabled: Boolean(mfa.rows[0]?.enabled_at), required: Boolean(privileged.rows[0]?.is_privileged) });
}));

app.post("/api/auth/mfa/enroll", requireAuth, asyncRoute(async (req, res) => {
  const parsed = z.object({ currentPassword: z.string().min(1).max(128) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter your current password to begin MFA setup." });
  const account = await pool.query("SELECT password_hash, email FROM linkup.users WHERE id = $1", [req.auth.user_id]);
  if (!account.rowCount || !(await verifyPassword(account.rows[0].password_hash, parsed.data.currentPassword))) return res.status(403).json({ error: "Current password is incorrect." });
  const existing = await pool.query("SELECT enabled_at FROM linkup.user_mfa WHERE user_id = $1", [req.auth.user_id]);
  if (existing.rows[0]?.enabled_at) return res.status(409).json({ error: "MFA is already enabled. Disable it with your current authenticator code before replacing it." });
  let secret, encrypted;
  try { secret = generateTotpSecret(); encrypted = encryptSecret(secret); }
  catch { return res.status(503).json({ error: "MFA is not configured on the server yet." }); }
  await pool.query(
    "INSERT INTO linkup.user_mfa (user_id, secret_ciphertext, secret_iv, secret_tag, enabled_at, updated_at) VALUES ($1, $2, $3, $4, NULL, now()) ON CONFLICT (user_id) DO UPDATE SET secret_ciphertext = EXCLUDED.secret_ciphertext, secret_iv = EXCLUDED.secret_iv, secret_tag = EXCLUDED.secret_tag, enabled_at = NULL, updated_at = now()",
    [req.auth.user_id, encrypted.secret_ciphertext, encrypted.secret_iv, encrypted.secret_tag]
  );
  res.set("Cache-Control", "no-store");
  res.json({ message: "Add this account to an authenticator app, then confirm with its six-digit code.", secret, otpauthUri: provisioningUri(secret, account.rows[0].email) });
}));

app.post("/api/auth/mfa/confirm", requireAuth, asyncRoute(async (req, res) => {
  const parsed = z.object({ code: z.string().regex(/^\d{6}$/) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter the six-digit code from your authenticator app." });
  const pending = await pool.query("SELECT secret_ciphertext, secret_iv, secret_tag, enabled_at FROM linkup.user_mfa WHERE user_id = $1", [req.auth.user_id]);
  if (!pending.rowCount || pending.rows[0].enabled_at) return res.status(409).json({ error: "Start MFA setup before confirming it." });
  let valid = false;
  try { valid = verifyTotp(decryptSecret(pending.rows[0]), parsed.data.code); } catch { valid = false; }
  if (!valid) return res.status(400).json({ error: "The authenticator code is not valid. Check your device time and try again." });
  const codes = Array.from({ length: 10 }, () => recoveryCode());
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("UPDATE linkup.user_mfa SET enabled_at = now(), updated_at = now() WHERE user_id = $1", [req.auth.user_id]);
    await client.query("DELETE FROM linkup.user_mfa_recovery_codes WHERE user_id = $1", [req.auth.user_id]);
    for (const code of codes) await client.query("INSERT INTO linkup.user_mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)", [req.auth.user_id, hashStoredToken(code)]);
    await audit(client, { actorUserId: req.auth.user_id, subjectUserId: req.auth.user_id, eventType: "auth.mfa_enabled", req });
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
  res.set("Cache-Control", "no-store");
  res.json({ message: "Authenticator-based MFA is enabled. Save these recovery codes somewhere safe; they are shown only once.", recoveryCodes: codes });
}));

app.post("/api/auth/mfa/disable", requireAuth, asyncRoute(async (req, res) => {
  const parsed = z.object({ currentPassword: z.string().min(1).max(128), code: z.string().regex(/^\d{6}$/) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter your current password and authenticator code." });
  const [account, mfa] = await Promise.all([
    pool.query("SELECT password_hash FROM linkup.users WHERE id = $1", [req.auth.user_id]),
    pool.query("SELECT secret_ciphertext, secret_iv, secret_tag, enabled_at FROM linkup.user_mfa WHERE user_id = $1", [req.auth.user_id])
  ]);
  if (!account.rowCount || !(await verifyPassword(account.rows[0].password_hash, parsed.data.currentPassword))) return res.status(403).json({ error: "Current password is incorrect." });
  if (!mfa.rowCount || !mfa.rows[0].enabled_at) return res.status(409).json({ error: "MFA is not enabled." });
  let valid = false;
  try { valid = verifyTotp(decryptSecret(mfa.rows[0]), parsed.data.code); } catch { valid = false; }
  if (!valid) return res.status(403).json({ error: "Authenticator code is incorrect." });
  await pool.query("DELETE FROM linkup.user_mfa_recovery_codes WHERE user_id = $1", [req.auth.user_id]);
  await pool.query("DELETE FROM linkup.user_mfa WHERE user_id = $1", [req.auth.user_id]);
  await audit(pool, { actorUserId: req.auth.user_id, subjectUserId: req.auth.user_id, eventType: "auth.mfa_disabled", req });
  res.json({ message: "MFA has been disabled. Privileged tools remain locked until it is enabled again." });
}));

app.get("/api/admin/audit-logs", requireAuth, requirePermission("audit_logs.read"), asyncRoute(async (req, res) => {
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 50, 1), 100);
  const result = await pool.query(
    `SELECT id, actor_user_id, subject_user_id, event_type, outcome, metadata, created_at
     FROM linkup.audit_logs ORDER BY created_at DESC LIMIT $1`,
    [limit]
  );
  res.json({ auditLogs: result.rows });
}));

app.use((error, req, res, _next) => {
  const requestId = req.get("X-Client-Request-ID") || randomUUID();
  if (error.message === "Origin is not allowed.") return res.status(403).json({ error: "Origin is not allowed.", requestId });
  if (error.type === "entity.too.large") return res.status(413).json({ error: "Files must be 5 MB or smaller.", requestId });
  const statusCode = Number(error.status || error.statusCode) >= 400 && Number(error.status || error.statusCode) < 600
    ? Number(error.status || error.statusCode) : 500;
  console.error("LINKUP API request failed:", JSON.stringify({
    requestId, method: req.method, path: req.originalUrl.split("?")[0],
    status: statusCode, name: error.name, code: error.code || null,
    message: error.message, stack: error.stack
  }));
  if (res.headersSent) return;
  res.status(statusCode).json({
    error: statusCode >= 500 ? "An unexpected server error occurred." : (error.message || "The request could not be completed."),
    requestId
  });
});

module.exports = { app };
