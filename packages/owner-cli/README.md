# `@governance/owner-cli`

Interactive Owner approval CLI (T10).

- Requires an interactive TTY (`process.stdin.isTTY && process.stdout.isTTY`); non-TTY invocations fail closed with `OWNER_CLI_TTY_REQUIRED`.
- Writes signed workspace (`root`, `allowedReadRoots`, `allowedDocRoots`) and validation-profile (`manifest`, `manifestHash`) approvals to `<dataDir>/approvals/` using HMAC-SHA256 with a key protected by Windows DPAPI (`CurrentUser`) + Owner-only NTFS ACL (`<dataDir>/secrets/owner-approval-hmac.dpapi.json`).
- Runtime/MCP processes import `@governance/owner-cli/loader`, which verifies HMAC + `manifestHash` and exposes zero approval-creation or signing APIs.
- **Limitation:** Another process running under the same Windows user account can access `CurrentUser` DPAPI and forge approvals.
