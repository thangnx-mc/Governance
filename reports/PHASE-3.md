# Phase 3 Gate Report — Desktop App (Electron + React)

**Ngày:** 2026-12-29  
**Nhánh:** `main`  
**Phạm vi:** `T30` – `T34`  
**Trạng thái cổng Phase 3:** ĐẠT (lưu ý: kiểm thử chat trực tiếp với `agy` có đăng nhập thật của Owner là `WAITING_OWNER`)

## 1. Danh sách commit Phase 3

| Task | Commit SHA | Nội dung chính |
|---|---|---|
| T30 | `67d00ab` | Khung `apps/desktop` (Electron 45.8.2 + React 19 + Vite, `utilityProcess`, `contextIsolation`/`sandbox`, Zod IPC, `assertDataDirOutsideProjectsRoot`) |
| T31 | `d58ea1d` | `DesktopStore` (`desktop.db` SQLite WAL, `PRAGMA user_version = 1`), tự phát hiện project trong thư mục tổng (mặc định chưa duyệt MCP), cây session (`root`, `nested`, `fork`, `archive`), E2E khởi động lại |
| T32 | `e734758` | Settings (`PRAGMA user_version = 2`), Global Default `AUTO`, override/reset theo chat, chính sách quyền độc lập theo project (`project_policies`), lưu secret bằng DPAPI (renderer write-only) |
| T33 | `f8cf41c` | `chat_messages` (`PRAGMA user_version = 3`), `ChatRuntime` (`FakeProviderAdapter` + `antigravity-cli` `agy` plan-only), streaming IPC + nút Stop, màn chat không có card chọn model (`REQ-PRD-002`) |
| T34 | `d018f0a` | `file-inspector.ts` (`LIST_PROJECT_FILES`, `READ_PROJECT_FILE` 128 KB, `GET_PROJECT_DIFF` via `git diff`), `resolveConfinedPath` + `SecretRedactor`, UI Inspector |

## 2. Kết quả bộ lệnh chuẩn tại `d018f0a`

| Lệnh | Exit code | Kết quả |
|---|---|---|
| `npm.cmd run build` | `0` | Build toàn bộ 5 workspace (`core`, `providers`, `owner-cli`, `mcp-server`, `desktop`) thành công |
| `npm.cmd run typecheck` | `0` | Typecheck toàn bộ workspaces thành công |
| `npm.cmd run typecheck:prod` | `0` | Typecheck production core thành công |
| `npm.cmd run verify-prod-artifacts` | `0` | `extractedFiles=32 distJs=15 distDts=15 externalConsumer=OK forbiddenSymbols=0 cleanup=OK PASS` |
| `npm.cmd run doc-link-check` | `0` | `files=12 links=8 broken=0 missing=0` |
| `npm.cmd test` | `0` | **`84` passed, `0` failed, `0` skipped** (gồm đầy đủ E2E Playwright Electron cho `T30`–`T34`) |

## 3. Ghi chú về provider thật (`T33`) và file được bảo vệ

- Đã xác nhận `agy.exe` có mặt tại `C:\Users\nguye\AppData\Local\agy\bin\agy.exe` và được đăng ký trong `ProviderRegistry` với manifest chỉ lập kế hoạch (`toolCalling: false`, `fileEdit: false`, `shellExec: false`, `mcpClient: false`).
- Kiểm thử chat trực tiếp bằng tài khoản đăng nhập thật của Owner với `agy` được ghi nhận là `WAITING_OWNER` (Owner không có API key trả phí; phần streaming, Stop, persistence và manifest an toàn đã được kiểm chứng tự động 100%).
- File được bảo vệ `implementation/v2/mcp-cloud/wrangler.toml` vẫn được giữ nguyên trạng thái cục bộ, không sửa, không stage và không commit.
