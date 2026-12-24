# Phase 3 Specification — Desktop Application Shell, Workspace & Session Engine

**Status:** `PROPOSED — NOT AUTHORIZED`  
**Blocking Owner Decisions:** `ODD-01` (Desktop UI stack)

## 1. Objective
Build the greenfield Desktop Application (`1`) with direct launch, a clean chat-centric primary workspace, Settings-only provider/model/role/permission configuration, Session & Nested Session Management (`4`), File & Change Inspector (`15`), and Event Bus (`14`) UI binding.

## 2. Scope
- Direct-launch main window (zero login/account/billing screens, zero blocking startup scans).
- Chat-centric primary workspace with **no fixed provider/model selection cards** on the main chat screen.
- Settings UI for provider connections, model selection, role bindings, and permission policies.
- Session tree supporting root sessions, nested child sessions, forked/branched sessions, and worktree/project groups.
- File browser & diff/change inspector panel.

## 3. Dependencies
- Phase 0 (`2`, `3`, `15`, `18`, `19`) and Owner resolution of `ODD-01`.

## 4. Deliverables
- Desktop Application (`1`), Session Manager (`4`), Event Router (`14`).
- UI layout, session tree, Settings, and persistence integration tests.

## 5. Acceptance Criteria
- App launches directly into usable workspace shell asynchronously.
- Primary chat screen contains zero fixed provider/model selection cards.
- Users can create, nest, fork, switch, and archive sessions with full SQLite WAL persistence across restarts.
- File & change inspector displays workspace files and diffs accurately.

## 6. Security Gates
- UI never accesses DPAPI secrets directly or executes commands outside Execution Gateway (`9`).
- Settings masks secret inputs and writes only via Config & Secrets Manager (`18`).

## 7. Test Strategy
- Session tree/fork unit tests, SQLite persistence tests, and automated UIA/GUI layout verification.

## 8. Exit Criteria
- 100% Phase 3 tests passing, Independent Architect Review `PASS`, and Owner Phase 3 acceptance.
