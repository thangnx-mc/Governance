# Runbook T16 — Tunnel & Kết nối ChatGPT Web

Hướng dẫn thao tác cho Owner khi chạy **T16**: mở HTTP MCP server cục bộ (`127.0.0.1`), nối Cloudflare Tunnel, ghép nối với ChatGPT Web bằng pairing code từ Owner CLI, và tắt khẩn cấp.

---

## 1. Chuẩn bị & Build

Mở PowerShell tại thư mục repo (`C:\PROJECT\Governance`) và build toàn bộ workspace:

```powershell
npm.cmd ci
npm.cmd run build
```

Chọn thư mục dữ liệu riêng của Owner (ví dụ `C:\Users\<user>\AppData\Local\Governance\live-data`), **không** dùng chung thư mục test.

---

## 2. Phê duyệt Workspace (`approve-workspace`)

Chạy trên terminal tương tác (TTY). CLI sẽ in tóm tắt và bắt **gõ lại chính xác `workspaceId`** trước khi ký HMAC-SHA256 bằng khoá DPAPI `CurrentUser`:

```powershell
node packages\owner-cli\dist\cli.js approve-workspace `
  --data-dir "$env:LOCALAPPDATA\Governance\live-data" `
  --workspace-id gov-main `
  --name "Governance" `
  --root "C:\PROJECT\Governance" `
  --read-roots "README.md,docs,reports" `
  --doc-roots "docs"
```

> Lưu ý: chỉ cấp `allowedDocRoots` (`--doc-roots`) cho thư mục tài liệu được phép sửa (ví dụ `docs`).

---

## 3. Mở Cloudflare Tunnel

Khởi chạy tunnel trỏ về cổng loopback cục bộ (ví dụ `3871`):

- **Quick Tunnel (thử nghiệm nhanh):**
  ```powershell
  cloudflared.exe tunnel --url http://127.0.0.1:3871
  ```
  Ghi lại URL HTTPS được cấp (ví dụ `https://<subdomain>.trycloudflare.com`).
- **Named Tunnel (nếu đã cấu hình cố định):**
  ```powershell
  cloudflared.exe tunnel run <tunnel-name>
  ```

---

## 4. Khởi chạy HTTP MCP Server (`--public-base-url`)

Mở một cửa sổ PowerShell khác. Server **chỉ bind `127.0.0.1`**, dùng `--public-base-url` đúng với URL HTTPS của Cloudflare Tunnel để phát hành `issuer`, `resource`, metadata OAuth (RFC 9207 `iss`), và cho phép `Host`/`Origin` tương ứng:

```powershell
npm.cmd run mcp:http -- `
  --data-dir "$env:LOCALAPPDATA\Governance\live-data" `
  --port 3871 `
  --public-base-url "https://<subdomain>.trycloudflare.com" `
  --allowed-redirect-uris "https://chatgpt.com/connector_platform_oauth_redirect"
```

---

## 5. Tạo mã ghép nối 1 lần (`create-pairing-code`)

Mỗi lần kết nối mới trên ChatGPT Web, Owner tạo một pairing code từ TTY (hiệu lực **5 phút**, dùng **1 lần**, khoá sau **5 lần** nhập sai):

```powershell
node packages\owner-cli\dist\cli.js create-pairing-code `
  --data-dir "$env:LOCALAPPDATA\Governance\live-data"
```

Sao chép giá trị `pairingCode` vừa in ra (không lưu ra file text).

---

## 6. Thêm Connector trong ChatGPT Web

1. Vào **ChatGPT Web → Settings → Apps & Connectors → Create** (hoặc Developer Mode MCP Connector).
2. Nhập MCP Server URL: `https://<subdomain>.trycloudflare.com/mcp`.
3. Chọn xác thực **OAuth**, lưu connector để mở luồng OAuth `/oauth/authorize`.
4. Trên trang **Governance MCP Authorization**, kiểm tra kỹ:
   - Tên/ID client
   - `redirect_uri` (`https://chatgpt.com/connector_platform_oauth_redirect`)
   - `scope` được yêu cầu
5. Dán `pairingCode` vào ô **Owner Pairing Code** rồi bấm **Approve**.
6. Khi ChatGPT báo đã kết nối:
   - Thử tool đọc (`list_workspaces`, `list_project_docs`, `read_project_file`).
   - Thử tool sửa tài liệu có kiểm soát (`create_doc_file` / `patch_doc_file` trong `docs/`).

---

## 7. Tắt khẩn cấp (Emergency Stop)

Khi cần ngắt toàn bộ truy cập từ xa ngay lập tức:

1. **Ngắt đường vào công khai:** bấm `Ctrl+C` ở cửa sổ `cloudflared.exe` (hoặc `taskkill /IM cloudflared.exe /F`).
2. **Dừng HTTP MCP Server:** bấm `Ctrl+C` ở cửa sổ `npm run mcp:http` (mọi access token/client đăng ký trong RAM mất hiệu lực ngay).
3. **Thu hồi phê duyệt/pairing trên đĩa (nếu nghi ngờ lộ):**
   - Xoá thư mục `"$env:LOCALAPPDATA\Governance\live-data\approvals\pairing"` để huỷ mọi pairing code còn hạn.
   - Xoá hoặc sửa file trong `"$env:LOCALAPPDATA\Governance\live-data\approvals\workspaces"` (hoặc chạy Kill Switch của Core) để chặn mọi thao tác ghi tiếp theo.
