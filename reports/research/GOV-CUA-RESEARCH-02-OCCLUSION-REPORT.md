# GOV-CUA-RESEARCH-02 — Background UI Automation & Window Occlusion Verification Report

**Task ID:** `GOV-CUA-RESEARCH-02`  
**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**Date:** `2026-12-17`  
**Baseline Commit:** `d61f1e68a50a514d10a76e20d45da6146e4f4607`  
**Executor:** Antigravity Desktop Agent  
**Target:** Existing CUA Driver Prototype (`cua-driver 0.76.7`, MIT License)  
**Application Under Test:** Governance V2 Desktop (`.NET 10` WPF, `GovernanceV2Desktop.exe`)  

---

## 1. Background UIA Test Report

All experiments were executed by [run-occlusion-experiment.mjs](../../implementation/v2/cua-prototype/scripts/run-occlusion-experiment.mjs) against `GovernanceV2Desktop.exe --data-dir <isolated-temp-dir>`, routed through [governance-cua-mcp-proxy.js](../../implementation/v2/cua-prototype/src/governance-cua-mcp-proxy.js) (`--mode restricted`, `--allow-process GovernanceV2Desktop`, `--allow-title-prefix "Governance V2"`).

To protect the Owner's active Opera GX session (`pid=29456`, `hwnd=198718`), all occlusion tests used **isolated Opera GX instances** (`--user-data-dir=<temp-profile> --no-first-run --start-maximized`) and terminated only the isolated Opera PIDs on exit.

### Phase B — Visible Baseline (`B01`)
- **Governance V2 Window:** `pid=12800`, `window_id=985414` (maximized/visible baseline), all `7/7` navigation modules detected (`Dashboard`, `Projects`, `Documents`, `Tasks / Kanban`, `Local Evidence`, `MCP Status`, `Activity`), representative `Projects` click verified (`CUA Demo Project`), returned to `Dashboard`.
- **Verdict:** `CONFIRMED`.

### Phase C — Maximized Static Opera Occlusion (`C01`–`C08`, Opera `pid=4560`, `hwnd=49153440`, `isMaximized=true`)

| ID | Capability / Check | Verdict | Evidence / Key Observation |
| :--- | :--- | :--- | :--- |
| `C01` | Window discovery (`list_windows`) | `CONFIRMED` | Discovered `GovernanceV2Desktop.exe` (`pid=12800`, `window_id=985414`) behind maximized Opera GX. |
| `C02` | UIA tree inspection (`get_window_state`) | `CONFIRMED` | Retrieved full WPF UIA tree (`7/7` navigation modules) while occluded; Opera stayed foreground (`4560 -> 4560`). |
| `C03` | Navigate all 7 modules via UIA `click` | `CONFIRMED` | `7/7` modules navigated and verified via post-click UIA state markers while occluded behind Opera. |
| `C04` | Per-window capture while occluded | `CONFIRMED` | Captured `Dashboard` (`C04a`, `231,152` B) and post-nav `Tasks / Kanban` (`C04b`, `129,494` B), both `1568x832` crisp Governance V2 pixels; SHA-256 changed after background nav. |
| `C05` | Whole-desktop capture (`get_desktop_state`) | `CONFIRMED` | Captured `1920x1080` desktop showing `OPERA STATIC OCCLUSION LAYER` (`C05`), proving Governance V2 is genuinely occluded on screen. |
| `C06` | Foreground preservation | `CONFIRMED` | Isolated Opera (`pid=4560`) remained foreground across every UIA and capture call. |
| `C07` | Physical cursor preservation | `CONFIRMED` | `GetCursorPos` remained unmoved across all 7 module navigations. |
| `C08` | Rendered UI verification boundary | `CONFIRMED` | UIA verifies semantic state; per-window `PrintWindow`/`WGC` verifies WPF surface pixels; whole-desktop capture sees foreground Opera only. |

---

## 2. Window Capture Comparison (`get_window_state`)

