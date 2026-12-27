const crypto = require("node:crypto");
const argon2 = require("argon2");
const config = require("./config");

const SESSION_COOKIE = config.cookieSecure ? "__Host-linkup_session" : "linkup_session";

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

function sha256(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function hashStoredToken(value) {
  return sha256(`${config.SESSION_PEPPER}:${value}`);
}

function signCsrf(nonce) {
  return crypto.createHmac("sha256", config.CSRF_SECRET).update(nonce).digest("base64url");
}

function safeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function csrfTokenForNonce(nonce) {
  const payload = `${Date.now()}.${nonce}`;
  return `${payload}.${signCsrf(payload)}`;
}

function verifyCsrf(submitted) {
  if (typeof submitted !== "string") return false;
  const separator = submitted.lastIndexOf(".");
  if (separator <= 0 || separator === submitted.length - 1) return false;
  const payload = submitted.slice(0, separator);
  const signature = submitted.slice(separator + 1);
  const firstSeparator = payload.indexOf(".");
  if (firstSeparator <= 0 || firstSeparator === payload.length - 1) return false;
  const issuedAt = Number(payload.slice(0, firstSeparator));
  const ageMs = Date.now() - issuedAt;
  if (!Number.isSafeInteger(issuedAt) || ageMs < -60_000 || ageMs > 24 * 60 * 60 * 1000) return false;
  return safeEqual(signCsrf(payload), signature);
}

async function hashPassword(password) {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1
  });
}

async function verifyPassword(encodedHash, password) {
  try {
    return await argon2.verify(encodedHash, password);
  } catch {
    return false;
  }
}

function setSessionCookie(res, token, maxAgeMs) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "none",
    path: "/",
    maxAge: maxAgeMs
  });
}

function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "none",
    path: "/"
  });
}

module.exports = {
  SESSION_COOKIE, randomToken, hashStoredToken,
  csrfTokenForNonce, verifyCsrf, hashPassword, verifyPassword,
  setSessionCookie, clearSessionCookie
};
