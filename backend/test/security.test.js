process.env.NODE_ENV = "test";
process.env.APP_BASE_URL = "https://example.test";
process.env.DATABASE_URL = "postgresql://test:test@localhost/test";
process.env.CSRF_SECRET = "test-csrf-secret-that-is-long-enough-for-validation";
process.env.SESSION_PEPPER = "test-session-pepper-that-is-long-enough-validation";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  randomToken, hashStoredToken, csrfTokenForNonce, verifyCsrf
} = require("../src/security");

test("random tokens are URL-safe and unpredictable-length values", () => {
  const token = randomToken();
  assert.match(token, /^[A-Za-z0-9_-]{40,50}$/);
});

test("stored token hashes are fixed-length lowercase SHA-256 hex", () => {
  const digest = hashStoredToken("example-session-token");
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(digest, hashStoredToken("example-session-token"));
  assert.notEqual(digest, hashStoredToken("different-session-token"));
});

test("CSRF tokens validate only for their originating nonce", () => {
  const nonce = randomToken();
  const csrf = csrfTokenForNonce(nonce);
  assert.equal(verifyCsrf(nonce, csrf), true);
  assert.equal(verifyCsrf("another-nonce", csrf), false);
  assert.equal(verifyCsrf(nonce, "invalid-token"), false);
  assert.equal(verifyCsrf("", csrf), false);
});
