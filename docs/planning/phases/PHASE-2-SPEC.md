# Phase 2 Specification — Provider Integration Layer & Runtime Adapters

**Status:** `PROPOSED — NOT AUTHORIZED`  
**Blocking Owner Decisions:** None (`ODD-02` resolved: Node.js / TypeScript Core Runtime)

## 1. Objective
Implement the provider-agnostic Provider Integration Layer (`5`) and concrete Agent Runtime Adapters (`6`) on the **Node.js / TypeScript Core Runtime** (`ODD-02`) supporting CLI-based agents, API-based model providers, MCP-compatible agents/services, and extensible custom adapters with capability discovery.

## 2. Scope
- `IProviderAdapter` contract, Capability Manifest schema, and Adapter Registry.
- Streaming turn execution (`TEXT_DELTA`, `TOOL_INTENT`, `USAGE`, `ERROR`, `TURN_COMPLETE`) + cancellation.
- Concrete reference adapters: CLI agent adapter, OpenAI/Anthropic-compatible API adapter, MCP client adapter.
- Untrusted provider output sanitizer and schema validator.

## 3. Dependencies
- Phase 0 (`2`, `9`, `16`, `18`, `20`).

## 4. Deliverables
- Provider Integration Layer (`5`) and Runtime Adapters (`6`).
- Adapter contract test harness and capability discovery matrix tests.

## 5. Acceptance Criteria
- Adding a new provider requires only an adapter module + manifest without modifying Core/UI.
- Missing capabilities (e.g., `nativeSessions=false`, `fileEdit=false`) are handled gracefully via Governance Core fallback.
- Cancelling a turn aborts HTTP streams or terminates supervised CLI processes cleanly.

## 6. Security Gates
- Provider outputs treated strictly as untrusted data; malformed/injection payloads cannot bypass Execution Gateway (`9`).
- API keys decrypted only in-memory inside adapter transport; stripped from child CLI environments unless explicitly scoped.

## 7. Test Strategy
- Mock/loopback HTTP SSE servers, fake CLI agent processes, capability mismatch tests, and malformed-output negative tests.

## 8. Exit Criteria
- 100% Phase 2 tests passing, Independent Architect Review `PASS`, and Owner Phase 2 acceptance.
