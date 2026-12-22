# LINKUP Authentication API

Node.js API for account registration, email verification, login, session management, password recovery, and permission-aware account data.

## Architecture

- Public website: GitHub Pages at `https://jenkinsmulbah.github.io/Linkup-project/`
- API: separate Render Node.js web service
- Database: Neon PostgreSQL, database `linkup_db`, schema `linkup`
- Password hashing: Argon2id
- Sessions: random opaque browser token; only a peppered SHA-256 digest is stored in PostgreSQL
- Authorization: database-backed roles and permissions
- Audit: security-relevant account events recorded in `linkup.audit_logs`

The API never exposes a database connection string or password hash to the browser. Do not place production secrets in GitHub.

## Local setup

Requires Node.js 22 or later.

1. Copy `.env.example` to `.env`.
2. Set `DATABASE_URL` to the Neon connection string for `linkup_db`.
3. Set independent random values for `CSRF_SECRET` and `SESSION_PEPPER` (at least 32 characters each).
4. Configure SMTP before enabling account registration and password reset.
5. Install dependencies with `npm install`.
6. Start with `npm run dev`.

Use the Neon pooled connection string where available. Require TLS. The database role must have the minimum privileges needed for the `linkup` schema; do not use a browser-exposed credential.

## Dedicated database role

Before connecting Render, create a restricted application role rather than using the Neon project owner. In Neon SQL Editor, run the statements in `ops/create-api-role.sql` after replacing its password placeholder with a unique strong password. Then obtain a connection string for database `linkup_db` and role `linkup_api` from Neon, and store it as Render's `DATABASE_URL`. Keep the password only in Neon/Render secret settings.

## Required environment variables

- `DATABASE_URL`
- `APP_BASE_URL`: public website base URL, including its project path, e.g. `https://jenkinsmulbah.github.io/Linkup-project`
- `ALLOWED_ORIGINS`: comma-separated exact origins; use `https://jenkinsmulbah.github.io`, not a URL with a path
- `CSRF_SECRET`, `SESSION_PEPPER`
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`

Registration and password-reset mail fail closed when SMTP is not configured. SMTP is provider-neutral; select a delivery provider and enter its credentials in Render's environment settings, never in source control.

## Browser security model

GitHub Pages and Render are cross-site. Production cookies therefore use `SameSite=None; Secure`. The session cookie is HttpOnly and Secure, and has the `__Host-` prefix. Session tokens are random opaque values; PostgreSQL stores only a keyed SHA-256 digest. TLS is required.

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

After a verified account has been created and SMTP delivery has been tested, the platform operator can run the one-time CLI command from a trusted environment:

```sh
npm run bootstrap:owner -- --email=verified-owner@example.com
```

The command requires the account to be active and email-verified, and refuses to run if platform ownership is already assigned. It is not an HTTP endpoint. Do not run it against production until the intended owner account has been verified and the operator has confirmed the target database.

## Deployment notes

Render settings:
- Runtime: Node
- Root directory: `backend`
- Build command: `npm install`
- Start command: `npm start`
- Health check: `/api/health`
- Branch: `phase-2-auth-backend` until reviewed and promoted intentionally

Do not deploy until the SMTP provider and credentials are configured. Use Render environment variables for all secrets. Do not modify the existing Neroxa service.

## Security limitations

This is the first API implementation, not a completed production security certification. Before production launch, add automated integration tests, email-delivery monitoring, security headers review, dependency audit, operational alerts, MFA for privileged accounts, and administrative workflows with explicit permission checks and audit coverage.
