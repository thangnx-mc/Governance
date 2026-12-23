# Governance V2 Cloud MCP (`governance-mcp-cloud`)

Cloudflare **Workers Free** + **D1 Free** (`$0/month`) remote MCP server for Governance V2.

## Free-Tier Setup & Provisioning (Owner Action Required)

1. Authenticate Wrangler (never enable Workers Paid or paid add-ons):
   ```powershell
   npx wrangler login
   npx wrangler whoami
   ```
2. Create the D1 Free database and record the `database_id` into `wrangler.toml`:
   ```powershell
   cd implementation\v2\mcp-cloud
   npx wrangler d1 create governance-mcp-db
   ```
3. Apply the D1 schema migration:
   ```powershell
   npx wrangler d1 migrations apply governance-mcp-db --remote
   ```
4. Provision secrets via `wrangler secret put` (never commit secrets):
   - `OAUTH_SIGNING_SECRET`: base64 32-byte random secret
   - `LOCAL_AGENT_TOKEN_HASH`: lowercase hex SHA-256 of the Windows Local Agent bearer token
   - `OWNER_CONSENT_PASSCODE_HASH` (optional): lowercase hex SHA-256 of Owner OAuth consent passcode
5. Deploy to `*.workers.dev` and set `PUBLIC_ORIGIN` in `wrangler.toml` to the assigned `https://governance-mcp-cloud.<subdomain>.workers.dev` URL, then redeploy:
   ```powershell
   npx wrangler deploy
   ```

## Rollback

- Instant Worker rollback: `npx wrangler rollback`
- Local fallback: `implementation/v2/mcp/src/mcp-http-server.js` remains intact and tested.
