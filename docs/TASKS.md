# Governance — Tasks

Làm đúng thứ tự, một task một lần. `PRD-x`/`NFR-x` là mã `REQ-*` trong PRODUCT.md; hợp đồng chi tiết ở ARCHITECTURE.md. Cuối mỗi phase áp dụng cổng phase trong ENGINEERING.md.

## Phase 0 — Chốt nền móng (code đã có)

### T00 · Xác minh baseline
- **Người làm:** Agent · **Yêu cầu:** —
- **Việc:** Xác nhận HEAD là `a567ed3` trên `main` (khác thì ghi lại và xem diff), `npm ci`, chạy bộ lệnh chuẩn trên Windows, Node >= 24. Không sửa code.
- **Đầu ra:** Kết quả trong PROGRESS.md
- **Đạt khi:** Mọi lệnh exit 0; nếu không thì DỪNG và báo nguyên văn lỗi

### T01 · Áp bộ tài liệu mới
- **Người làm:** Agent · **Yêu cầu:** —
- **Việc:** Chép `README.md`, `docs/*.md`, `scripts/validate-docs.mjs` từ `_newdocs` vào repo. `git rm -r docs/README.md docs/product docs/architecture docs/engineering docs/planning docs/operations reports`. Script cũ bắt buộc có `docs/planning/phases` nên phải thay trong cùng commit.
- **Đầu ra:** Commit chỉ gồm tài liệu và script kiểm tra link
- **Đạt khi:** `doc-link-check` đạt; file được bảo vệ không đổi

### T02 · Chuẩn bị monorepo và build
- **Người làm:** Agent · **Yêu cầu:** NFR-004, NFR-006
- **Việc:** npm workspaces cho `packages/*`, `apps/*`; build core ra `dist/` kèm type (ADR-26); cập nhật `exports` và `verify-prod-artifacts`; khoá phiên bản trong lockfile. Thêm version schema (`PRAGMA user_version`) vào `storage.ts` trước khi thêm bảng mới. `verify-prod-artifacts` đang cấm `.call(`, `.apply(`, `.bind(`, `Object.getPrototypeOf(` trong `packages/core/src` và chỉ đóng gói source `.ts`: giữ luật cấm, sửa phần đóng gói theo ADR-26.
- **Đầu ra:** Build lặp lại được
- **Đạt khi:** Bộ lệnh chuẩn đạt; một script ngoài repo import được gói `.tgz`


## Phase 1 — MCP Server, Direct Runtime, Broker

### T10 · Kênh phê duyệt của Owner (CLI)
- **Người làm:** Agent · **Yêu cầu:** PRD-027, PRD-033
- **Việc:** Host, `PermissionSettingsStore` và `ValidationProfileRegistry` mỗi nơi đều gắn cứng `DisabledOwnerApprovalChannel`, registry chỉ lưu trong RAM. Giữ nguyên các kênh fail-closed đó. Làm CLI yêu cầu TTY, ghi bản phê duyệt (manifest, `allowedDocRoots`, root) xuống đĩa kèm HMAC bằng khoá bảo vệ bởi DPAPI; tiến trình MCP chỉ nạp bản ghi đã kiểm HMAC, không có API tạo phê duyệt. Ghi rõ giới hạn: tiến trình khác chạy cùng user Windows vẫn giả mạo được.
- **Đầu ra:** `packages/owner-cli`
- **Đạt khi:** Không TTY thì từ chối; bản ghi bị sửa thì không nạp; phê duyệt còn hiệu lực sau khởi động lại; test fail-closed cũ vẫn đạt

### T11 · MCP stdio + tool đọc
- **Người làm:** Agent · **Yêu cầu:** PRD-025, PRD-026, PRD-038
- **Việc:** MCP SDK chính thức; `list_workspaces`, `list_project_docs`, `read_project_file`, `search_project_docs`, `inspect_git_state`, `get_evidence`.
- **Đầu ra:** `packages/mcp-server`
- **Đạt khi:** Đọc tối đa 128 KB; traversal/junction/`.env` bị chặn; secret được che

### T12 · HTTP loopback và OAuth 2.1 + PKCE
- **Người làm:** Agent · **Yêu cầu:** PRD-027, NFR-007
- **Việc:** Streamable HTTP chỉ bind `127.0.0.1`; kiểm Origin/Host; scope, audience, hết hạn, replay.
- **Đầu ra:** HTTP transport + auth
- **Đạt khi:** Ma trận negative đạt; thiếu scope luôn DENY

### T13 · Tool sửa tài liệu
- **Người làm:** Agent · **Yêu cầu:** PRD-036, PRD-032
- **Việc:** `create_doc_file`, `update_doc_file`, `patch_doc_file`, có `dryRun`, backup, hash trước/sau, diff, `idempotencyKey`.
- **Đầu ra:** 3 tool + evidence
- **Đạt khi:** Ngoài `allowedDocRoots` bị chặn; retry không ghi hai lần

