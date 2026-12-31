# Governance — Decisions & Risks

## Governance — Architecture Decision Records

**Status Legend:**
- `OWNER DECIDED` — Binding Owner decision incorporated into the greenfield baseline.
- `ARCHITECT DELEGATED` — Binding decision delegated to the Architect and incorporated into the greenfield baseline.
- `PROPOSED` — Proposed greenfield architecture decision pending Independent Architect Review & Owner baseline acceptance.

---

| ID | Title | Status | Summary |
|---|---|---|---|
| `ADR-01` | **Modular Monolith Core + Isolated Execution/MCP Boundaries** | `PROPOSED` | Keep Components `2`–`10` and `14`–`20` in-process inside the Node.js/TypeScript Core; isolate child processes strictly for ConPTY/Job Objects, Windows native helpers, CLI agents, and local loopback MCP interfaces. |
| `ADR-02` | **Provider-Agnostic Adapter & Capability Manifest** | `PROPOSED` | Abstract CLI, API, MCP, and custom runtimes behind `IProviderAdapter` with explicit capability discovery rather than vendor lock-in. |
| `ADR-03` | **Chat-Centric UI with Settings-Only Provider/Role Config** | `PROPOSED` | Keep the primary chat screen clean; place provider, model, runtime, role, and Global Default permission configuration in Settings. |
| `ADR-04` | **Strict Orchestrator / Executor Authority Separation** | `PROPOSED` | Orchestrator plans, delegates, and reviews; Executor implements, tests, and reports; Executor never self-approves or expands scope. |
| `ADR-05` | **Persisted Session Tree & Real Split View Routing** | `PROPOSED` | Persist root, nested, and forked sessions in SQLite WAL; render actual Event Bus messages in Split View. |
| `ADR-06` | **Windows Job Objects + ConPTY for Supervised Terminals** | `PROPOSED` | Run CMD/PowerShell/CLI executions inside `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` Job Objects via scoped Windows native boundaries with bounded timeouts and cancellation. |
| `ADR-07` | **Hybrid MCP Architecture (Direct Runtime + Direct Validation + App-Backed Mode A)** | `PROPOSED` | Separate Direct read/doc-mutation (`13A`), Direct predefined validation (`13B`), and App-backed execution (`12`) on a loopback-bound local MCP server (reachable remotely via Owner-managed tunnel) sharing identical Policy (`16`) and Evidence (`17`) contracts. |
| `ADR-08` | **Fail-Closed Execution Gateway & Unified Policy Matrix** | `PROPOSED` | Route all mutations and commands through a single policy gate validating canonical paths, symlinks, command profiles, `Allow`/`Ask`/`Deny` rules, immutable `Deny` rules, and `Review`/`Auto`/`Turbo` modes. |
| `ADR-09` | **DPAPI CurrentUser + Owner-Only NTFS ACL Secret Store** | `PROPOSED` | Encrypt provider keys and OAuth tokens locally with DPAPI (via scoped Windows native helper) and deterministic log/evidence redaction. |
| `ADR-10` | **Explicit Deferral of Internal AI Assistant** | `PROPOSED` | Defer any internal AI assistant (`DEF-01`) with zero schema, startup, or runtime coupling. |
| `ADR-11` | **Git Worktree Isolation Support for Parallel Executors** | `PROPOSED` | Support isolated Git worktrees per parallel Executor group under `ODD-05` Adaptive Workspace Isolation (`ADR-21`) to prevent concurrent file-edit collisions. |
| `ADR-12` | **Zero-Cost / No Hidden Billing Default** | `PROPOSED` | Support local-first execution and on-demand Owner-managed tunnel connectivity with zero mandatory paid cloud infrastructure; verify any tunnel free-plan/account limits rather than assuming them, and require explicit Owner approval for paid services. |
| `ADR-13` | **MCP-First Implementation Ordering** | `PROPOSED` | Build MCP (`11`, `12` contract, `13A`, `13B`) in Phase 1 immediately after Phase 0 shared contracts, before Desktop App (Phase 3–4), enabling early external AI integration (`ODD-03`, `ODD-07`, `ODD-08` resolved). |
| `ADR-14` | **Bounded Direct Documentation Editing vs. General Source Implementation** | `PROPOSED` | Permit policy-auto-approved Direct MCP doc creation/update/patch (`allowedDocRoots` with atomic writes, backups, diffs, pre/post SHA-256 hashes per `ODD-08`) while confining general source implementation to Mode A / Executor (`7`/`8`/`9`). |
| `ADR-15` | **Local MCP + Owner-Managed Secure Tunnel Topology & On-Demand Lifecycle** | `OWNER DECIDED` | (`ODD-03`) Run MCP Server (`11`), Local Runtime, and Direct MCP (`13A`/`13B`) locally on loopback (`127.0.0.1`), exposed on demand via Owner-managed secure tunnel (Cloudflare Tunnel preferred) as transport-only with mandatory application-layer OAuth 2.1 + PKCE; Direct MCP has zero cloud-hosted compute, Gateway, database, queue, or persistent application state (remote access depends on Internet + tunnel transport; local-only needs no tunnel). |
| `ADR-16` | **Immutable Hash-Verified Direct Validation Profiles** | `ARCHITECT DELEGATED` | (`ODD-07`) Policy-auto-approve `run_validation_profile` (`13B`) solely for immutable, Owner-configured, versioned profiles under Windows Job Object supervision; caller supplies `profileId` only and server resolves/verifies `manifestHash` internally; reject unknown/modified/unverified profiles and prohibit same-context profile modify+execute. |
| `ADR-17` | **Policy-Auto-Approved Bounded Documentation Mutations with Pre/Post Hashes & Backups** | `ARCHITECT DELEGATED` | (`ODD-08`) Policy-auto-approve `create_doc_file`, `update_doc_file`, and `patch_doc_file` (`13A`) strictly within Owner-configured `allowedDocRoots`, enforcing canonical path checks, atomic writes, `backupRef`, diff output, `preMutationSha256`/`postMutationSha256`, and append-only audit/evidence. |
| `ADR-18` | **Desktop UI Stack: React + TypeScript (Host Container Deferred)** | `OWNER DECIDED` | (`ODD-01`) Use **React + TypeScript** for the Desktop UI (`1`); **Electron vs. Tauri** remains a separate unresolved technical selection prior to Phase 3 host integration and must not be silently chosen. |
| `ADR-19` | **Single Node.js / TypeScript Core Runtime for V1** | `OWNER DECIDED` | (`ODD-02`) Use one **Node.js / TypeScript** Core Runtime in V1 for Application Core, MCP Server, and Provider Adapters, with explicitly scoped Windows native boundaries/helpers (ConPTY, Job Objects, DPAPI, NTFS ACLs); no .NET Core runtime or .NET/Node IPC in V1 (future V2 hybrid is roadmap-only). |
| `ADR-20` | **Unified Fine-Grained Permission Model (`Review`/`Auto`/`Turbo`) & Two-Level Persistence** | `OWNER DECIDED` | (`ODD-04`) Enforce unified `Allow`/`Ask`/`Deny` rules, Owner ceiling, immutable `Deny`, independent sandbox, Owner Kill Switch, `Turbo` non-bypass invariants, and two-level persistence (Global Default `Auto` in Settings + independent Per-Chat Override per session, never a single shared mutable variable). |
| `ADR-21` | **Adaptive Workspace Isolation (B+), File Ownership Lock & Progressive Multi-Agent Foundations** | `OWNER DECIDED` | (`ODD-05`) Apply Adaptive Workspace Isolation (Single Executor shared, Read-only Subagent inherit, Write Subagent File Ownership or isolated, Parallel Executors isolated worktree, Swarm ownership + integration gate, crash preservation), File Ownership Lock, review/verify before integration, progressive roadmap Stages 1–4 (V1 foundations only, no full Swarm), and Agent Instance vs. Role Configuration isolation. |
| `ADR-22` | **Windows EXE Installer (`Governance-Setup.exe`) & User-Controlled In-App Auto Update** | `OWNER DECIDED` | (`ODD-06`) Deliver `Governance-Setup.exe` double-click installation and user-controlled in-app auto-update (superseding Portable ZIP/PowerShell and MSIX/WinGet for V1; WinGet future channel only) with staging, integrity/authenticity verification, `Restart to Update`, rollback, externalized user data, and no forced updates; concrete implementation depends on unresolved `ODD-01` `Electron vs. Tauri` selection. |

