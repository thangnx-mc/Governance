# Progress

**Cập nhật:** 2026-12-28 · **Task tiếp theo:** T02

- Phase 0: đã implement; TB-01..TB-11 đã qua review kỹ thuật; **T00 đã đạt toàn bộ trên Windows (`Microsoft Windows NT 10.0.26300.0`, Node `v24.16.0`) → Phase 0 nghiệm thu theo ADR-27.**
- Baseline gốc: `a567ed3` (2026-12-27) → `97d3765` (T00).
- Phase 1–6: chưa bắt đầu, đã được phép theo cổng phase (ADR-27).
- Điểm chính sách Phase 0: đã quyết ở ADR-28.

| Task | Trạng thái | Commit | Ghi chú |
|---|---|---|---|
| T00 | DONE | `97d3765` | Thêm cờ `cleaned` cho `withProcessSupervisor` trong `windows-native.test.ts`; `npm ci`, `typecheck`, `typecheck:prod`, `verify-prod-artifacts`, `doc-link-check`, và 2 lần `npm test` liên tiếp (`35/35` pass) đều exit `0`. |
| T01 | DONE | `pending` | Xoá tài liệu cũ (`docs/README.md`, `docs/product`, `docs/architecture`, `docs/engineering`, `docs/planning`, `docs/operations`, `reports`) và áp bộ tài liệu mới từ `_newdocs` + `scripts/validate-docs.mjs`. |
