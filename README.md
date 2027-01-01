# Governance

Workspace desktop Windows, local-first, một người dùng, điều phối nhiều AI agent/provider (CLI, API, MCP) với hai vai Orchestrator và Executor.

**Stack:** Node.js >= 24, TypeScript, SQLite WAL, React, Electron.

**Trạng thái:** xem [docs/PROGRESS.md](docs/PROGRESS.md) và [reports/T62.md](reports/T62.md).

## Cài đặt trên Windows 11

1. Build bộ cài NSIS per-user (không cần quyền Admin):
   ```
   npm ci
   npm run dist:win
   ```
2. Chạy `apps/desktop/release/Governance-Setup.exe` để cài vào `%LOCALAPPDATA%\Programs\Governance` (tạo shortcut trên Desktop và Start Menu).
   - Vì V1 không mua chứng chỉ ký thương mại (`ADR-28`), Windows Defender SmartScreen có thể hiện cảnh báo ở lần chạy đầu tiên; chọn **More info → Run anyway** nếu bạn tự build từ mã nguồn này.
3. Khi **nâng cấp** bằng cách chạy lại `Governance-Setup.exe`, toàn bộ dữ liệu và khoá trong `%LOCALAPPDATA%\Governance` được giữ nguyên. Khi **gỡ cài đặt**, hộp thoại mặc định chọn **No** để không xoá `%LOCALAPPDATA%\Governance` trừ khi bạn chủ động chọn xoá.

## Kết nối ChatGPT Web

Trong ứng dụng Desktop, mở tab **Kết nối** và làm theo 4 bước tuần tự (chi tiết thêm ở [docs/RUNBOOK-T16.md](docs/RUNBOOK-T16.md)):

1. Chọn loại tunnel: **Tailscale Funnel (Chính)** (URL cố định `.ts.net`, cần cài Tailscale, đăng nhập và bật MagicDNS/HTTPS + ACL `funnel`), hoặc **Cloudflare Quick Tunnel (Dự phòng)**, hoặc **Địa chỉ công khai riêng**.
2. **Bước 1:** Bật MCP Server (lắng nghe loopback `127.0.0.1:3871`).
3. **Bước 2:** Bật Tunnel và chờ hệ thống xác nhận metadata OAuth qua URL công khai trả `200` (trạng thái **Sẵn sàng**).
4. **Bước 3 & 4:** Sao chép URL `/mcp`, dán vào phần tạo Connector trên ChatGPT Web, rồi bấm tạo **mã ghép nối một lần** (hết hạn sau 5 phút) để nhập vào trang cấp quyền OAuth.
   - *Lưu ý:* Nhóm tool tài liệu (`create_doc_file`, `update_doc_file`, `patch_doc_file`) ghi thẳng trong `allowedDocRoots` không hỏi (có sao lưu và evidence); yêu cầu sửa mã nguồn / công việc luôn hiện hộp thoại native của ứng dụng để Owner duyệt (mặc định nút `Từ chối`).

## Giới hạn đã biết (V1)

- **Tự cập nhật (Auto-Update) hoãn sau V1 (`ADR-32`):** Nâng cấp V1 thực hiện thủ công bằng `Governance-Setup.exe`.
- **Không có chứng chỉ ký số thương mại (`ADR-28`):** Windows SmartScreen sẽ cảnh báo khi chạy bộ cài hoặc `Governance.exe`.
- **Antigravity CLI (`agy`) chỉ lập kế hoạch (`ADR-29`, `ADR-30`):** Không làm Executor; `--sandbox` và Git worktree **không phải** sandbox bảo mật, nên mỗi lượt chạy CLI đều hỏi xác nhận native.
- **Chưa nối đầy đủ vào UI Desktop:** `McpClientProviderAdapter` (mới kiểm thử ở lớp `packages/providers`) và chạy đồng thời nhiều Executor song song (mới kiểm thử ở lớp `Orchestrator`) chưa nối thành luồng giao diện Desktop hoàn chỉnh.
- **Liên kết file từ log/output & benchmark độ trễ:** Chưa có liên kết bấm trực tiếp từ output của agent/terminal tới file; chưa có bài đo benchmark khẳng định ngưỡng `< 100 ms` cho stream UI.
- **Thử nghiệm thực tế còn chờ Owner:** Chạy `agy` có đăng nhập thật (`T33`), Ollama thật (`T42`), Tailscale Funnel thật (`T52S`), và cài/nâng cấp/gỡ thử `Governance-Setup.exe` trên Windows 11 (`T61`).
- **Trợ lý AI nội bộ (`DEF-01`):** Hoãn ngoài phạm vi V1.

## Chạy và kiểm tra
```
npm ci
npm run typecheck
npm run typecheck:prod
npm test
npm run verify-prod-artifacts
npm run doc-link-check
```

## Tài liệu
| File | Nội dung |
|---|---|
| [docs/PRODUCT.md](docs/PRODUCT.md) | Mục tiêu, yêu cầu, UX, ngoài phạm vi |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Kiến trúc và hợp đồng kỹ thuật |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Quyết định và rủi ro |
| [docs/ENGINEERING.md](docs/ENGINEERING.md) | Quy trình, test, Git |
| [docs/TASKS.md](docs/TASKS.md) | Task tuần tự |
| [docs/PROGRESS.md](docs/PROGRESS.md) | Tiến độ hiện tại |
| [docs/RUNBOOK-T16.md](docs/RUNBOOK-T16.md) | Hướng dẫn T16: tunnel & kết nối ChatGPT Web |
| [docs/HARDWARE-AND-LOCAL-MODELS.md](docs/HARDWARE-AND-LOCAL-MODELS.md) | Thông số phần cứng máy Owner & đề xuất model Ollama |
| [reports/T62.md](reports/T62.md) | Bảng truy vết nghiệm thu PRD/NFR (T62) |
