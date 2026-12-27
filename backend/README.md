# LINKUP Authentication API

Node.js API for account registration, email verification, login, session management, password recovery, and permission-aware account data.

## Architecture

- Public website: GitHub Pages at `https://jenkinsmulbah.github.io/Linkup-project/`
- API: Railway Node.js service
- Database: Neon PostgreSQL, database `linkup_db`, schema `linkup`
- Password hashing: Argon2id
- Sessions: random opaque browser token; only a peppered SHA-256 digest is stored in PostgreSQL
- Authorization: database-backed roles and permissions
- Audit: security-relevant account events recorded in `linkup.audit_logs`
- Transactional email: Resend HTTPS API

The API never exposes a database connection string or password hash to the browser. Do not place production secrets in GitHub.

## Local setup

Requires Node.js 22 or later.

1. Copy `.env.example` to `.env`.
2. Set `DATABASE_URL` to the Neon connection string for `linkup_db`.
3. Set independent random values for `CSRF_SECRET` and `SESSION_PEPPER` (at least 32 characters each).
4. Create a Resend API key with Sending access, verify the sending domain, and set `RESEND_API_KEY` and `MAIL_FROM`.
5. Install dependencies with `npm install`.
6. Start with `npm run dev`.

Use the Neon pooled connection string where available. Require TLS. The database role must have the minimum privileges needed for the `linkup` schema; do not use a browser-exposed credential.

## Email delivery

LINKUP sends verification and password-reset messages through the Resend HTTPS API. Keep `RESEND_API_KEY` only in the backend environment; never expose it in frontend code or source control. Use a Resend API key with Sending access, restricted to LINKUP's verified sending domain where possible. Set `MAIL_FROM` to an address on that verified domain.

Email delivery remains disabled until both the API key and a non-placeholder sender address are configured. The API fails closed rather than silently creating an account without a working email-verification path.

## Dedicated database role

Before connecting Railway, create a restricted application role rather than using the Neon project owner. In Neon SQL Editor, run `ops/create-api-role.sql` after replacing its password placeholder with a unique strong password. After all application tables exist, run `ops/harden-api-role.sql` as the database owner. Then obtain a connection string for database `linkup_db` and role `linkup_api` from Neon, and store it as Railway's `DATABASE_URL`. Keep the password only in Neon/Railway secret settings. The hardened role cannot directly modify role assignments, role definitions, permissions, platform ownership or audit history; member-role assignment is exposed through a narrowly scoped SECURITY DEFINER function.

## Required environment variables

- `DATABASE_URL`
- `APP_BASE_URL`: public website base URL, including its project path, e.g. `https://jenkinsmulbah.github.io/Linkup-project`
- `ALLOWED_ORIGINS`: comma-separated exact origins; use `https://jenkinsmulbah.github.io`, not a URL with a path
- `CSRF_SECRET`, `SESSION_PEPPER`
- `RESEND_API_KEY`, `MAIL_FROM`

Account registration grants immediate access and does not depend on email verification. When the mail provider is configured, LINKUP sends a verification link after signup; delivery failure does not block account creation. Members can request another verification link while their account remains unverified. Password-reset delivery is unavailable until the mail provider is configured. Store all secrets in Railway environment variables, never in source control.

## Browser security model

GitHub Pages and Railway are cross-site. Production cookies therefore use `SameSite=None; Secure`. The session cookie is HttpOnly and Secure, and has the `__Host-` prefix. Session tokens are random opaque values; PostgreSQL stores only a keyed SHA-256 digest. TLS is required.

The browser must call `GET /api/auth/csrf` with credentials included, retain the returned `csrfToken` in memory, and send it as `X-CSRF-Token` on every state-changing request. The server stores the nonce in an HttpOnly cookie and validates an HMAC. CORS permits only the configured exact origins and credentials. Do not use wildcard origins with credentialed requests.

The API uses a strict origin allowlist and a custom CSRF header. Do not remove these controls. Re-evaluate the cookie and CSRF model if LINKUP moves to a custom same-site domain or a same-origin reverse proxy.

## API routes

- `GET /api/health`
- `GET /api/auth/csrf`
- `POST /api/auth/register`
- `POST /api/auth/resend-verification`
- `POST /api/auth/verify-email`
- `POST /api/auth/login`
- `POST /api/auth/logout`
- `POST /api/auth/logout-all`
- `GET /api/auth/me`
- `POST /api/auth/password-reset/request`
- `POST /api/auth/password-reset/confirm`
- `POST /api/auth/password/change`
- `GET /api/admin/audit-logs` (requires `audit_logs.read`)

All POST requests require a valid CSRF token. Browser requests that use cookies must set `credentials: "include"`.

## One-time owner bootstrap

Public registration always assigns the `member` role. It cannot assign administrator or owner roles.

After a verified account has been created and email delivery has been tested, the platform operator can run the one-time CLI command from a trusted environment:

```sh
npm run bootstrap:owner -- --email=verified-owner@example.com
```

The command requires the account to be active and email-verified, and refuses to run if platform ownership is already assigned. It is not an HTTP endpoint. Do not run it against production until the intended owner account has been verified and the operator has confirmed the target database.

## Deployment notes

Railway settings:
- Runtime: Node
- Root directory: `backend`
- Build command: `npm install`
- Start command: `npm start`
- Health check: `/api/health`
- Branch: `main`

Do not expose production secrets in GitHub or browser code.

## Security limitations

This is the first API implementation, not a completed production security certification. Before production launch, add automated integration tests, email-delivery monitoring, security headers review, dependency audit, operational alerts, MFA for privileged accounts, and administrative workflows with explicit permission checks and audit coverage.

## Database privilege boundary

The Railway runtime must use `linkup_api`, never the Neon project owner. Apply `ops/mfa-schema.sql` and the additive pre-deployment role/function migration first; deploy the updated API; then apply `ops/harden-api-role.sql` to revoke broad table/sequence grants and restore only the table-specific privileges used by the API. Public registration calls `linkup.assign_member_role`, a fixed-purpose function that can assign only the ordinary `member` role; direct writes to role and ownership tables remain unavailable to the runtime role. Do not run the final hardening migration before the new API version is deployed, or registration on the old version will fail.

Row-Level Security is not enabled as a cosmetic control. This API currently uses a trusted server-side database role and performs authorization in backend routes. Meaningful per-user RLS requires request-scoped database transactions and identity context on every query; enabling policies without that architectural change could either break production or create policies that do not isolate users. Implement RLS as a separate tested migration after that refactor.

## Remaining launch security requirements

- Authenticator-app MFA (TOTP) is available under Account settings. Enrolled accounts must provide a time-based code at login; unused recovery codes are accepted once. Owner/administrator access to permission-gated platform tools is blocked until MFA is enabled. Configure `MFA_ENCRYPTION_KEY` as a unique 32-byte key encoded as 64 hexadecimal characters in Railway before deploying MFA support. Back it up securely: losing it makes stored authenticator secrets undecryptable.
- Age eligibility currently uses a validated date-of-birth plus explicit self-attestation; it is not identity-verified age assurance. If stronger assurance is required, select a compliant verification provider and minimize retained identity data.
- Restrict Neon network access only after confirming stable Railway egress addresses or a supported private-network path. Enabling `block_public_connections` without a verified private route will disconnect the production API.
- Review every production secret in Railway and rotate credentials if historical exposure is ever confirmed.
