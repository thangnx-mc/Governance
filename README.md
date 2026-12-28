# Governance

Workspace desktop Windows, local-first, một người dùng, điều phối nhiều AI agent/provider (CLI, API, MCP) với hai vai Orchestrator và Executor.

**Stack:** Node.js >= 24, TypeScript, SQLite WAL, React, Electron.

**Trạng thái:** xem [docs/PROGRESS.md](docs/PROGRESS.md).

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