### T14 · Validation profile
- **Người làm:** Agent · **Yêu cầu:** PRD-037, PRD-021
- **Việc:** `run_validation_profile` chỉ nhận `profileId`; dùng runner Job Object sẵn có; server tự kiểm `manifestHash`.
- **Đầu ra:** Tool + evidence gắn commit SHA
- **Đạt khi:** Profile bị sửa bị từ chối; timeout/cancel giết cả cây tiến trình

### T15 · Mode A broker
- **Người làm:** Agent · **Yêu cầu:** PRD-028, PRD-029
- **Việc:** `submit_work_request`, `apply_app_code_change`, `get_execution_status`; hàng đợi SQLite, TTL, mốc thời gian.
- **Đầu ra:** Broker
- **Đạt khi:** Không có App thì trả `APP_OFFLINE`; App giả lập chạy được trọn vòng

### T15R · Khắc phục review Phase 1
- **Người làm:** Agent · **Yêu cầu:** PRD-027, PRD-030, PRD-032, PRD-036, PRD-037, NFR-007
- **Việc:**
  1. `/oauth/authorize` không tự cấp code: render trang consent (hiển thị client, `redirect_uri`, `scope`), yêu cầu mã ghép nối từ Owner CLI (TTY, ngẫu nhiên đủ mạnh, 1 lần, TTL 5 phút, giới hạn số lần thử); `redirect_uri` theo allowlist cấu hình; giới hạn số client đăng ký.
  2. Mỗi request `/mcp` dùng một `McpServer` riêng (dùng chung `host` và `broker`), hỗ trợ request đồng thời.
  3. Cấu hình `publicBaseUrl` cho issuer/resource/metadata và `Host` allowlist (vẫn chỉ bind `127.0.0.1`); thêm lệnh khởi chạy HTTP server.
  4. Idempotency (doc tools và broker) gắn hash toàn bộ nội dung yêu cầu; cùng key khác nội dung trả `IDEMPOTENCY_CONFLICT`.
  5. Owner CLI in tóm tắt và bắt gõ lại `workspaceId`/`profileId` trước khi ghi.
  6. `run_validation_profile` không chặn event loop; test gọi tool đọc song song khi validation đang chạy.
- **Đầu ra:** Sửa `packages/owner-cli`, `packages/mcp-server`, `packages/core`, `reports/PHASE-1.md`
- **Đạt khi:** Từng mục có test TDD đỏ trước khi sửa; sửa test T12; toàn bộ bộ lệnh chuẩn đạt; dừng trước T16 chờ review lại

### T15S · Hoàn thiện sau review T15R & Runbook T16
- **Người làm:** Agent · **Yêu cầu:** PRD-024, PRD-027, PRD-030
- **Việc:**
  1. Luôn cho phép `Origin` của `publicBaseUrl` và `bindUrl` trên HTTP server; từ chối `Origin` lạ (`403`).
  2. Hỗ trợ RFC 9207 (`authorization_response_iss_parameter_supported: true` và `iss` trong redirect `/oauth/authorize`); giữ `--allowed-redirect-uris`.
  3. Khi đầy giới hạn client, loại client cũ nhất chưa từng được Owner phê duyệt thay vì trả `429` mãi.
  4. Viết `docs/RUNBOOK-T16.md` và gắn link vào `README.md`.
- **Đầu ra:** Sửa `packages/mcp-server`, `docs/RUNBOOK-T16.md`, `README.md`
- **Đạt khi:** Test TDD đỏ → xanh cho mục 1–3; toàn bộ bộ lệnh chuẩn đạt; dừng trước T16

### T16 · Tunnel và thử với ChatGPT Web
- **Người làm:** Owner + Agent · **Yêu cầu:** PRD-024, PRD-030
- **Việc:** Agent viết runbook. Owner tạo tài khoản/tunnel và kết nối connector.
- **Đầu ra:** Runbook + báo cáo tương thích
- **Đạt khi:** ChatGPT đọc và sửa được một tài liệu thử; hoặc ghi rõ lý do không tương thích


## Phase 2 — Provider adapter

### T20 · Contract và registry
- **Người làm:** Agent · **Yêu cầu:** PRD-009, PRD-011, PRD-013
- **Việc:** `IProviderAdapter`, capability manifest, stream event, cancel, validate output.
- **Đầu ra:** `packages/providers` + adapter giả
- **Đạt khi:** Thêm adapter không sửa core (NFR-005)

