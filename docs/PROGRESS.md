# Progress

**Cập nhật:** 2026-12-29 · **Task tiếp theo:** T23

- Phase 0: đã implement; TB-01..TB-11 đã qua review kỹ thuật; **T00 đã đạt toàn bộ trên Windows (`Microsoft Windows NT 10.0.26300.0`, Node `v24.16.0`) → Phase 0 nghiệm thu theo ADR-27.**
- Baseline gốc: `a567ed3` (2026-12-27) → `97d3765` (T00) → `27592e7` (T01).
- Phase 1 (T10–T16): đã hoàn thành và kiểm thử live với ChatGPT Web qua Cloudflare Tunnel; sẵn sàng chuyển Phase 2 (`T20`).
- Điểm chính sách Phase 0: đã quyết ở ADR-28.

| Task | Trạng thái | Commit | Ghi chú |
|---|---|---|---|
| T00 | DONE | `97d3765` | Thêm cờ `cleaned` cho `withProcessSupervisor` trong `windows-native.test.ts`; `npm ci`, `typecheck`, `typecheck:prod`, `verify-prod-artifacts`, `doc-link-check`, và 2 lần `npm test` liên tiếp (`35/35` pass) đều exit `0`. |
| T01 | DONE | `27592e7` | Xoá tài liệu cũ (`docs/README.md`, `docs/product`, `docs/architecture`, `docs/engineering`, `docs/planning`, `docs/operations`, `reports`) và áp bộ tài liệu mới từ `_newdocs` + `scripts/validate-docs.mjs`. |
| T02 | DONE | `a70e710` | Cấu hình npm workspaces (`packages/*`, `apps/*`), build `@governance/core` ra `dist/` kèm `.d.ts` (ADR-26), thêm `PRAGMA user_version = 1` vào `storage.ts`, cập nhật `verify-prod-artifacts.mjs`; mọi lệnh chuẩn và `36/36` test đạt. |
| T10 | DONE | `29701b2` | Tạo `packages/owner-cli` (`@governance/owner-cli`): yêu cầu TTY, ký bản phê duyệt workspace/manifest bằng HMAC-SHA256 (khoá DPAPI CurrentUser), loader chỉ đọc không có API tạo phê duyệt; giữ nguyên kênh fail-closed của Phase 0. |
| T11 | DONE | `80b27df` | Tạo `packages/mcp-server` (`@governance/mcp-server`) dùng `@modelcontextprotocol/sdk` (stdio): 6 tool đọc (`list_workspaces`, `list_project_docs`, `read_project_file`, `search_project_docs`, `inspect_git_state`, `get_evidence`), giới hạn 128 KB, chặn traversal/junction/`.env`, che secret. |
| T12 | DONE | `48e77f4` | Thêm HTTP loopback (`127.0.0.1`), `Host`/`Origin` guard, OAuth 2.1 + PKCE (`S256`, discovery, DCR, refresh rotation, aud/scope/exp/replay checks) và Streamable HTTP `/mcp`. |
| T13 | DONE | `f1175ee` | Thêm 3 tool sửa tài liệu (`create_doc_file`, `update_doc_file`, `patch_doc_file`) giới hạn trong `allowedDocRoots`, hỗ trợ `dryRun`, backup, hash trước/sau, diff, audit/evidence, và `idempotencyKey`. |
| T14 | DONE | `911ef2d` | Thêm `runVerifiedDiskValidationProfile` (DPAPI+HMAC + `manifestHash` + Job Object) và MCP tool `run_validation_profile` (chỉ nhận `profileId`, gắn `commitSha` + `evidenceId`, giết cả cây tiến trình khi timeout). |
| T15 | DONE | `b3c8c73` | Thêm `ModeABroker` SQLite WAL (`mcp-broker.db`) và 3 MCP tool (`submit_work_request`, `apply_app_code_change`, `get_execution_status`): fail-closed `APP_OFFLINE` khi không có App, `idempotencyKey`, `ttlMs`, stage timestamps, và test vòng tròn với App giả lập. |
| T15R | DONE | `6087144` | Khắc phục 6 điểm review Phase 1 (OAuth pairing code + consent + allowlist + client limit, per-request `McpServer`, `publicBaseUrl` + HTTP CLI, idempotency conflict hash, Owner CLI re-type confirm, non-blocking validation) và viết `reports/PHASE-1.md`. |
| T15S | DONE | `062d811` / `e26637e` | Cho phép Origin của `publicBaseUrl`/`bindUrl`, hỗ trợ RFC 9207 (`iss` + metadata), loại client cũ chưa phê duyệt khi đầy giới hạn, viết `docs/RUNBOOK-T16.md` + link trong `README.md`, và thêm `ToolAnnotations` cho cả 13 tool + test `tools/list` (`e26637e`). |
| T16 | DONE | `cc859e8` | Xác minh raw MCP trước sửa (lỗi `{}` phía client, nguyên nhân CHƯA XÁC MINH), đổi `content` → `fileText`, retest live trên ChatGPT Web qua Cloudflare Tunnel đạt toàn bộ (OAuth PKCE, `list_workspaces`, `create_doc_file`, `patch_doc_file`, `read_project_file`, `list_project_docs`, `search_project_docs`, `inspect_git_state`, `get_evidence`, chặn `package.json` ngoài read-roots), xoá `docs/_t16_smoke.md`, ghi `reports/T16.md`, bổ sung yêu cầu thư mục tổng vào `PRODUCT.md` và `TASKS.md` (T30–T32). |
| T20 | DONE | `f8951cb` | Tạo `packages/providers` (`@governance/providers`): `IProviderAdapter`, capability manifest bất biến (`Object.freeze`), `ProviderRegistry` (đăng ký động không sửa `@governance/core` theo NFR-005), kiểm tra đầu ra không tin cậy (`validateProviderEvent` + `validatedEventStream`), huỷ giữa dòng (`AbortSignal`), và `FakeProviderAdapter`; `59/59` test và toàn bộ bộ lệnh chuẩn đạt. |
| T21 | DONE | `3395ff4` | Thêm `parseSseStream`, `OpenAiCompatibleAdapter` và `AnthropicApiAdapter` trong `packages/providers` (nạp key từ DPAPI, streaming SSE, che secret khỏi log/event, fail-closed khi thiếu DPAPI secret, huỷ qua `AbortController`); test qua server giả lập loopback, `64/64` test và toàn bộ bộ lệnh chuẩn đạt. |
| T22 | DONE | `pending` | Cập nhật `ADR-28` (`docs/DECISIONS.md`) và `TASKS.md` sang Antigravity CLI (`agy`) miễn phí theo tài liệu chính thức; thêm `SupervisedCliAdapter` và `createAntigravityCliAdapter` (env sạch, che secret stderr, diệt cây tiến trình không để lại tiến trình mồ côi khi cancel); test bằng CLI giả lập đạt `69/69`. Phần chạy thật với `agy` CLI cần Owner đăng nhập: `WAITING_OWNER`. |
