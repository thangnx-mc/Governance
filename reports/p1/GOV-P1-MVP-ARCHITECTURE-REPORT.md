# GOV-P1 — MVP Architecture & Delivery Acceleration Report (`R2`)

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**Task Lineage:** `GOV-P1` (`01c9bc56f96ad1a3e560f7985abe9102aebc6ee8`) → `GOV-P1-R1` (`0295e12a4f1d0826c0afa34254aa49a160b9a8a7`) → `GOV-P1-R2`  
**Last Updated:** `2026-12-17`

---

## 1. Authoritative OpenAI Connectivity & Tunnel Runtime Constraints
- **Official Sources:**
  - `https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt`
  - `https://github.com/openai/tunnel-client` (`docs/onboarding.md`, `docs/permissions.md`, `docs/connectors.md`)
- **Primary Local Transport & Auth Design (`stdio` via `--mcp-command`):**
  - Governance Core supervises a single `tunnel-client-runtime.exe` per `tunnel_id` (`Recreate` stop-before-start, `--mcp.stdio-failure-policy=exit`), which spawns `node.exe mcp-stdio-server.js` over private OS stdio pipes.
  - `CONTROL_PLANE_API_KEY` is passed **only** to `tunnel-client` and scrubbed from the MCP child env (which receives an explicit allowlist + non-secret `GOVERNANCE_TUNNEL_ID`). No listening HTTP port and no local OAuth 2.1 Authorization Server are needed on the primary path.
- **Conditional Fallback:** Loopback Streamable HTTP (`/mcp`) + OAuth 2.1/PKCE applies **only** if a public HTTPS fallback (`cloudflared` / Tailscale Funnel) is used.
- **Hosted 120s Deadline & Bounds:** Per-tool execution is capped at `25 s` default / `30 s` hard ceiling (`TOOL_TIMEOUT`) well below the `120 s` hosted tunnel deadline, with bounded payloads (`128 KB` read, `64 KB` log tail, `32 KB` Inbox body) and no assumption that progress notifications extend the hosted deadline.

## 2. Corrected Dependency Graph (`GOV-P1-0` Scoped to `GOV-P1-4` Only)
- **After `GOV-P1-R2` approval:** `GOV-P1-1` → `GOV-P1-2` → `GOV-P1-3` (and `GOV-P1-5`) may proceed immediately without waiting for `GOV-P1-0`.
- **`GOV-P1-0` (Feasibility Gate):** Required **only before `GOV-P1-4`** (ChatGPT Web E2E). If `GOV-P1-0` fails, only `GOV-P1-4` is marked `BLOCKED` with documented fallback. Owners must never disclose API keys or credentials in Git, reports, or chat.

## 3. Validation & Remaining Blockers
- **Validation:** Verified `0` broken relative Markdown links, `0` missing doc metadata (`Owner`/`Purpose`), `0` ADR modifications, `0` frozen source files modified, and `0` runtime/`broker-test`/`AgentLoop` changes.
- **Remaining Blocker before `GOV-P1-1`:** Independent Architect review and Owner approval of `GOV-P1-R2`. (`GOV-P1-0` blocks `GOV-P1-4` only.)