### T21 · Adapter API
- **Người làm:** Agent · **Yêu cầu:** PRD-010
- **Việc:** OpenAI-compatible và Anthropic, SSE; key lấy từ DPAPI.
- **Đầu ra:** 2 adapter
- **Đạt khi:** Test bằng server giả loopback; key không lọt log

### T22 · Adapter CLI
- **Người làm:** Agent · **Yêu cầu:** PRD-010, PRD-013
- **Việc:** Antigravity CLI (`agy 1.5.25`, ADR-28, ADR-29), V1 chỉ lập kế hoạch/tư vấn (`toolCalling`/`fileEdit`/`shellExec` = `false`, không làm Executor); chạy có giám sát, env sạch; mọi event từ CLI phải qua redaction; luôn truyền `--mode plan --sandbox`, cấm `--dangerously-skip-permissions`; parse đúng `stream-json` (`init`, `step_update`, `result`, `denied_actions`); phát hiện sau và huỷ tiến trình nếu có tool step ghi ngoài brain/chạy lệnh/MCP/trình duyệt không `ERROR`; test bằng fixture `agy 1.5.25` giả lập.
- **Đầu ra:** CLI adapter
- **Đạt khi:** Cancel không để lại tiến trình mồ côi

### T23 · Adapter MCP client
- **Người làm:** Agent · **Yêu cầu:** PRD-010
- **Việc:** Kết nối MCP server bên ngoài; kết quả là dữ liệu không tin cậy.
- **Đầu ra:** MCP adapter
- **Đạt khi:** Payload lỗi/injection không kích hoạt tool


## Phase 3 — Desktop app (Electron + React)

### T30 · Khung app
- **Người làm:** Agent · **Yêu cầu:** PRD-001, PRD-003, NFR-001, NFR-009
- **Việc:** Electron 45.x; core trong `utilityProcess`; `contextIsolation`, `sandbox`, không `nodeIntegration`; IPC có schema; khoá và dữ liệu app (`dataDir`, SQLite, audit, evidence) đặt **ngoài thư mục tổng**.
- **Đầu ra:** `apps/desktop`
- **Đạt khi:** Mở thẳng workspace, không login; test Playwright đạt; `node:sqlite` chạy trong app; dữ liệu/khoá tách khỏi thư mục tổng

### T31 · Workspace và session tree
- **Người làm:** Agent · **Yêu cầu:** PRD-003, PRD-004, PRD-034, NFR-011
- **Việc:** Migration SQLite; chọn một **thư mục tổng** (không phải workspace); project tạo mới hoặc bỏ vào thư mục tổng tự hiện thành các nhánh riêng; project mới mặc định chưa được MCP truy cập khi Owner chưa duyệt; root/nested/fork/archive.
- **Đầu ra:** Session engine + UI
- **Đạt khi:** Khởi động lại không mất dữ liệu; thư mục tổng không lộ thành workspace MCP

### T32 · Settings
- **Người làm:** Agent · **Yêu cầu:** PRD-002, PRD-003, PRD-031, PRD-033
- **Việc:** Provider, model, role, permission; Global Default `Auto`; override theo chat; **mỗi project có chính sách quyền riêng độc lập** (không kế thừa từ thư mục tổng).
- **Đầu ra:** Màn Settings
- **Đạt khi:** Đổi default không đổi chat cũ; đổi quyền project A không ảnh hưởng project B; secret bị che, renderer không đọc được

### T33 · Chat với provider
- **Người làm:** Agent · **Yêu cầu:** PRD-002, NFR-002
- **Việc:** Composer, streaming, stop; không có card chọn model ở màn chính.
- **Đầu ra:** Màn chat
- **Đạt khi:** Chat được qua adapter giả và một provider thật

### T34 · File và diff
- **Người làm:** Agent · **Yêu cầu:** PRD-007
- **Việc:** Duyệt file trong root, xem diff.
- **Đầu ra:** Inspector
- **Đạt khi:** Không mở được file ngoài root


## Phase 4 — Thực thi và điều phối

### T40 · Execution Gateway
- **Người làm:** Agent · **Yêu cầu:** PRD-016, PRD-022, PRD-033, PRD-035
- **Việc:** Mọi ghi file/lệnh đi qua Gateway + Permission Engine; thẻ phê duyệt trong UI; Kill Switch.
- **Đầu ra:** Gateway
- **Đạt khi:** `Turbo` không vượt được `Deny`; lệnh lạ cần duyệt

