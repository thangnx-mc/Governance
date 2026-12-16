# Frozen Legacy Implementation (`implementation/`)

**Status:** `FROZEN — DO NOT ADD NEW FEATURES`  
**Last Updated:** `2026-12-17`

All five components under `implementation/` belong to the pre-reset Governance v1 architecture:

- `implementation/broker/`
- `implementation/owner-console/`
- `implementation/desktop/`
- `implementation/extension-host/`
- `implementation/browser-extension/`

## Rules During Freeze
1. **Do NOT** continue `C2-R1`, Browser Extension, or Desktop Companion feature development here.
2. **Do NOT** delete these components; they remain required by the currently installed Desktop (`%LOCALAPPDATA%\Governance\Desktop`), running Broker PID `33704`, and rollback compatibility.
3. See [Legacy Architecture Map](../docs/reset/LEGACY-ARCHITECTURE-MAP.md) for frozen v1 entry points and test commands, and [Target Architecture](../docs/architecture/TARGET-ARCHITECTURE.md) for the new platform direction.