---

## Quyết định bổ sung (2026-12-28, Tech Lead quyết theo uỷ quyền của Owner)

### ADR-23 — Desktop host: Electron 45.x
Core đã là Node.js/TypeScript (ADR-19). Electron chạy thẳng core trong `utilityProcess`; Tauri sẽ cần thêm Rust và một Node sidecar. Electron 45.x đi kèm Node 24, khớp `engines >=24`. Đánh đổi: bộ cài và RAM lớn hơn. Thay thế mọi chỗ còn ghi "Electron vs. Tauri" là đang mở.

### ADR-24 — Giới hạn mô hình đe doạ trong cùng tiến trình
Mã đã chạy trong cùng tiến trình Node với Core được coi là đáng tin: nó có thể dùng thẳng `fs`/`child_process`, nên đóng băng prototype hay intrinsic không tạo ra ranh giới bảo mật. Giữ nguyên phần cứng hoá TB-01..TB-11 và test của nó, nhưng không mở thêm vòng mới loại này. Adapter/plugin không đáng tin phải chạy ở tiến trình riêng.

### ADR-25 — Vai trò
Owner: yêu cầu, phê duyệt, nghiệm thu phase. Claude: Tech Lead (kế hoạch, review bằng chứng Owner gửi). Antigravity: Executor. Thay cho phân vai ChatGPT Web trước đây.