### T40R · Khắc phục review T40 (Execution Gateway)
- **Người làm:** Agent · **Yêu cầu:** PRD-016, PRD-022, PRD-033, PRD-035
- **Việc:**
  1. Bỏ so chuỗi con cho `allowRules`; khớp theo executable (đường dẫn tuyệt đối đã resolve) và từng token `args`; shell, trình thông dịch chạy mã (`cmd`, `powershell`, `pwsh`, `sh`, `bash`, `node`, `python`...) và `.bat`/`.cmd` luôn `ASK`; không tìm executable trong `cwd`/thư mục project.
  2. `sessionId` phải tồn tại và thuộc đúng `projectId`, sai thì `DENY`.
  3. Luật đường dẫn so trên đường dẫn đã chuẩn hoá (sau `resolveConfinedPath`, dùng `/`, không phân biệt hoa thường); lỗi confinement trả `DENY`, không ném exception.
  4. Duyệt hành động, nới policy hoặc permission mode, và reset Kill Switch phải xác nhận bằng hộp thoại native do main process mở; hiển thị đủ lệnh hoặc diff nội dung sẽ ghi; `actor` do main/core gán, không nhận từ renderer.
  5. Kill Switch huỷ mọi phê duyệt đang chờ và dừng cả chat turn đang chạy.
  6. Mọi lệnh git trên project (`diff`, `status`; cả MCP) tắt external diff, textconv, fsmonitor, hooks và filter.
- **Đầu ra:** Sửa `apps/desktop`, `packages/mcp-server`, `reports/T40.md`
- **Đạt khi:** Từng mục có test TDD đỏ → xanh; bộ lệnh chuẩn đạt; dừng chờ review lại trước T41

### T40S · Hoàn thiện review T40R (Execution Gateway & safe-git)
- **Người làm:** Agent · **Yêu cầu:** PRD-016, PRD-022, PRD-033, PRD-035
- **Việc:**
  1. Áp `askRules` cho `RUN_COMMAND`, thứ tự ưu tiên tuyệt đối: `deny > ask > allow`.
  2. Luật `denyRules` và `askRules` lệnh: so tên không kể đuôi `.exe`/`.cmd`/`.bat`/`.com`, không phân biệt hoa thường; `args` của luật khớp theo tiền tố/chuỗi con token có thứ tự và không né được bằng cách chèn cờ phía trước.
  3. `safe-git`: đọc config với `--includes`, chấp nhận mọi tên subsection (có dấu cách, `/`), test trên Windows cho filter tên có dấu cách và filter khai qua `include`.
- **Đầu ra:** Sửa `apps/desktop`, `packages/mcp-server`, commit riêng trước T41
- **Đạt khi:** Từng mục có test TDD đỏ → xanh; bộ lệnh chuẩn đạt

> **ĐIỂM REVIEW BẮT BUỘC:** Dừng sau T40 (Execution Gateway), trước T41 để Tech Lead review.

### T41 · Terminal và giám sát tiến trình
- **Người làm:** Agent · **Yêu cầu:** PRD-006, PRD-019, PRD-020, PRD-021, PRD-023, NFR-003, NFR-008
- **Việc:** Lệnh không tương tác dùng runner sẵn có; terminal tương tác dùng ConPTY (đánh giá `node-pty`, chứng minh tiến trình vào Job Object không bị race).
- **Đầu ra:** Terminal + UI
- **Đạt khi:** Thấy stdout/stderr/exit code; đóng app không còn tiến trình con

### T41R · Khắc phục review T41
- **Người làm:** Agent · **Yêu cầu:** PRD-006, PRD-019, PRD-020, PRD-021, PRD-023, NFR-003, NFR-008
- **Việc:**
  1. Mọi lời gọi `powershell.exe`, `cmd.exe`, `git`, `taskkill.exe` và chương trình khác (`desktop`, `mcp-server`, `core`, `providers`) dùng đường dẫn tuyệt đối đã resolve (công cụ hệ thống từ `%SystemRoot%\System32`, `git` tìm trong `PATH` loại `cwd` và mọi thư mục project; `CreateProcessW` trong ConPTY truyền `lpApplicationName` tuyệt đối; đặt `NoDefaultCurrentDirectoryInExePath=1` cho tiến trình con).
  2. Test đặt `powershell.exe`, `cmd.exe`, `git.exe` giả ở gốc project: mở terminal, xem diff, `inspect_git_state` không được chạy chúng.
  3. Kill Switch đang bật thì `terminal-create` và `terminal-write` bị từ chối.
  4. Ghi audit khi mở, đóng terminal và khi bị từ chối.
  5. Ghi vào `T42`: model/executor không được gọi `terminal-create` hay `terminal-write`; có test.
- **Đầu ra:** Sửa `packages/core`, `packages/providers`, `packages/mcp-server`, `apps/desktop`, `reports/T41R.md`
- **Đạt khi:** Từng mục có test TDD đỏ → xanh trên Windows; bộ lệnh chuẩn đạt; làm tiếp `T41B` rồi dừng trước `T42`

