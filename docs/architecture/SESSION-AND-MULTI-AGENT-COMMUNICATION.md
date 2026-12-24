# Governance — Session, Nested Session & Multi-Agent Communication

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Components Covered:** `4. Session & Nested Session Management`, `14. Event Streaming & Message Routing`

---

## 1. Session Topology

Governance models all conversations and agent work as a **directed tree of persisted sessions**:
- **Root Session:** User ↔ Orchestrator primary conversation.
- **Nested Session:** Child session spawned by an Orchestrator for a specific `TaskAssignment` (e.g., Executor session), linked via `parentSessionId` and `rootSessionId`.
- **Forked / Branched Session:** Branch created from any historical turn (`forkedFromSessionId`, `forkedFromTurnId`) to explore alternatives without mutating the parent timeline.
- **Worktree / Group Organization:** Sessions can be grouped by project, feature group (`groupId`), or bound to an isolated Git worktree (`worktreeId`).
- **Independent Per-Chat Permission Mode (`ODD-04`):** Each chat/session persists its own `permissionMode` (`REVIEW` | `AUTO` | `TURBO`) and `permissionModeSource` (`INHERITED_DEFAULT` | `EXPLICIT_OVERRIDE`) initialized from the current Global Default (`Auto` on first install) at creation time. Changing Chat A never affects Chat B, changing Global Default never modifies existing chats, and an explicit action resets a chat back to Global Default inheritance.

---

## 2. Split View & Real Inter-Agent Communication

Split View is backed by **real persisted routing**, not simulated UI panels:
1. When Orchestrator emits a `TaskAssignment`, Event Router (`14`) persists an `AGENT_DELEGATION` envelope in the Orchestrator session AND creates/appends the corresponding `TASK_RECEIVED` turn in the Executor's nested session.
2. As Executor streams reasoning, tool intents, terminal output, and file edits, events are tagged with `{ rootSessionId, sessionId, correlationId, role, actorId }` and delivered simultaneously to:
   - The **Executor Split Pane** (full live transcript & tool activity).
   - The **Orchestrator Session** (concise live status badge + final `ExecutionReport` envelope).
3. Users can open any two sessions side by side (Orchestrator + Executor, Executor A + Executor B, or Parent + Forked Branch) and inspect live message flow.

---

## 3. Typed Event Envelope (`14`)

```json
{
  "eventId": "uuid",
  "seq": 1042,
  "timestampUtc": "2026-12-25T00:00:00.000Z",
  "correlationId": "uuid",
  "rootSessionId": "sess_root",
  "sessionId": "sess_exec_1",
  "role": "ORCHESTRATOR | EXECUTOR | SYSTEM | OWNER",
  "eventType": "MESSAGE_DELTA | DELEGATION_SENT | EXECUTION_REPORT | TOOL_STARTED | TOOL_FINISHED | TERMINAL_CHUNK | APPROVAL_REQUIRED | SESSION_STATE_CHANGED",
  "payload": {}
}
```

- **Ordering & Backpressure:** Per-session monotonic `seq` guarantees ordered rendering; high-frequency `TERMINAL_CHUNK` events are coalesced (`<= 30–60 Hz` UI batching) with bounded ring buffers so UI responsiveness never degrades.
