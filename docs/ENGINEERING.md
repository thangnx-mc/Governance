# Engineering Rules

## Vòng làm một task
1. Đọc task trong TASKS.md và phần tài liệu được trỏ tới.
2. Ghi kế hoạch ngắn: file sẽ sửa, test sẽ thêm.
3. Viết test (gồm ít nhất một test từ chối cho phần liên quan bảo mật), rồi code.
4. Chạy bộ lệnh chuẩn. Đạt thì commit `Txx: <mô tả>` và cập nhật PROGRESS.md.
5. **Quy tắc hoàn thành (E2E thật):** Một tính năng chỉ được đánh dấu `DONE` khi Owner dùng được từ đầu tới cuối trên giao diện và có test E2E đúng luồng đó đi qua tiến trình thật (Electron App hoặc MCP server), không chỉ cài được hoặc gọi class trực tiếp trong unit test.

## Cổng phase (tự động)
Qua phase khi đủ cả: mọi task đạt, bộ lệnh chuẩn exit 0, không test bị skip mới, không lỗi bảo mật đã biết mức High trở lên, có `reports/PHASE-<n>.md`. Đạt thì gắn tag `phase-<n>`, push, làm tiếp.

Dừng chờ review của Tech Lead ở 3 điểm: trước T16, sau T40 (Execution Gateway, trước T41), và trước khi phát hành (sau T62).

Task cần thao tác của Owner: ghi `WAITING_OWNER` vào PROGRESS.md, làm tiếp task không phụ thuộc nó.

## Bộ lệnh chuẩn
`npm run typecheck`, `typecheck:prod`, `npm test`, `verify-prod-artifacts`, `doc-link-check`.
Test mới phải được đưa vào `npm test`. Không skip, xoá hay nới test để cho đạt.

## Test
- Unit: state machine, permission, path confinement, redaction; dùng đồng hồ giả.
- Integration: SQLite WAL thật, Job Object/ConPTY thật, provider giả lập trên loopback.
- Negative: traversal, symlink/junction, prompt injection, OAuth scope/audience, `APP_OFFLINE`.
- UI/E2E: Playwright cho Electron.
- Mọi file test tạo ra nằm trong thư mục tạm; không đụng `%LOCALAPPDATA%\Governance\` thật.

## Git
- Nhánh `main`. Commit nhỏ theo task. Không `push --force`, `reset --hard`, `rebase`.
- Không commit `.env*`, `*.dpapi.json`, `.wrangler/`.
- File được bảo vệ, không sửa, không stage: `implementation/v2/mcp-cloud/wrangler.toml`.

## Bằng chứng
Báo cáo phải ghi lệnh thật, exit code, số test pass/fail/skip và commit SHA. Không chạy được thì ghi "CHƯA XÁC MINH".
Mỗi phase chỉ có một báo cáo: `reports/PHASE-<n>.md`.

## Khi bị kẹt
Thử tối đa 2 cách khác nhau. Sau đó tra tài liệu chính thức; vẫn không được thì ghi BLOCKED vào PROGRESS.md và dừng.