### T41B · Chính sách thực thi CLI agent (bắt buộc trước T42)
- **Người làm:** Agent · **Yêu cầu:** PRD-010, PRD-012, PRD-016, PRD-033
- **Việc:** CLI agent không được sửa file hay chạy lệnh ngoài Execution Gateway (ADR-29: V1 chỉ dùng `agy` để lập kế hoạch/tư vấn, không làm Executor). Tra tài liệu chính thức của `agy` về chế độ chỉ đọc, sandbox, cấm tự phê duyệt. Nếu không ép được bằng cơ chế kiểm chứng được thì chỉ cho chạy trong worktree tách riêng, hiện cảnh báo, cần Owner duyệt từng lần, và ghi rõ **worktree không phải sandbox**. Ghi quyết định vào `docs/DECISIONS.md`.
- **Đầu ra:** Cập nhật `docs/DECISIONS.md` + cấu hình/ràng buộc CLI adapter
- **Đạt khi:** Có bằng chứng tài liệu chính thức hoặc cơ chế chặn/worktree + cảnh báo + duyệt từng lần trước khi vào T42

### T42 · Executor loop
- **Người làm:** Agent · **Yêu cầu:** PRD-015, PRD-018
- **Việc:** Nhận `TaskAssignment`, dùng tool qua Gateway, trả `ExecutionReport`; lỗi 2 lần thì `BLOCKED`. Model/executor không được gọi `terminal-create` hay `terminal-write`; có test.
- **Đầu ra:** Executor
- **Đạt khi:** Một task sửa code mẫu chạy trọn, có evidence; có test chứng minh model/executor không thể gọi `terminal-create` hay `terminal-write`

### T43 · Worktree và khoá file
- **Người làm:** Agent · **Yêu cầu:** PRD-012
- **Việc:** Worktree riêng cho Executor song song; lock manager sẵn có; cổng review trước khi merge.
- **Đầu ra:** Isolation
- **Đạt khi:** Hai Executor không ghi đè nhau; crash không mất thay đổi

### T44 · Orchestrator
- **Người làm:** Agent · **Yêu cầu:** PRD-014, PRD-016
- **Việc:** Lập kế hoạch, giao việc, đánh giá report; không tự phê duyệt thay Owner.
- **Đầu ra:** Orchestrator
- **Đạt khi:** Giao 2 task song song bằng 2 adapter giả đạt

### T45 · Nối App với broker
- **Người làm:** Agent · **Yêu cầu:** PRD-024, PRD-029, NFR-010
- **Việc:** Kênh cục bộ có xác thực giữa App và broker.
- **Đầu ra:** Mode A thật
- **Đạt khi:** Yêu cầu từ MCP client trả về evidence; tắt App trả `APP_OFFLINE`

### T45W · Nối dây thật Phase 4 vào App và MCP server
- **Người làm:** Agent · **Yêu cầu:** PRD-014, PRD-015, PRD-016, PRD-024, PRD-029
- **Việc:**
  1. Áp dụng quy tắc `ENGINEERING.md`: chỉ `DONE` khi có E2E đi qua tiến trình thật.
  2. Nối `ExecutorLoop`, `Orchestrator`, `WorktreeIsolationManager` vào `core-worker`, IPC và giao diện (giao việc, xem tiến trình, xem diff, duyệt merge, dừng).
  3. App khởi động/tắt `DesktopBrokerBridge`; MCP server gọi `enableAuthenticatedLocalBridge`; hai bên dùng chung thư mục bridge dưới `%LOCALAPPDATA%\Governance\bridge` (test dùng biến môi trường tạm).
  4. Ánh xạ `workspaceId` với `projectId` theo đường dẫn chuẩn đã được Owner duyệt; không khớp thì từ chối.
  5. Yêu cầu từ ngoài trả `requestId` ngay (`QUEUED`), không giữ kết nối chờ Owner; theo dõi bằng `get_execution_status`; hộp thoại native hiện đủ diff trước khi duyệt.
  6. `WORK_REQUEST` được duyệt phải tạo task thật trong app; không ghi `VERIFIED` khi chưa làm gì.
- **Đầu ra:** `apps/desktop`, `packages/mcp-server`, `apps/desktop/test/t45w-e2e-wiring.test.ts`, `reports/T45W.md`
- **Đạt khi:** E2E thật qua Electron App + MCP server đạt (duyệt, từ chối, `WORK_REQUEST`, lệch đường dẫn, App tắt); bộ lệnh chuẩn đạt; dừng trước T50

