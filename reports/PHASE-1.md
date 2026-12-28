# Phase 1 — Execution & Remediation Report (T10–T15R)

- **Môi trường:** `Microsoft Windows NT 10.0.26300.0`, Node.js `v24.16.0`
- **SHA nền đầu Phase 1 (cổng Phase 0):** `e0160f7537adf7cad194c359d94d6e04983b34c9` (tag `phase-0`)
- **Trạng thái:** Đã hoàn tất `T10`–`T15` và `T15R` (khắc phục 6 điểm review Phase 1); **DỪNG trước `T16` để chờ Tech Lead review lại.**

## Các task đã hoàn tất

| Task | Commit | Nội dung chính |
|---|---|---|
| `T10` | `29701b2` | `packages/owner-cli`: yêu cầu TTY, ký bản phê duyệt workspace/manifest bằng HMAC-SHA256 (khoá DPAPI `CurrentUser`), loader chỉ đọc, giữ nguyên kênh fail-closed Phase 0. |
| `T11` | `80b27df` | `packages/mcp-server` (stdio): 6 tool đọc (`list_workspaces`, `list_project_docs`, `read_project_file`, `search_project_docs`, `inspect_git_state`, `get_evidence`), giới hạn 128 KB, chặn traversal/junction/`.env`, che secret. |
| `T12` | `48e77f4` | Streamable HTTP loopback (`127.0.0.1`), `Host`/`Origin` guard, OAuth 2.1 + PKCE (`S256`, discovery, DCR, refresh rotation, aud/scope/exp/replay checks). |
| `T13` | `f1175ee` | 3 tool sửa tài liệu (`create_doc_file`, `update_doc_file`, `patch_doc_file`) trong `allowedDocRoots`, hỗ trợ `dryRun`, backup, hash trước/sau, diff, audit/evidence, `idempotencyKey`. |
| `T14` | `911ef2d` | `runVerifiedDiskValidationProfile` (DPAPI+HMAC + `manifestHash` + Windows Job Object) và MCP tool `run_validation_profile` (chỉ nhận `profileId`, gắn `commitSha` + `evidenceId`, giết cây tiến trình khi timeout). |
| `T15` | `b3c8c73` | `ModeABroker` SQLite WAL (`mcp-broker.db`) và 3 MCP tool (`submit_work_request`, `apply_app_code_change`, `get_execution_status`), fail-closed `APP_OFFLINE`, `idempotencyKey`, `ttlMs`, stage timestamps. |
| `T15R` | `pending` | Khắc phục 6 điểm review Phase 1 theo TDD (`T15R-1`..`T15R-6`), cập nhật test T12–T15 theo luồng pairing code. |

## Tóm tắt 6 mục khắc phục `T15R` (đều kiểm tra TDD đỏ trước khi sửa)

1. **OAuth pairing code & consent (`T15R-1`):** `GET /oauth/authorize` render trang consent HTML hiển thị client, `redirect_uri`, `scope` (không tự cấp code); `POST /oauth/authorize` yêu cầu mã ghép nối tạo từ Owner CLI (TTY, 192-bit random, dùng 1 lần, TTL 5 phút, khoá sau 5 lần thử sai); `redirect_uri` theo allowlist cấu hình; giới hạn số client đăng ký (`maxRegisteredClients`).
2. **Per-request `McpServer` (`T15R-2`):** Mỗi request `POST /mcp` tạo một `McpServer` riêng (dùng chung `host` và `broker`), kiểm chứng 2 request đồng thời.
3. **`publicBaseUrl` & HTTP CLI (`T15R-3`):** Hỗ trợ `publicBaseUrl` cho `issuer`, `resource`, metadata OAuth và `Host` allowlist trong khi vẫn chỉ bind `127.0.0.1`; thêm `packages/mcp-server/src/http-cli.ts` (`governance-mcp-http` / `npm run mcp:http`).
4. **Idempotency conflict (`T15R-4`):** Gắn SHA-256 toàn bộ nội dung yêu cầu cho doc tools và `ModeABroker` (`PRAGMA user_version = 2`); cùng key khác nội dung trả `IDEMPOTENCY_CONFLICT`.
5. **Owner CLI confirmation (`T15R-5`):** `runOwnerCli` in tóm tắt và bắt gõ lại chính xác `workspaceId` / `profileId` trước khi ghi (`OWNER_CONFIRMATION_MISMATCH` nếu sai).
6. **Non-blocking validation (`T15R-6`):** `runVerifiedDiskValidationProfileAsync` chạy `execFile` bất đồng bộ không chặn event loop; kiểm chứng `list_workspaces` hoàn tất trước khi `run_validation_profile` kết thúc.

## Kết quả bộ lệnh chuẩn (sau chỉnh sửa cuối của `T15R`)

| Lệnh | Exit Code | Kết quả | Thời gian |
|---|---|---|---|
| `npm.cmd run build` | `0` | Build sạch `@governance/core`, `@governance/owner-cli`, `@governance/mcp-server` | — |
| `npm.cmd run typecheck` | `0` | Không lỗi TypeScript trên root và các workspace | — |
| `npm.cmd run typecheck:prod` | `0` | Không lỗi TypeScript (`tsconfig.prod.json`) | — |
| `npm.cmd run verify-prod-artifacts` | `0` | `tarball=governance-0.1.0-phase0.tgz extractedFiles=32 distJs=15 distDts=15 externalConsumer=OK forbiddenSymbols=0 cleanup=OK PASS` | — |
| `npm.cmd run doc-link-check` | `0` | `files=8 links=7 broken=0 missing=0` | — |
| `npm.cmd test` | `0` | `49 passed, 0 failed, 0 skipped` (`--test-timeout=900000`) | `389138.3499ms` (`6m30s`) |

## Hạn chế còn lại
- `T16` (tunnel và thử nghiệm trực tiếp với ChatGPT Web) chưa thực hiện, chờ Tech Lead review và Owner cấp tunnel/tài khoản.
- Khoá HMAC phê duyệt của Owner CLI được bảo vệ bởi Windows DPAPI `CurrentUser`; tiến trình khác chạy cùng user Windows vẫn có thể giải mã trong phạm vi single-user desktop V1.
- File local `implementation/v2/mcp-cloud/wrangler.toml` được giữ nguyên, không stage và không commit.