### ADR-27 — Cổng phase tự động
Owner uỷ quyền các lựa chọn cho Tech Lead. Nghiệm thu Phase 0 khi T00 đạt; Phase 1–6 được phép làm lần lượt khi cổng phase đạt (ENGINEERING.md). Chỉ còn 2 điểm review bắt buộc: trước T16 (mở ra Internet) và trước phát hành. Thay các yêu cầu "Independent Review + Owner acceptance" ở mỗi phase.

### ADR-28 — Lựa chọn kỹ thuật còn mở
Permission ceiling mặc định `REVIEW`. Kênh Owner đóng ở T10. CLI adapter đầu tiên: **Antigravity CLI (`agy`)** — miễn phí cho tài khoản Google cá nhân theo tài liệu chính thức (`geminicli.com`, `antigravity.google`), hỗ trợ chế độ không tương tác `-p ... --output-format stream-json|json|text` và đã cài sẵn trên máy Owner. Không dùng Claude Code CLI vì Owner không có gói Claude trả phí; không dùng Codex CLI làm mặc định vì theo tài liệu chính thức OpenAI (`learn.chatgpt.com/docs/pricing`), Codex CLI đầy đủ yêu cầu gói ChatGPT trả phí (Plus/Pro/Business/Enterprise) hoặc OpenAI API key trả phí; `@google/gemini-cli` gốc đã ngừng hỗ trợ tài khoản Google cá nhân miễn phí để chuyển sang `agy`. Adapter CLI vẫn cho phép cấu hình executable/args cho các CLI khác khi cần. Owner đã kiểm chứng `agy 1.5.25` thật (`stream-json`: `init`, `step_update`, `result`, `denied_actions`); `createAntigravityCliAdapter` luôn truyền `--mode plan --sandbox` và cấm `--dangerously-skip-permissions`. Không mua chứng chỉ ký: update được ký bằng khoá Ed25519 ghim sẵn trong app (Windows SmartScreen vẫn sẽ cảnh báo khi cài).

### ADR-29 — Giới hạn V1 của Antigravity CLI (`agy`)
- **Phạm vi V1:** `agy` chỉ dùng để **lập kế hoạch / tư vấn**, **không làm Executor**. Manifest đặt `toolCalling = false`, `fileEdit = false`, `shellExec = false`, `mcpClient = false`; luôn truyền `--mode plan --sandbox --disable-slash-commands` và cấm `--dangerously-skip-permissions`.
- **Quan sát thực tế (2 lần chạy `agy 1.5.25` với `--mode plan --sandbox`):** `run_command` bị từ chối (`request-review`), `probe.txt` không được tạo, nhưng `agy` vẫn ghi `implementation_plan.md` vào `~/.gemini/antigravity-cli/brain/`. Đây **chưa phải bằng chứng cưỡng chế**, **không gọi là sandbox an toàn**.
- **Phát hiện sau (không phải ngăn chặn):** Dùng allowlist chặt cho `step_update` (`tool`): chỉ cho phép nhóm tool đọc/hỏi (`view_file`, `list_dir`, `grep_search`, `find_by_name`, `list_permissions`, `ask_question`, `ask_permission`, `ask_custom_permission`, `finish`, `wait`, `wait_5_seconds`) và ghi file (`write_file`, `write_to_file`, `replace_file_content`, `multi_replace_file_content`) khi đường dẫn nằm trong `~/.gemini/antigravity-cli/brain/`; mọi tool khác (kể cả tool chưa biết) đều huỷ cây tiến trình và báo lỗi (`CLI_UNEXPECTED_TOOL_ACTIVITY`). Cơ chế này là **phát hiện sau, không phải ngăn chặn**.

### ADR-26 — Build ra JavaScript
Sản phẩm đóng gói dùng JavaScript đã biên dịch, không trỏ `exports` vào file `.ts`. Test vẫn có thể chạy trực tiếp `.ts`.

