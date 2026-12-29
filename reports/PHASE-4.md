# Báo cáo Phase 4 — Thực thi và điều phối (T40 → T45)

**Ngày:** 2026-12-29  
**Trạng thái:** Hoàn thành toàn bộ Phase 4 (`T40`–`T45`), **DỪNG trước `T50`** để Tech Lead review.

## 1. Tổng hợp các mốc commit

| Task | Commit | Nội dung chính |
|---|---|---|
| `T40` / `T40R` / `T40S` | `83c9188` / `2b5c8b4` / `0a976c6` | `ExecutionGateway` (chặn tự phê duyệt, hộp thoại native, Kill Switch, `safe-git`). Chi tiết ở [T40.md](./T40.md). |
| `T41` / `T41R` / `T41B` | `5482375` / `168c43c` / `7630534` | Terminal ConPTY + Job Object zero-race, resolve đường dẫn tuyệt đối + `NoDefaultCurrentDirectoryInExePath=1`, Kill Switch & audit terminal, `ADR-30` & cổng phê duyệt CLI từng lượt. Chi tiết ở [T41.md](./T41.md) và [T41R.md](./T41R.md). |
| `T42` | `9abcd7f` | `ExecutorLoop` ([executor-loop.ts](../apps/desktop/src/core-worker/executor-loop.ts)): danh sách 5 tool cố định (`list_files`, `read_file`, `get_diff`, `write_file`, `run_command`); mọi ghi file/chạy lệnh đi qua `ExecutionGateway`; không có tool terminal, phê duyệt, đổi policy hay reset Kill Switch; output tool & file bọc `[UNTRUSTED_TOOL_OUTPUT]`; giới hạn vòng/thời gian/dung lượng; lỗi 2 lần cùng hành động trả `BLOCKED`; Kill Switch dừng vòng lặp; `OpenAiCompatibleAdapter` hỗ trợ `baseUrl` cấu hình được + loopback không cần key (Ollama); sửa `cli-adapter.ts` không quay về tên trần khi không resolve được executable. Chạy thử thật với Ollama trên máy Owner: `WAITING_OWNER`. |
| `T43` | `c1b0372` | `WorktreeIsolationManager` ([worktree-isolation.ts](../apps/desktop/src/core-worker/worktree-isolation.ts)): tách Git worktree cho Executor song song, tích hợp `FileOwnershipLockManager`, bảo toàn thay đổi khi crash (`CRASH_PRESERVED`), và cổng merge về nhánh chính luôn bắt buộc `ownerApproved === true` + khớp `mergeHash` + `EvidenceRecord`. |
| `T44` | `03b2fa2` | `Orchestrator` ([orchestrator.ts](../apps/desktop/src/core-worker/orchestrator.ts)): lập kế hoạch, giao task song song sang các worktree tách biệt bằng nhiều adapter, đánh giá `ExecutionReport`, và không bao giờ tự phê duyệt thay Owner (`COMPLETED_PENDING_OWNER_MERGE` / `WAITING_OWNER_APPROVAL`). |
| `T45` | `pending` | Kênh App–broker cục bộ có xác thực ([broker-auth.ts](../packages/mcp-server/src/broker-auth.ts), [broker.ts](../packages/mcp-server/src/broker.ts), [broker-bridge.ts](../apps/desktop/src/core-worker/broker-bridge.ts)): HMAC-SHA256 + timestamp ±30s + chống phát lại nonce dùng khoá bảo vệ bởi DPAPI, chỉ bind `127.0.0.1`, mọi yêu cầu từ ngoài đều cần Owner duyệt trước khi ghi qua `ExecutionGateway`, từ chối `401` khi thiếu/sai chữ ký và trả `APP_OFFLINE` khi App tắt. |

## 2. Xác minh bất biến bảo mật

- `cli-adapter.ts`: không còn fallback sang tên trần khi `resolveExecutableFromPathExcludingDirs` thất bại (`T22-13` pass, decoy trong `cwd` không bị chạy).
- `ExecutorLoop`: từ chối `terminal-create` / mọi tool ngoài danh sách cố định (`TOOL_NOT_ALLOWED`), tách dữ liệu không tin cậy, chặn sau 2 lần lỗi giống nhau (`BLOCKED`), và dừng ngay khi Kill Switch kích hoạt (`T42-1..T42-4` pass).
- `WorktreeIsolationManager` & `Orchestrator`: hai Executor song song không ghi đè nhau, không tự merge về nhánh chính khi chưa có phê duyệt của Owner, không tự phê duyệt `ASK` (`T43-1`, `T44-1..T44-2` pass).
- `DesktopBrokerBridge` & `ModeABroker`: yêu cầu giả/thiếu HMAC trả `401`, yêu cầu hợp lệ bị từ chối khi Owner không duyệt, chỉ ghi qua `ExecutionGateway` + sinh `EvidenceRecord` khi Owner duyệt, tắt App trả `APP_OFFLINE` (`T45-1..T45-3` pass).

## 3. Kết quả kiểm thử chuẩn cuối Phase 4

- `npm.cmd run build`: `EXIT=0`
- `npm.cmd run typecheck`: `EXIT=0`
- `npm.cmd run typecheck:prod`: `EXIT=0`
- `npm.cmd run verify-prod-artifacts`: `EXIT=0` (`forbiddenSymbols=0`, `cleanup=OK PASS`)
- `npm.cmd run doc-link-check`: `EXIT=0` (`broken=0`, `missing=0`)
- `npm.cmd test`: **109/109 pass, 0 fail, 0 skipped**.
