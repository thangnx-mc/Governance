# Báo cáo Phase 2 — Provider Adapter (`@governance/providers`)

**Ngày:** 2026-12-29  
**Nhánh:** `main`  
**Phạm vi:** `T20`, `T21`, `T22`, `T23` (kèm cập nhật `ADR-28` trong `docs/DECISIONS.md`)

---

## 1. Bảng tổng hợp các task Phase 2

| Task | Mô tả | Commit SHA | Kết quả |
|---|---|---|---|
| `T20` | Hợp đồng `IProviderAdapter`, capability manifest bất biến (`Object.freeze`), `ProviderRegistry`, kiểm tra dữ liệu đầu ra không tin cậy (`validateProviderEvent` / `validatedEventStream`), `AbortSignal`, `FakeProviderAdapter` | `f8951cb` | PASS |
| `T21` | `parseSseStream`, `OpenAiCompatibleAdapter`, `AnthropicApiAdapter` (nạp key từ DPAPI, streaming SSE, che secret khỏi log/event, fail-closed khi thiếu DPAPI secret, huỷ giữa dòng) | `3395ff4` | PASS |
| `T22` | Cập nhật `ADR-28` sang Antigravity CLI (`agy`) theo tài liệu chính thức; `SupervisedCliAdapter` + `createAntigravityCliAdapter` (env sạch, che secret stderr, diệt cây tiến trình không để lại tiến trình mồ côi khi cancel) | `a263e94` | PASS (CLI giả lập); chạy thật `agy`: `WAITING_OWNER` |
| `T23` | `McpClientProviderAdapter` kết nối MCP server ngoài qua `@modelcontextprotocol/sdk` (`toolCalling: false`, kết quả hoàn toàn là dữ liệu không tin cậy `TEXT_DELTA`, chặn prompt injection & prototype pollution, fail-closed khi offline/`isError`) | `7ed2053` | PASS |

---

## 2. Quyết định ADR-28 (T22)

- Owner không có gói Claude trả phí; theo tài liệu chính thức OpenAI (`learn.chatgpt.com/docs/pricing`), Codex CLI đầy đủ yêu cầu gói ChatGPT trả phí hoặc API key trả phí; `@google/gemini-cli` gốc đã ngừng hỗ trợ tài khoản Google cá nhân miễn phí (`geminicli.com`).
- `ADR-28` đã cập nhật sang **Antigravity CLI (`agy`)** — hỗ trợ miễn phí cho tài khoản Google cá nhân, có sẵn trên máy Owner, hỗ trợ chế độ không tương tác `-p ... --output-format stream-json|json|text`.
- **Hạng mục `WAITING_OWNER`:** chạy thật `agy` CLI với tài khoản đăng nhập của Owner chưa thực hiện trong Phase 2; mọi kiểm thử tự động của `T22` đã chạy trên CLI giả lập (bao gồm kiểm tra diệt cây tiến trình con/cháu). Cờ lệnh và định dạng output của `createAntigravityCliAdapter` (`agy`) **chưa kiểm chứng với bản thật** cho tới khi Owner chạy thử.

---

## 3. Bằng chứng bộ lệnh chuẩn (sau commit `T23`)

| Lệnh | Exit code | Kết quả |
|---|---|---|
| `npm.cmd run build` | `0` | Build thành công `@governance/core`, `@governance/providers`, `@governance/owner-cli`, `@governance/mcp-server` |
| `npm.cmd run typecheck` | `0` | Typecheck toàn workspace đạt |
| `npm.cmd run typecheck:prod` | `0` | Typecheck bản production đạt |
| `npm.cmd run verify-prod-artifacts` | `0` | `tarball=governance-0.1.0-phase0.tgz extractedFiles=32 distJs=15 distDts=15 externalConsumer=OK forbiddenSymbols=0 cleanup=OK PASS` |
| `npm.cmd run doc-link-check` | `0` | `files=11 links=8 broken=0 missing=0` |
| `npm.cmd test` | `0` | `72 passed, 0 failed, 0 skipped` (`duration_ms 435865.4949`) |

---

## 4. Xác nhận ranh giới

- `packages/core`: **không thay đổi** trong toàn bộ Phase 2 (`git diff packages/core` rỗng), đáp ứng `NFR-005` (thêm adapter không sửa core).
- `implementation/v2/mcp-cloud/wrangler.toml`: được giữ nguyên trên working tree, không sửa và không stage/commit.
- Không gọi API trả phí và không dùng API key thật trong quá trình kiểm thử Phase 2.