### T45X · Đăng ký adapter thật và bỏ fallback fake
- **Người làm:** Agent · **Yêu cầu:** PRD-002, PRD-014, PRD-015, NFR-005
- **Việc:**
  1. Đăng ký adapter OpenAI-compatible (gồm Ollama loopback) và Anthropic vào app; Settings chỉnh được `baseUrl`, `model`, `key`.
  2. Model giả (`fake`) chỉ đăng ký khi chạy test (`GOVERNANCE_ENABLE_FAKE_ADAPTER=1`); bỏ mọi fallback về `fake`.
  3. Không có model Executor dùng được thì `submit_work_request` và `Delegate Task` trả `NO_EXECUTOR_ADAPTER`, không báo `COMPLETED`, không tạo evidence.
  4. E2E qua app thật với server model giả lập loopback đi qua adapter OpenAI-compatible; thêm trường hợp chưa cấu hình model.
- **Đầu ra:** `apps/desktop`, `apps/desktop/test/t45x-real-adapters-e2e.test.ts`
- **Đạt khi:** Bộ lệnh chuẩn và E2E `T45X` đạt; commit, push rồi làm tiếp `T50`, `T51`, `T60` (dừng trước `T61`).


## Phase 5 — Split View

### T50 · Event bus
- **Người làm:** Agent · **Yêu cầu:** PRD-008, PRD-017, PRD-023
- **Việc:** Envelope có `seq`, lưu bền, gộp chunk 30–60 Hz; log tìm kiếm được.
- **Đầu ra:** Router + log view
- **Đạt khi:** Đúng thứ tự; stream lớn không đơ UI

### T51 · Split View
- **Người làm:** Agent · **Yêu cầu:** PRD-005, PRD-017
- **Việc:** Hai session cạnh nhau, thẻ delegation liên kết tới pane con.
- **Đầu ra:** UI
- **Đạt khi:** E2E: Orchestrator giao, Executor chạy, report quay về, dữ liệu thật

### T52 · UI hoàn chỉnh
- **Người làm:** Agent · **Yêu cầu:** PRD-001..008, PRD-024..033, NFR-001..012
- **Mục tiêu:** Owner dùng app hằng ngày không cần mở PowerShell.
- **Việc:**
  1. Mở app bằng một lần bấm (shortcut ngoài Desktop / Start Menu), chưa cần installer.
  2. Projects: chọn thư mục tổng, xem project, duyệt/thu hồi quyền MCP cho từng project (thay lệnh `approve-workspace`).
  3. Kết nối: bật/tắt MCP server và Cloudflare Tunnel, hiện URL để copy, tạo mã ghép nối, thấy trạng thái và client đang kết nối, thu hồi client.
  4. Model: thêm/sửa provider, key, base URL, nút kiểm tra kết nối.
  5. Công việc: yêu cầu đang chờ duyệt, diff, merge, lịch sử và evidence, Kill Switch luôn thấy.
  6. Bố cục gọn theo `USER-EXPERIENCE` trong `PRODUCT.md`; trạng thái trống và lỗi có hướng dẫn bằng tiếng Việt.
  7. Phê duyệt Owner vẫn qua hộp thoại native của main process; renderer không tự duyệt được. CLI giữ lại làm phương án dự phòng.
- **Đầu ra:** `apps/desktop`, `scripts/create-desktop-shortcut.ps1`, `apps/desktop/test/t52-full-ui-e2e.test.ts`, `reports/T52.md` (kèm ảnh chụp mọi màn hình)
- **Đạt khi:** E2E qua app thật cho từng luồng đạt; bộ lệnh chuẩn đạt; DỪNG để Owner thử tay.


## Phase 6 — Hardening và phát hành

### T60 · Kiểm thử bảo mật
- **Người làm:** Agent · **Yêu cầu:** NFR-007, NFR-012
- **Việc:** Chạy lại toàn bộ ma trận negative trên app đóng gói.
- **Đầu ra:** `reports/PHASE-6.md`
- **Đạt khi:** Không còn lỗi Critical/High

### T61 · Installer và auto-update
- **Người làm:** Owner + Agent · **Yêu cầu:** PRD-030
- **Việc:** electron-builder (NSIS, per-user) và cơ chế update kiểm chữ ký Ed25519 ghim sẵn (tự viết bước kiểm), staging, rollback (ADR-28). Không mua chứng chỉ.
- **Đầu ra:** `Governance-Setup.exe`
- **Đạt khi:** Cài, nâng cấp, gói sai chữ ký bị từ chối, rollback trên Windows 11

### T62 · Nghiệm thu
- **Người làm:** Owner + Agent · **Yêu cầu:** PRD-001..038, NFR-001..012
- **Việc:** Lập bảng yêu cầu → test → kết quả.
- **Đầu ra:** Bảng truy vết
- **Đạt khi:** Yêu cầu nào không có bằng chứng thì ghi CHƯA ĐẠT


## V1.2 — Gemini, Theo dõi trạng thái, Dọn trải nghiệm & Thiết kế Mở rộng

