# GOV-P1 — MVP Architecture & Delivery Acceleration Report (`R3`)

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**Task Lineage:** `GOV-P1` (`01c9bc56f96ad1a3e560f7985abe9102aebc6ee8`) → `GOV-P1-R1` (`0295e12a4f1d0826c0afa34254aa49a160b9a8a7`) → `GOV-P1-R2` (`5cb8ffc19dd9e46b9476a96e83e95dc8c9b86043`) → `GOV-P1-R3`  
**Last Updated:** `2026-12-17`

---

## 1. Authoritative OpenAI Connectivity & Runtime Invocation
- **Official Sources:**
  - `https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt`
  - `https://github.com/openai/tunnel-client` (`docs/onboarding.md`, `docs/permissions.md`, `docs/connectors.md`)
- **Primary Process Tree & Runtime Invocation:**
  - `Governance Core → tunnel-client-runtime.exe → MCP stdio child (node.exe mcp-stdio-server.js)`
  - Runtime command uses **`--mcp.command`** (or `MCP_COMMAND` env var) and **`--mcp.stdio-failure-policy=exit`** (distinct from `init` profile-generation syntax `--mcp-command`).
  - Single active `tunnel-client` instance per `tunnel_id` (`Recreate` stop-before-start semantics). `CONTROL_PLANE_API_KEY` is passed only to `tunnel-client` and scrubbed from the MCP child env. No local OAuth server is needed on the primary path.
- **Hosted 120s Deadline & Bounds:** Per-tool timeout `25 s` default / `30 s` hard ceiling (`TOOL_TIMEOUT`) below the `120 s` hosted deadline; bounded payloads (`128 KB` read, `64 KB` log tail, `32 KB` Inbox body, `200`-item list cap); no assumption that progress notifications extend the hosted deadline.

## 2. Task Inbox Identity Semantics (`submissionSource` vs. `submittedBy`)
- `submissionSource` records the delivery channel/tunnel (e.g., `chatgpt-web-tunnel:<tunnel_id>`, `owner-desktop`). A `tunnel_id` identifies the routing channel, **not** a verified individual human.
- `submittedBy` records an authenticated human/actor **only when actually verified**. On the primary stdio `tunnel-client` path (which has no HTTP `Authorization`-header forwarding hop), individual user identity cannot be verified, so Governance sets `submittedBy = "UNKNOWN_ACTOR"`.
- Caller attempts to supply `submissionSource`, `submittedBy`, `submittedAtUtc`, `status`, or `approvedBy` are rejected fail-closed (`FORBIDDEN_SERVER_OWNED_FIELD`), and Owner approval remains mandatory before execution.

## 3. Corrected Dependency Graph & Remaining Blocker
- **After `GOV-P1-R3` approval:** `GOV-P1-1` → `GOV-P1-2` → `GOV-P1-3` (and `GOV-P1-5`) may proceed immediately without waiting for `GOV-P1-0`.
- **`GOV-P1-0` (Feasibility Gate):** Required **only before `GOV-P1-4`** (ChatGPT Web E2E). If `GOV-P1-0` fails, only `GOV-P1-4` is marked `BLOCKED` with documented fallback. Never disclose API keys/credentials in Git, reports, or chat.
- **Validation:** `0` broken relative Markdown links, `0` missing doc metadata (`Owner`/`Purpose`), `0` ADR changes, `0` frozen source files modified, and `0` runtime/`broker-test`/`AgentLoop` changes.
- **Remaining Blocker before `GOV-P1-1`:** Independent Architect review and Owner approval of `GOV-P1-R3`.
