# T79 · Thiết kế hệ thống Mở rộng (MCP Server, Skill, Plugin)

**Trạng thái:** ĐÃ DUYỆT (V1.3 triển khai **Skill từ thư mục cục bộ** + **MCP Server HTTP rồi stdio**; **Plugin từ kho Git để sau**).

---

## 1. Mục tiêu và Phạm vi

Cho phép Owner mở rộng năng lực của Governance Desktop theo 3 khái niệm tách bạch:

1. **MCP Server ngoài (`stdio` hoặc `HTTP`):** Cung cấp tool hoặc resource bổ sung theo giao thức MCP.
2. **Skill (`SKILL.md`):** Gói hướng dẫn quy trình/tri thức dạng Markdown (có YAML frontmatter `name`, `description`, và tuỳ chọn thư mục `references/`, `scripts/`).
3. **Plugin (Gói mở rộng):** Một gói thống nhất gồm `governance-plugin.json` đóng gói **0..N MCP server** + **0..N Skill**, cài đặt được từ **thư mục cục bộ** hoặc **kho Git**.

---

## 2. Cấu trúc khai báo đề xuất

### 2.1 Skill (`SKILL.md`)

```text
<skill-dir>/
  SKILL.md          # YAML frontmatter (name, description) + hướng dẫn Markdown
  references/       # Tài liệu tham chiếu tĩnh (tùy chọn)
  scripts/          # Script đi kèm (KHÔNG BAO GIỜ tự động chạy)
```

### 2.2 Plugin (`governance-plugin.json`)

```json
{
  "id": "example-plugin",
  "name": "Example Plugin",
  "version": "1.0.0",
  "description": "Mô tả ngắn gọn công dụng",
  "mcpServers": [
    {
      "id": "example-stdio",
      "transport": "stdio",
      "command": "node",
      "args": ["./dist/server.js"],
      "envKeys": []
    },
    {
      "id": "example-http",
      "transport": "http",
      "url": "https://mcp.example.com/mcp"
    }
  ],
  "skills": [
    "./skills/my-skill/SKILL.md"
  ]
}
```

---

## 3. Nguồn cài đặt & Quy trình xác minh trước khi cài

| Nguồn | Cơ chế nạp | Kiểm soát an toàn |
|---|---|---|
| **Thư mục cục bộ** | Đọc qua đường dẫn Owner chọn bằng hộp thoại hệ thống | Không tự theo symlink ra ngoài thư mục nguồn; kiểm tra schema manifest trước khi xem trước. |
| **Kho Git** | Clone nông (`--depth 1`) vào vùng staging riêng bằng `safe-git` | Tắt `hooks`, `filter`, `fsmonitor`, `ext.diff`; bắt buộc ghi nhận **commit SHA cố định** để tránh trôi mã nguồn sau khi Owner đã duyệt. |

### Luồng cài đặt 3 bước (bắt buộc):

1. **Staging & Xem trước (Preview):** Giải nén/clone vào thư mục tạm ngoài workspace (`%LOCALAPPDATA%\Governance\extensions-staging\<id>`). Hệ thống phân tích và hiển thị cho Owner:
   - Tên, phiên bản, nguồn (đường dẫn hoặc URL + commit SHA).
   - Danh sách MCP server (`stdio` command/args hoặc `HTTP` URL), danh sách tool khai báo.
   - Danh sách file `SKILL.md` và **cảnh báo nổi bật** nếu gói có chứa thư mục `scripts/` hoặc tệp thực thi.
2. **Xác nhận Native của Owner:** Mở `dialog.showMessageBox` từ **main process** với `type: 'warning'`, nút mặc định là **`Từ chối`** (`defaultId: 1`, `cancelId: 1`), `noLink: true`. Renderer không được tự phê duyệt.
3. **Kích hoạt bị khoá mặc định:** Sau khi cài vào `%LOCALAPPDATA%\Governance\extensions\<id>`, mọi tool từ MCP server mới đều mặc định ở trạng thái **"Hỏi" (`ASK`)** — không bao giờ tự động đưa vào `allowRules`.

---

## 4. Nguyên tắc bảo mật bắt buộc

1. **Không truyền Secret cho tiến trình ngoài:**
   - Tiến trình `stdio` MCP server khởi chạy với **môi trường tối giản (strict env allowlist)**: chỉ giữ biến hệ thống tối thiểu (`SystemRoot`, `PATH` đã loại `cwd`, `TEMP`/`TMP`, `ComSpec`) và các biến cấu hình không nhạy cảm được Owner khai báo rõ.
   - **TUYỆT ĐỐI KHÔNG** truyền API key DPAPI của Governance (`openai-compatible`, `gemini`, `anthropic`), khoá ký OAuth, token kết nối ChatGPT Web, hay toàn bộ `process.env` của app vào tiến trình `stdio` hoặc header HTTP của MCP server ngoài.