### T76 · Gemini
- **Người làm:** Agent + Owner (`WAITING_OWNER` cho chạy thật với API key)
- **Việc:**
  1. Preset **Google Gemini** dùng endpoint OpenAI-compatible chính thức (`https://generativelanguage.googleapis.com/v1beta/openai/`), đường dẫn `models` và `chat/completions` suy theo `baseUrl` của provider, **không nối cứng `/v1`**.
  2. Gọi endpoint danh sách model (`GET .../models`) để hiển thị danh sách model cho phép chọn trong Cài đặt.
  3. Chuẩn hoá thông báo lỗi HTTP `401`, `403`, `429` và hết hạn mức sang tiếng Việt dễ hiểu (che secret); với `429`, thử lại có giãn cách (tôn trọng `Retry-After` có giới hạn trần) và giới hạn số lần thử.
  4. Dùng được cho cả **Chat** và **Executor**, giữ nguyên toàn bộ rào chắn bảo mật T75 (hộp thoại native khi đổi host, chỉ HTTPS hoặc HTTP loopback, chặn redirect sang host khác, gắn API key theo host).
- **Đạt khi:** Test adapter + E2E qua Electron App với server loopback giả lập đạt; phần chạy thật với API key của Owner ghi `WAITING_OWNER`.

### T77 · Theo dõi trạng thái
- **Người làm:** Agent
- **Việc:**
  1. Thanh trạng thái gọn ngay dưới ô nhập chat: provider/model đang dùng, context đã dùng / giới hạn, token lượt này.
  2. Màn **Sử dụng**: thống kê token theo phiên chat, theo ngày, theo provider, tổng lượt gọi và số lỗi.
  3. Số ước lượng **phải ghi rõ `(ước lượng)`**; model không rõ giới hạn context thì **không bịa**, hiển thị `"chưa rõ giới hạn"`.
  4. Khi gần đầy context thì hiện cảnh báo và cho phép **Tóm tắt lịch sử** hoặc **Cắt bớt lịch sử cũ** (không xoá audit/evidence).
- **Đạt khi:** E2E qua Electron App kiểm tra đủ thanh trạng thái, màn Sử dụng, nhãn ước lượng/không rõ giới hạn, và tóm tắt/cắt lịch sử đạt.

### T78 · Dọn trải nghiệm
- **Người làm:** Agent
- **Việc:**
  1. Lịch sử công việc (`WorkScreen`) ghi rõ **việc gì, file nào** từ payload bằng chứng.
  2. Diff dài: xem đầy đủ trong app, hộp thoại native tóm tắt kèm danh sách file; nút duyệt luôn nhìn thấy.
  3. Tự rà các luồng chính, sửa lỗi nhỏ, liệt kê đầy đủ trong `reports/V1.2.md`.
- **Đạt khi:** Test đơn vị + E2E kiểm tra lịch sử chi tiết, diff dài và hộp thoại native đạt.

### T79 · Mở rộng (CHỈ THIẾT KẾ, chưa code)
- **Người làm:** Agent (thiết kế) · Tech Lead (review)
- **Việc:**
  1. Viết `docs/DESIGN-EXTENSIONS.md` cho: thêm MCP server (`stdio` / `HTTP`), skill (`SKILL.md`), và plugin (gói gồm MCP server + skill), cài từ thư mục cục bộ hoặc Git.
  2. Nguyên tắc bắt buộc: xem trước và xác nhận native khi cài; mỗi tool mặc định **"Hỏi"** (`ASK`); tiến trình ngoài không nhận secret; script trong skill không tự chạy; nêu rõ **MCP `stdio` không bị sandbox**.
  3. Ghi cấu hình máy Owner và đề xuất model Ollama vào `docs/HARDWARE-AND-LOCAL-MODELS.md` (không cài gì).
- **Đạt khi:** `docs/DESIGN-EXTENSIONS.md`, `reports/V1.2.md`, `doc-link-check` đạt và **DỪNG** chờ Tech Lead review thiết kế T79.


## V1.3 — Sửa lịch sử ExecutorLoop & Triển khai Mở rộng (Skill cục bộ + MCP HTTP/stdio)

### T80 · Sửa lịch sử `ExecutorLoop` & cập nhật `DESIGN-EXTENSIONS`
- **Người làm:** Agent
- **Việc:**
  1. Viết test thất bại trước trong `executor-loop.test.ts` với server giả chỉ trả `tool_calls` không có text qua nhiều lượt.
  2. Sửa `ExecutorLoop`: luôn lưu mục tiêu ban đầu, mọi lệnh gọi tool và kết quả tool vào `history`, kể cả khi model không trả text.
  3. Cập nhật `docs/DESIGN-EXTENSIONS.md` theo review Tech Lead (MCP `stdio` chạy cùng user có thể giải mã DPAPI; tool ngoài luôn `"Hỏi"` ở cả `AUTO` và `TURBO`; quyền gắn hash định nghĩa tool; lệnh `stdio` dùng đường dẫn tuyệt đối không tải `"latest"` lúc chạy).