### ADR-30 — Chính sách thực thi CLI agent trước T42 (T41B)
- **Bằng chứng tài liệu & thực nghiệm (`agy 1.5.25`):**
  - Theo `agy --help` tại máy Owner: `--mode` nhận `(accept-edits, auto, plan)`, `--sandbox` mô tả *"Run in a sandbox with terminal restrictions enabled"*, `--disable-slash-commands` tắt slash command/skill trong print mode, và `--dangerously-skip-permissions` tự phê duyệt mọi yêu cầu quyền tool.
  - Theo 2 lần chạy `agy 1.5.25 --mode plan --sandbox` thực tế của Owner (ADR-29): `run_command` bị từ chối (`request-review`), `probe.txt` không được tạo, nhưng `agy` vẫn ghi `implementation_plan.md` vào `~/.gemini/antigravity-cli/brain/`. Không có bằng chứng cưỡng chế cấp hệ điều hành để coi `--sandbox` là sandbox an toàn.
- **Quyết định ràng buộc cho V1 (trước `T42`):**
  1. CLI agent (`antigravity-cli` / `agy`) chỉ dùng để lập kế hoạch/tư vấn (`toolCalling=false`, `fileEdit=false`, `shellExec=false`, `mcpClient=false`), **không làm Executor**, không được sửa file dự án hay chạy lệnh ngoài `ExecutionGateway`.
  2. Khi chạy từ Desktop, `agy` **không được** đặt `cwd` vào cây làm việc chính của project (dùng `dataDir` tách biệt hoặc worktree riêng). Phải ghi rõ và cảnh báo cho Owner rằng **Git worktree và `--sandbox` KHÔNG phải sandbox bảo mật**.
  3. Mọi lượt chạy CLI agent (`kind === 'CLI'`) bắt buộc phải qua hộp thoại xác nhận native của main process (`dialog.showMessageBox`) hiển thị cảnh báo trên trước từng lượt chạy, và được ghi vào `AuditAndEvidenceStore` (`CLI_AGENT_TURN_APPROVED` / `CLI_AGENT_TURN_DENIED`).