2. **Mọi tool MCP mặc định là `"Hỏi"` (`ASK`) ở MỌI chế độ — kể cả `AUTO` và `TURBO`:**
   - Dù phiên chat hoặc project đang ở chế độ `REVIEW`, `AUTO` hay `TURBO`, **mọi tool từ MCP server ngoài luôn mặc định `"Hỏi"` (`ASK`)**.
   - Owner chỉ có thể nới riêng từng tool cho từng project cụ thể thông qua **hộp thoại native** (`dialog.showMessageBox`, mặc định `Từ chối`).
   - **Quyền gắn với hash định nghĩa tool (`name`, `description`, `inputSchema`):** mỗi khi kết nối MCP server, hệ thống tính `SHA-256` trên định nghĩa tool; nếu tool đổi tên, đổi mô tả hoặc đổi schema, quyền tự động quay về **`"Hỏi"` (`ASK`)**.
   - **Mô tả tool là dữ liệu không tin cậy (untrusted data):** mô tả và output từ MCP server ngoài luôn qua `SecretRedactor` và không bao giờ được coi là chỉ thị tin cậy.
3. **Lệnh `stdio` dùng đường dẫn tuyệt đối, không tải gói `"latest"` lúc chạy:**
   - Lệnh `stdio` bắt buộc là đường dẫn tệp thực thi tuyệt đối đã tồn tại (ví dụ `C:\Program Files\nodejs\node.exe`).
   - Cấm các trình tải gói động lúc chạy như `npx`, `pnpx`, `bunx`, `uvx`, `dlx` hoặc tham số `@latest`.
4. **Script trong Skill không bao giờ tự chạy:**
   - `SKILL.md` chỉ được nạp phần văn bản hướng dẫn làm ngữ cảnh đọc; toàn bộ file trong `scripts/` bị coi là **tài liệu tĩnh không tin cậy**.
   - Không có cơ chế hook `postinstall`, `onLoad`, hay tự động thực thi script khi cài hoặc khi kích hoạt Skill. Nếu người dùng hoặc Executor muốn chạy một script cụ thể, hành động đó phải đi qua `ExecutionGateway` (`RUN_COMMAND`) với sự phê duyệt của Owner.
5. **Cảnh báo rõ ràng: MCP `stdio` KHÔNG bị sandbox và CÓ THỂ giải mã secret DPAPI:**
   - **Ranh giới thực tế trên Windows:** Một tiến trình MCP chạy qua `stdio` thực thi trực tiếp dưới **cùng tài khoản Windows của Owner**, do đó **nó CÓ THỂ tự giải mã các tệp secret DPAPI (`CurrentUser`) của Governance trên đĩa** (ví dụ `%LOCALAPPDATA%\Governance\secrets\*.dpapi.json`), đọc/ghi tệp mà user Windows có quyền truy cập, hoặc mở kết nối mạng.
   - Việc gắn tiến trình vào **Windows Job Object** (`KILL_ON_JOB_CLOSE`) đảm bảo dọn sạch cây tiến trình khi tắt app hoặc bật **Dừng khẩn cấp (Kill Switch)**, và lọc biến môi trường giúp tránh truyền thẳng secret qua env — **nhưng đây KHÔNG phải là sandbox bảo mật**.
   - Giao diện xem trước và hộp thoại native khi thêm MCP `stdio` phải hiển thị cảnh báo này bằng tiếng Việt trước khi Owner bấm đồng ý.
6. **Ràng buộc URL cho MCP HTTP:**
   - Áp dụng lại quy tắc T75: bắt buộc `https://`, chỉ cho phép `http://` với loopback (`127.0.0.1`, `localhost`, `[::1]`), chặn redirect sang host khác, và hỏi hộp thoại native khi đổi host.

---

## 5. Vòng đời quản lý & Dừng khẩn cấp

- **Phạm vi áp dụng:** Bật/tắt từng extension ở mức toàn cục hoặc gắn riêng theo từng Project; gỡ cài đặt xoá thư mục extension và thu hồi ngay các rule liên quan.
- **Kill Switch:** Khi Owner bấm **Dừng khẩn cấp**, toàn bộ tiến trình `stdio` MCP server đang chạy bị chấm dứt ngay lập tức qua Job Object và không tự khởi động lại cho tới khi Owner chủ động mở lại và bật lại extension.
- **Audit:** Ghi nhận sự kiện `EXTENSION_INSTALLED`, `EXTENSION_REMOVED`, `EXTENSION_TOOL_CALLED`, `EXTENSION_DENIED` vào `AuditAndEvidenceStore`.

---

## 6. Lộ trình triển khai đề xuất (sau khi Tech Lead duyệt thiết kế)

- **Giai đoạn A:** Nạp và quản lý `SKILL.md` (chỉ đọc văn bản, không chạy script) + màn Extensions xem trước & cài từ thư mục cục bộ.
- **Giai đoạn B:** Cài đặt Plugin từ kho Git qua `safe-git` (ghim commit SHA) + hộp thoại xác nhận native.
- **Giai đoạn C:** Bộ quản lý tiến trình `stdio` MCP (env sạch, Job Object, Kill Switch) + gắn mọi tool mới mặc định `ASK` trong `ExecutionGateway`.