Inspection of upstream `libs/cua-driver/rust/crates/platform-windows/src/capture.rs` and `wgc.rs` (commit `2afa50dc61564ebc4ea2c7cdb273303c52044c7b`) shows `get_window_state` uses:
1. `PrintWindow(hwnd, dc, PW_RENDERFULLCONTENT)` (`0x2`) — renders GDI/WPF window contents directly from the window's surface even when occluded.
2. Fallback to `Windows.Graphics.Capture` (`WGC`, `Direct3D11CaptureFramePool`, hardware D3D11 -> WARP software) if `PrintWindow` returns mostly-black (e.g., DirectComposition/UWP), which also captures occluded non-minimized windows from DWM.
3. Final fallback to screen-region `BitBlt` (unoccluded only).

| Capture | State | Dimensions | Size (bytes) | SHA-256 | Visual Inspection Finding |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `B01-gov-visible-dashboard.png` | Visible Dashboard | `1568x832` | `233,192` | `746b722b...d1ae8a` | Crisp Governance V2 Dashboard |
| `C04a-gov-occluded-dashboard.png` | Static Opera occluded Dashboard | `1568x832` | `231,152` | `2b5f1d73...aaf5fc` | Crisp Governance V2 Dashboard (no Opera bleed-through) |
| `C04b-gov-occluded-tasks.png` | Static Opera occluded Tasks/Kanban | `1568x832` | `129,494` | `27c4628b...9e35ae` | Crisp Governance V2 Tasks/Kanban showing `CUA-DEMO-TASK-1` (`INBOX_PENDING_OWNER_APPROVAL`) |
| `D04a-gov-occluded-dashboard.png` | Video Opera occluded Dashboard | `1568x832` | `231,152` | `2b5f1d73...aaf5fc` | Bit-identical to `C04a` |
| `D04b-gov-occluded-tasks.png` | Video Opera occluded Tasks/Kanban | `1568x832` | `129,494` | `27c4628b...9e35ae` | Bit-identical to `C04b` |

**Result:** Per-window capture of `.NET 10` WPF (`GovernanceV2Desktop.exe`) **PASSES** under full maximized Opera occlusion (static and video playback): images are non-blank, non-stale, updated after background UIA clicks, and free of foreground Opera pixels. *(Note: minimized windows `IsIconic(hwnd)` have no DWM surface and cannot be captured by `WGC`.)*

---

## 3. Desktop Capture Comparison (`get_desktop_state`)

| Capture | Dimensions | Size (bytes) | SHA-256 | Visual Inspection Finding |
| :--- | :--- | :--- | :--- | :--- |
| `B02-desktop-visible.png` | `1920x1080` | `341,723` | `ec3d3353...4cdf71` | Shows Governance V2 visible on desktop |
| `C05-desktop-opera-foreground.png` | `1920x1080` | `1,620,461` | `cc9efc41...f043f9` | Shows maximized Opera GX (`OPERA STATIC OCCLUSION LAYER`) covering Governance V2 |
| `D05-desktop-opera-foreground.png` | `1920x1080` | `288,499` | `453cd3c6...06c189` | Shows maximized Opera GX playing `LIVE VIDEO FRAME 5437` covering Governance V2 |

Whole-desktop capture (`get_desktop_state`) strictly reflects the composited foreground display and **cannot** observe occluded Governance V2 windows or drive pixel-based desktop clicks onto occluded targets.

---

## 4. Foreground & Physical Cursor Preservation Evidence

- **Phase C (Static Opera):** `fgPidBefore == fgPidAfter == 4560` (`opera.exe`) across `C01`–`C08`.
- **Phase D (Video Opera):** `fgPidBefore == fgPidAfter == 9360` (`opera.exe`) across `D01`–`D08`.
- **Physical Cursor (`GetCursorPos`):** Remained stationary across every background UIA `click` and `get_window_state` call (`cursorPreservedAll: true`).
- **Owner's Active Opera GX:** Process `pid=29456` (`(388) Hoàng Tử Bệnh Não... - Opera`) remained running and undisturbed throughout and after the experiment.

---

## 5. Video Playback Scenario Results (`Phase D`)

