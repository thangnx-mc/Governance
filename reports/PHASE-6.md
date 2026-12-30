# Báo cáo Phase 6 (`T60`) — Kiểm thử Bảo mật & Ma trận Negative

**Ngày:** 2026-12-30  
**Môi trường:** Windows 11 (`Microsoft Windows NT 10.0.26300.0`), Node.js `v24.16.0`, Electron `45.8.2`  
**Trạng thái:** Hoàn thành `T60`, **DỪNG trước `T61`** (chưa thực hiện `electron-builder` / installer / auto-update).

## 1. Tổng hợp kết quả đánh giá

- **Critical:** `0`
- **High:** `0`
- **Trạng thái cổng `T60`:** **ĐẠT** (toàn bộ ma trận negative trên cả Core, Providers, MCP Server, Owner CLI và Electron Desktop App đóng gói/build thật đều pass, không có test skip hay nới assertion).

## 2. Ma trận kiểm thử Negative (Negative Security Matrix)

| Nhóm kiểm thử | Kịch bản tấn công / ranh giới kiểm tra | Bằng chứng test | Kết quả |
|---|---|---|---|
| **Core Trust Boundaries (`TB-01`..`TB-11`) & Artifacts** | Prototype pollution, thay thế `#settings`/service facade, replay token đã dùng, `Function.prototype.call`/`apply`/`Object.getPrototypeOf` mutation, test hook rò vào gói production | `prototype-and-recovery-boundary.test.ts`, `trusted-invocation-intrinsic.test.ts`, `policy-audit-redaction.test.ts`, `scripts/verify-prod-artifacts.mjs` | **PASS** |
| **Windows Native & Process Containment** | Pre-assignment Job Object race (`CREATE_SUSPENDED` → `AssignProcessToJobObject` → `ResumeThread`), decoy `git.exe`/`cmd.exe`/`powershell.exe` ở gốc project, Kill Switch đóng cả cây tiến trình con, CLI `agy` không sandbox | `windows-native.test.ts`, `terminal-supervision.test.ts`, `t41r-remediation.test.ts`, `t41b-cli-policy.test.ts` | **PASS** |
| **MCP OAuth 2.1 + PKCE & Bridge** | `/oauth/authorize` từ chối khi thiếu Owner pairing code TTY, `Origin` lạ bị `403`, `allowlist` redirect URI, idempotency conflict hash, path ngoài `readRoots`/`docRoots`, validation chỉ nhận `profileId`, `APP_OFFLINE`, lệch đường dẫn chuẩn `WORKSPACE_PROJECT_MISMATCH` | `mcp-stdio-read.test.ts`, `mcp-http-oauth.test.ts`, `mcp-doc-mutation.test.ts`, `mcp-validation-profile.test.ts`, `mcp-mode-a-broker.test.ts`, `t15r-remediation.test.ts`, `t15s-polish.test.ts`, `t45w-e2e-wiring.test.ts` | **PASS** |
| **Providers & Fail-Closed Adapters** | Output giả mạo `TOOL_INTENT` từ MCP ngoài, secret leak trong log/SSE 401, thiếu DPAPI key non-loopback, thiếu Executor trả `NO_EXECUTOR_ADAPTER` (không rơi về `fake`, không tạo evidence) | `providers-contract.test.ts`, `api-adapters.test.ts`, `cli-adapter.test.ts`, `mcp-client-adapter.test.ts`, `t45x-real-adapters-e2e.test.ts` | **PASS** |
| **Desktop App Negative Matrix (`T60`)** | `contextIsolation`/`sandbox`/no `nodeIntegration`, Zod `.strict()` chặn giả mạo `actor`/`ownerApproved`, chặn đọc `../outside.txt`/`.env`/`.git/HEAD`, DPAPI write-only không lộ ở `getSettings`/`EventBus`, `Turbo != Deny`, shell luôn `ASK`, Kill Switch chặn `gateway` + `terminalCreate`, `dataDir` không chồng `projectsRoot`, `mcpApproved=false` mặc định, cách ly `NFR-012` | [`apps/desktop/test/t60-security-negative-matrix.test.ts`](../apps/desktop/test/t60-security-negative-matrix.test.ts) | **PASS** |

## 3. Bộ lệnh chuẩn xác minh cuối `T60`

- `npm.cmd run build`: `EXIT=0`
- `npm.cmd run typecheck`: `EXIT=0`
- `npm.cmd run typecheck:prod`: `EXIT=0`
- `npm.cmd run verify-prod-artifacts`: `EXIT=0` (`extractedFiles=34 distJs=16 distDts=16 externalConsumer=OK forbiddenSymbols=0 cleanup=OK PASS`)
- `npm.cmd run doc-link-check`: `EXIT=0` (`broken=0 missing=0`)
- `npm.cmd test`: `EXIT=0` (**117/117 pass, 0 fail, 0 skipped**)
