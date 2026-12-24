# Phase 5 Specification — Split View & Real-Time Multi-Agent Communication

**Status:** `PROPOSED — NOT AUTHORIZED`  
**Blocking Owner Decisions:** None

## 1. Objective
Deliver the Split View multi-session workspace (`1`) backed by real persisted `Orchestrator <-> Executor` message routing (`14`), live role activity indicators, and nested/forked session inspection.

## 2. Scope
- Side-by-side Split View supporting Orchestrator + Executor, Executor A + Executor B, or Parent + Forked Branch.
- Real-time rendering of `DELEGATION_SENT`, `TASK_RECEIVED`, live tool/terminal progress, and `EXECUTION_REPORT` envelopes.
- Session tree live status badges and clickable links between Orchestrator delegation cards and nested Executor panes.

## 3. Dependencies
- Phase 4 (`7`, `8`, `10`, `14`).

## 4. Deliverables
- Split View UI & synchronized Event Bus (`14`) routing.
- Real-time E2E Split View integration and UIA/GUI tests.

## 5. Acceptance Criteria
- Users can communicate with Orchestrator in the left pane while observing actual forwarded messages, live terminal/file activity, and Executor responses in the right pane.
- Opening nested or forked sessions displays complete persisted context and live updates.
- High-frequency streams do not stall UI responsiveness.

## 6. Security Gates
- Untrusted provider text rendered safely without script/control injection.
- Approval cards in Split View bind strictly to exact `assignmentId`/`correlationId`.

## 7. Test Strategy
- Event ordering (`seq`) tests, backpressure/coalescing tests, and end-to-end Split View UI verification.

## 8. Exit Criteria
- 100% Phase 5 tests passing, Independent Architect Review `PASS`, and Owner Phase 5 acceptance.