- **Setup:** Isolated Opera GX (`pid=9360`, `hwnd=3017902`, `isMaximized=true`) playing a real HTML5 `<video autoplay muted>` stream fed by `canvas.captureStream(30)` at 30 fps (`GOV-CUA-VIDEO-OCCLUSION [PLAYING 640x360]`).
- **Results (`D01`–`D08`):** All 8 checks **`CONFIRMED`**. `D04a` and `D04b` produced bit-identical SHA-256 hashes to `C04a` and `C04b`, proving active GPU-composited HTML5 video playback in maximized foreground Opera GX did **not** corrupt, stall, or bleed into Governance V2's per-window `PrintWindow`/`WGC` capture or background UIA navigation.

---

## 6. Screenshots and Structured Logs

All artifacts are stored under [reports/research/evidence/gov-cua-research-02/](evidence/gov-cua-research-02/):
- Structured event log: [occlusion-log.jsonl](evidence/gov-cua-research-02/occlusion-log.jsonl)
- Proxy audit log: [proxy-audit.jsonl](evidence/gov-cua-research-02/proxy-audit.jsonl)
- Experiment summary: [experiment-summary.json](evidence/gov-cua-research-02/experiment-summary.json)
- Screenshots: `B01-gov-visible-dashboard.png`, `B02-desktop-visible.png`, `C04a-gov-occluded-dashboard.png`, `C04b-gov-occluded-tasks.png`, `C05-desktop-opera-foreground.png`, `D04a-gov-occluded-dashboard.png`, `D04b-gov-occluded-tasks.png`, `D05-desktop-opera-foreground.png`

---

## 7. Capability Matrix and Limitations

| Capability | Occluded Behind Maximized Opera (Static) | Occluded Behind Maximized Opera (Video) | Minimized (`IsIconic`) | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Window Discovery (`list_windows`)** | `CONFIRMED` | `CONFIRMED` | `CONFIRMED` (`is_on_screen: false`) | Enumerates HWND/PID regardless of z-order |
| **UIA Tree & Control State (`get_window_state`)** | `CONFIRMED` | `CONFIRMED` | UIA works; screenshot unavailable | `elements` / `tree_markdown` scoped to HWND |
| **UIA `click` (`element_token`)** | `CONFIRMED` | `CONFIRMED` | Not tested | Preserves foreground focus & physical cursor |
| **Per-Window Screenshot (`PrintWindow`/`WGC`)** | `CONFIRMED` (`1568x832`) | `CONFIRMED` (`1568x832`) | **Unsupported** | Minimized windows have no DWM surface |
| **Whole-Desktop Capture (`get_desktop_state`)** | Shows Opera only | Shows Opera only | Shows foreground only | Unsuitable for occluded window observation |
| **WPF `F5` / Pixel `drag`** | `background_unavailable` (upstream) | `background_unavailable` (upstream) | `background_unavailable` | Requires foreground focus |

---

## 8. Recommended Production Integration Architecture

1. **Always route CUA through `governance-cua-mcp-proxy.js` + `CUA_DRIVER_POLICY_FILE`** (default `readonly`; `restricted` for explicit test runs; `get_desktop_state` denied in `restricted` mode so agents never capture unrelated foreground apps like the Owner's browser).
2. **Use UIA `element_token` + HWND-scoped `get_window_state` screenshots** as the primary observation and interaction channel for Governance V2 Desktop, keeping the Owner's foreground window and physical mouse undisturbed.
3. **Never minimize Governance V2 during visual verification** (occluded behind maximized windows works; minimized windows lack DWM surfaces).
4. **Keep CUA decoupled from Governance Core (`implementation/v2/core/`) and `GovernanceV2Desktop.exe`**.

---

## 9. Recommendation

**Recommendation: `ADOPT WITH MODIFICATIONS`**

Background UIA automation **and** per-window `PrintWindow`/`WGC` capture of `GovernanceV2Desktop.exe` (`.NET 10` WPF) are empirically verified to work reliably while maximized Opera GX (both static and playing live `<video>`) holds foreground focus, with zero foreground stealing and zero physical cursor movement. Adoption remains conditioned on wrapping `cua-driver` behind `governance-cua-mcp-proxy.js` + `CUA_DRIVER_POLICY_FILE`, disabling default telemetry, excluding AGPL `cua-perception`, and keeping `get_desktop_state` disabled in restricted Governance-only profiles.
