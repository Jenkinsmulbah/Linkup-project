const crypto = require("node:crypto");
const argon2 = require("argon2");
const config = require("./config");

const SESSION_COOKIE = config.cookieSecure ? "__Host-linkup_session" : "linkup_session";
const CSRF_COOKIE = config.cookieSecure ? "__Host-linkup_csrf" : "linkup_csrf";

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
  return signCsrf(nonce);
}

function verifyCsrf(nonce, submitted) {
  return Boolean(nonce && submitted && safeEqual(signCsrf(nonce), submitted));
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

function setCsrfCookie(res, nonce) {
  res.cookie(CSRF_COOKIE, nonce, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "none",
    path: "/",
    maxAge: 2 * 60 * 60 * 1000
  });
}

function clearCsrfCookie(res) {
  res.clearCookie(CSRF_COOKIE, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "none",
    path: "/"
  });
}

module.exports = {
  SESSION_COOKIE, CSRF_COOKIE, randomToken, hashStoredToken,
  csrfTokenForNonce, verifyCsrf, hashPassword, verifyPassword,
  setSessionCookie, clearSessionCookie, setCsrfCookie, clearCsrfCookie
};