### ADR-31 — Tunnel chính cho MCP: Tailscale Funnel; dự phòng: Cloudflare Quick Tunnel
- **Trạng thái:** `ARCHITECT DELEGATED` (Tech Lead duyệt ngày 2026-12-30).
- **Bối cảnh:** Owner thử tay T52 gặp lỗi ở bước 2 do Cloudflare Quick Tunnel (`trycloudflare.com`) chậm công bố DNS (cloudflared issue #1835) và đổi URL mỗi lần bật lại. Tài liệu chính thức được tra ngày 2026-12-30:

| Tiêu chí | Tailscale Funnel (Personal Free) | ngrok Free (Static Dev Domain) | Cloudflare Quick Tunnel (`trycloudflare.com`) |
|---|---|---|---|
| **URL cố định miễn phí** | Có (`https://<ten-may>.<tailnet>.ts.net`), ổn định giữa các lần bật | Có 1 static dev domain ngẫu nhiên (`*.ngrok-free.dev` / `.app`) | Không — sinh subdomain ngẫu nhiên mỗi lần chạy |
| **Chi phí / Tài khoản** | Miễn phí gói Personal (tối đa 6 user phi thương mại), cần tài khoản Tailscale + bật MagicDNS/HTTPS & ACL `funnel` | Miễn phí tài khoản Free, cần authtoken | Miễn phí, không cần tài khoản |
| **Cổng & Giao thức** | HTTPS công khai qua cổng `443`, `8443`, `10000` chuyển về cổng cục bộ | HTTPS/HTTP (tối đa 3 endpoint trực tuyến) | HTTPS công khai về `127.0.0.1:3871` |
| **Giới hạn gói miễn phí** | Không giới hạn băng thông/request theo tháng trên tài liệu gói Personal; lần đầu khởi tạo tên DNS mới có thể mất tới 10 phút | **1 GB outbound/tháng** (`ERR_NGROK_725`), **20.000 HTTP requests/tháng** (`ERR_NGROK_727`), **4.000 req/phút** (`ERR_NGROK_715`) | Hay chậm DNS hoặc rớt kết nối trên một số mạng ISP; không có SLA |
| **Trang cảnh báo trình duyệt (Interstitial)** | **Không có** — trả thẳng HTTP/HTTPS tới ứng dụng (phù hợp trang `/oauth/authorize` mở trên trình duyệt lẫn API) | **Có trang cảnh báo `ERR_NGROK_6024`** với request `GET` từ trình duyệt (chỉ bỏ qua khi client gửi header `ngrok-skip-browser-warning: true`, không tắt được vĩnh viễn trên gói Free) | **Không có** |
| **Quyết định** | **Tunnel chính:** app tự chạy tiến trình nền trước `tailscale funnel <port MCP>` (đường dẫn tuyệt đối, **không** dùng `--bg`), tắt ngay khi tắt app hoặc bật Dừng khẩn cấp | Không chọn làm mặc định; dùng qua "Địa chỉ công khai riêng" nếu cần | **Tunnel dự phòng:** đợi 30 giây trước khi hỏi DNS lần đầu (tránh cache NXDOMAIN) |

- **Lưu ý thực tế:** Tại thời điểm ghi quyết định (2026-12-30), `tailscale.exe` chưa được cài trên máy hiện tại nên chỉ mới kiểm chứng bằng `tailscale` giả trong E2E; phần lưu client/token OAuth qua lần khởi động lại app đang đề xuất phương án lưu DPAPI trước khi triển khai.

### ADR-32 — Hoãn tự cập nhật (Auto-Update) sang sau V1
- **Trạng thái:** `ARCHITECT DELEGATED` (Tech Lead quyết định trước T62 ngày 2027-01-01).
- **Quyết định:** Hoãn tính năng tự cập nhật trong ứng dụng (`auto-update` kiểm chữ ký Ed25519, staging, rollback) sang sau V1. Ở V1, Owner nâng cấp bằng cách chạy lại bộ cài `Governance-Setup.exe` (giữ nguyên toàn bộ dữ liệu và khoá trong `%LOCALAPPDATA%\Governance`).
- **Thực thi:** Gỡ bỏ `update-manager.ts`, `update-public-key.ts`, `scripts/sign-update-manifest.mjs` và test `T61-1` khỏi bản phát hành V1. Xác nhận không lưu bất kỳ khoá riêng Ed25519 nào trong repository hoặc trên đĩa.

---

## Governance — Risk Register


---

| Risk ID | Risk Description | Severity | Likelihood | Mitigation | Owner |
|---|---|---|---|---|---|
| `RSK-01` | Electron: dung lượng, RAM và bề mặt tấn công của renderer | Medium | Medium | `contextIsolation`, `sandbox`, không `nodeIntegration`, IPC có schema (ADR-23) | Phase 3 & 6 |
| `RSK-02` | **Prompt injection via untrusted repo files or provider outputs triggers unauthorized tools** | Critical | Medium | Execution Gateway (`9`) validates schemas, canonical paths, allowlists, and Owner approval gates; untrusted text never bypasses policy | Phase 0 & 4 |
| `RSK-03` | **Orphaned child processes or runaway CLI agents on crash/cancel** | High | Medium | Mandatory Windows Job Objects (`KILL_ON_JOB_CLOSE`), bounded timeouts, startup reconciliation | Phase 4 |
| `RSK-04` | **Parallel Executors collide on shared files (`ODD-05`)** | High | Medium | Enforce `ODD-05` Adaptive Workspace Isolation (B+): File Ownership Lock for concurrent writers, isolated Git worktrees for parallel Executors, review/verify integration gate (no silent overwrites), and crash preservation | Phase 4 |
| `RSK-05` | **High-frequency terminal/token streams freeze Desktop UI** | Medium | Medium | Coalesced Event Bus batching (`30–60 Hz`), bounded ring buffers, off-UI-thread I/O | Phase 3 & 5 |
| `RSK-06` | **Mode A MCP requests time out due to polling/execution mismatch** | Medium | Medium | Enforce `maxAppPollDelay + boundedExec < waitTimeout < requestTtl` positive margin + stage timestamps | Phase 1 / Phase 4 |
| `RSK-07` | **Cloudflare Tunnel / Access breaks ChatGPT Web OAuth 2.1 or on-demand PC-offline unavailability surprises callers (`ODD-03`)** | Medium | Medium | Verify ChatGPT Web OAuth + MCP SDK + Tunnel/Access compatibility in Phase 1 (Access never substitutes for OAuth; verify metadata/OAuth endpoint passthrough); verify free-plan limits/account requirements; fail closed on offline/interrupted requests; store tunnel credentials in DPAPI with Owner ACLs | Phase 1 |
| `RSK-08` | **Scope creep from deferred Internal AI Assistant (`DEF-01`)** | Medium | Low | Explicit architectural isolation (`ADR-10`, `REQ-NFR-012`) | Architect |