- **Đạt khi:** Test `T80-1` đỏ → xanh; commit riêng.

### T81 · Skill từ thư mục cục bộ & nền tảng màn Mở rộng
- **Người làm:** Agent
- **Việc:**
  1. Nâng schema SQLite lên `DESKTOP_SCHEMA_VERSION = 7` (`installed_skills`, `external_mcp_servers`, `external_mcp_tool_approvals`).
  2. Chọn thư mục cục bộ chứa `SKILL.md` → xem trước (cảnh báo nếu có `scripts/`) → xác nhận native (`Từ chối` mặc định) → cài vào `dataDir` → bật/tắt/xoá; không bao giờ tự chạy script.
  3. Thêm màn **Mở rộng** (`ExtensionsScreen`) vào sidebar và `Ctrl+K`.
- **Đạt khi:** Test đơn vị + E2E Skill cục bộ (script không tự chạy) đạt.

### T82 · MCP Server ngoài (`HTTP` rồi `stdio`)
- **Người làm:** Agent
- **Việc:**
  1. Hỗ trợ thêm MCP server `HTTP` (HTTPS / loopback HTTP) và `stdio` (đường dẫn tuyệt đối, cấm `npx`/`uvx`/`@latest`, env tối giản không secret, cảnh báo DPAPI & không sandbox trong hộp thoại native, Kill Switch diệt tiến trình `stdio`).
  2. Tải danh sách tool (mô tả qua `SecretRedactor`, đánh dấu không tin cậy), gắn hash SHA-256 định nghĩa tool (`name`, `description`, `inputSchema`).
  3. Tool ngoài luôn `"Hỏi"` ở mọi chế độ (`REVIEW`/`AUTO`/`TURBO`), chỉ nới từng tool theo từng project qua hộp thoại native; đổi định nghĩa tool tự quay về `"Hỏi"`. Plugin từ Git để sau.
- **Đạt khi:** E2E thật cho cả `HTTP` và `stdio` đạt, viết `reports/V1.3.md`, commit, push, DỪNG.


## V2 — Giao diện làm việc thống nhất, Thao tác đầy đủ & Dùng được Mở rộng từ đầu tới cuối

### T83 · Khung UI mới
- **Người làm:** Agent · **Tham khảo:** `.agents/skills/frontend-design/SKILL.md`
- **Việc:**
  1. Thanh bên: `Chat mới`, `Tìm`, chat nhóm theo project, menu `⋯` (đổi tên, ghim, lưu trữ, xoá có xác nhận native — xoá chat chỉ xoá hội thoại, giữ nguyên audit/evidence). Đáy chỉ giữ `Chờ duyệt` và `Cài đặt`. Thu gọn được.
  2. Gom `Dự án`, `Kết nối`, `Model`, `Mở rộng`, `Sử dụng`, `Lịch sử công việc` vào `Cài đặt`, có nhóm rõ ràng và ô tìm.
  3. Màn chat: thanh trên tối giản (tên chat, trạng thái kết nối, mở panel, Dừng khẩn cấp). Ô nhập có nút `+`, chế độ quyền, chọn model, vòng context. Panel phải mặc định đóng.
  4. Chụp `01-chat.png`, `02-sidebar-menu.png`, `03-settings.png` vào `C:\PROJECT\ui-review\` rồi **DỪNG** chờ duyệt.
- **Đạt khi:** E2E `t83-v2-ui-shell.test.ts` đạt; 3 ảnh chụp rõ nét ở `1280x800`; dừng chờ duyệt trước T84.

### T84 · Thao tác còn thiếu
- **Người làm:** Agent
- **Việc:** Bỏ project khỏi app (thu hồi MCP, KHÔNG xoá thư mục), tạo project mới trong thư mục tổng, xoá API key, đính kèm file trong project, sao chép/tạo lại câu trả lời, thông báo Windows khi có yêu cầu chờ duyệt, nhớ cửa sổ, chỉ một instance.
- **Đạt khi:** Mọi thao tác có E2E đi qua UI thật.

### T85 · Dùng được phần mở rộng
- **Người làm:** Agent
- **Việc:** Skill bật theo project được nạp vào chat và Executor; chat và Executor gọi được tool MCP ngoài qua `ExecutionGateway`, luôn `"Hỏi"` theo thiết kế; kết quả tool là dữ liệu không tin cậy.
- **Đạt khi:** E2E từ đầu tới cuối qua UI thật đạt, commit từng task, push, ghi `reports/V2.md`.
