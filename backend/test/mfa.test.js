process.env.NODE_ENV = "test";
process.env.MFA_ENCRYPTION_KEY = "0123456789abcdef".repeat(4);

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  base32Encode, base32Decode, generateTotpSecret, totpCode, verifyTotp,
  encryptSecret, decryptSecret, recoveryCode, provisioningUri
} = require("../src/mfa");

test("Base32 encoding and decoding round-trip", () => {
  const source = Buffer.from("LINKUP MFA");
  assert.deepEqual(base32Decode(base32Encode(source)), source);
});

test("TOTP follows the RFC 6238 six-digit time-based format", () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  assert.equal(totpCode(secret, 59000), "287082");
  assert.equal(verifyTotp(secret, "287082", 59000), true);
  assert.equal(verifyTotp(secret, "000000", 59000), false);
});

test("generated secrets are suitable for authenticator apps", () => {
  const secret = generateTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.equal(base32Decode(secret).length, 20);
});

test("MFA secrets are authenticated-encrypted at rest", () => {
  const secret = generateTotpSecret();
  const encrypted = encryptSecret(secret);
  assert.notEqual(encrypted.secret_ciphertext, secret);
  assert.equal(decryptSecret(encrypted), secret);
  assert.throws(() => decryptSecret({ ...encrypted, secret_tag: Buffer.alloc(16).toString("base64") }));
});

test("recovery codes are random and provisioning URI identifies LINKUP", () => {
  const code = recoveryCode();
  assert.match(code, /^[A-F0-9]{18}$/);
  const uri = provisioningUri("JBSWY3DPEHPK3PXP", "member@example.com");
  assert.match(uri, /^otpauth:\/\/totp\/LINKUP%3Amember%40example.com\?/);
});
