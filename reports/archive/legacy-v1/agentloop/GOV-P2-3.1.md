# GOV-P2-3.1 — Owner Console Session Authentication & CSRF Hardening

## 1. Task Metadata & Baseline

- **Task ID:** `GOV-P2-3.1`
- **Phase:** `P2 — Component Integration`
- **Baseline Commit:** `8c0d013396780fa123024076d86b1ebd851e73f7`
- **Approved Architecture:** `reports/architecture/GOV-P2-3.0-OWNER-CONSOLE-OPERATIONAL-CONTROL-DESIGN.md` (including `C1` and `C1-R1`)
- **Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`**

---

## 2. Implementation Summary

- **Session Auth, Named Pipe Bootstrap, CSRF, & Rate Limiting (`implementation/owner-console/src/auth.js`):**
  - Ephemeral 256-bit `sessionSecret` per server instance; HMAC-SHA256 signed `gov_session` cookie (`HttpOnly; SameSite=Strict; Path=/`; `Secure` omitted for plain HTTP loopback `127.0.0.1` so local browsers send the cookie).
  - Windows Named Pipe server (`\\.\pipe\governance-console-bootstrap-<pid>-<hex>`) issuing single-use CSPRNG bootstrap codes (`60s` TTL, `3`-attempt limit, SHA-256 digest constant-time verification via `crypto.timingSafeEqual`).
  - Immediate in-memory purge of bootstrap code upon exchange, expiry, or 3 failed attempts; sliding-window rate limiter (`429`) on bootstrap attempts.
- **HTTP Enforcement (`implementation/owner-console/src/server.js`):**
  - `POST /api/auth/bootstrap` implemented as the **sole** unauthenticated session-establishment exception under `/api/*`: `POST`-only, `application/json` body only (`400`/`415`/`413`), rejects URL query strings (`400`), rejects missing or unexpected `Origin` (`403`), returns uniform generic `401` (`"Invalid or expired bootstrap code."`).
  - All other `/api/*` endpoints (`GET /api/session`, `POST /api/auth/logout`, `/api/overview`, `/api/connections`, `/api/tasks`, `/api/events`, `POST /api/diagnostics/run`) fail closed (`401`) without a valid `gov_session` cookie.
  - All mutating endpoints require exact allowed `Origin` (`403`) and valid `X-Governance-CSRF` header (`403`).
- **UI Unlock & Logout (`implementation/owner-console/public/{index.html,app.js}`):**
  - Added `#auth-panel` unlock form submitting `{ code }` via `POST /api/auth/bootstrap`, in-memory `csrfToken` handling for `POST /api/diagnostics/run`, and `POST /api/auth/logout`.

---

## 3. Verification Results (`[VERIFIED]`)

| Suite | Command | Exit Code | Result |
| --- | --- | --- | --- |
| Owner Console + Auth/CSRF | `node --test test\owner-console.test.js` (`implementation/owner-console`) | `0` | **`4/4 PASS`** (`0` fail, `0` skipped, `1299.4495 ms`) |
| Browser Extension | `node --test test\extension.test.js` (`implementation/browser-extension`) | `0` | **`10/10 PASS`** (`0` fail, `0` skipped, `241.3031 ms`) |

### Covered `GOV-P2-3.1` Test Scenarios
- Unauthenticated `/api/session`, `/api/overview`, `/api/connections`, `/api/tasks`, `/api/events`, and `/api/diagnostics/run` fail closed (`401`).
- Named Pipe bootstrap success (`gov_session` `HttpOnly; SameSite=Strict; Path=/`, `csrfToken`), replay rejection (`401`), 3-attempt invalidation (`401`), and `60s` expiry (`401`).
- `GET /api/auth/bootstrap` (`405`), `?code=...` query string (`400`), missing `Origin` (`403`), unexpected `Origin` (`403`).
- Tampered cookie (`401`), session expiry (`401`), logout invalidation + cookie `Max-Age=0` (`401` on subsequent `/api/overview`).
- Missing/invalid `X-Governance-CSRF` (`403`), missing `Origin` on mutation (`403`), rate limit (`429`), and zero bootstrap secrets in `server.js` `stdout`/`stderr`.

---

## 4. Changed-File Inventory & Scope Guardrails

- **Created:**
  - `implementation/owner-console/src/auth.js`
  - `reports/agentloop/GOV-P2-3.1.md`
- **Modified:**
  - `implementation/owner-console/src/server.js`
  - `implementation/owner-console/public/index.html`
  - `implementation/owner-console/public/app.js`
  - `implementation/owner-console/test/owner-console.test.js`
  - `implementation/owner-console/README.md`
- **Unchanged Production State:** DPAPI PET credential (`pet-token.dpapi.json` -> `True`), Edge `HKCU` registration (`True`), Broker permissions, and Windows policies untouched.
