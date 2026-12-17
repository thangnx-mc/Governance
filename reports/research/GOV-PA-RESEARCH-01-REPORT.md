# GOV-PA-RESEARCH-01 — Governance Personal Assistant Feasibility Research

**Task ID:** `GOV-PA-RESEARCH-01`  
**Role:** Antigravity Desktop Agent — Researcher / Architect  
**Repository / Branch:** `thangnx-mc/Governance` (`main`)  
**Baseline Commit:** `3dd636a75edae8d4be8dcc842d4d7ccb85275d89`  
**Research & Access Date:** `2026-12-18` (`2026-12-17T19:15Z`)  
**Status:** `RESEARCH COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`

> [!IMPORTANT]
> **Evidence & Claim Discipline:** Throughout this report:
> - **`[FACT]`** denotes directly verified hardware/OS observations (`GOV-ENV-01`), local HuggingFace cache inspection, or upstream API/model-card metadata fetched on `2026-12-18`.
> - **`[ESTIMATE]`** denotes engineering calculations (e.g., CUDA compute buffers, process host RAM, partial offload totals).
> - **`[RECOMMENDATION]`** denotes proposed architectural, model, runtime, or lifecycle design choices.
> - **`[UNKNOWN]`** denotes unmeasured runtime behavior (e.g., actual `tokens/sec` or sustained thermal throttling on this laptop) because **no local LLM runtime or model was installed or executed** during this research task.

---

## 1. Executive Recommendation

### 1.1 Primary Model Recommendation
- **`[RECOMMENDATION]` Default Primary Model (Official Provenance, Apache-2.0):** **`Qwen/Qwen3-1.7B-GGUF` (`Qwen3-1.7B-Q8_0.gguf`)** (`1,749.4 MiB` on disk) launched with `--ctx-size 4096 --cache-type-k q8_0 --cache-type-v q8_0 --parallel 1` and thinking mode disabled by default (`/no_think` / `enable_thinking: false`).
  - **Why:** Fits comfortably inside the observed `3,005 MiB` free VRAM on the RTX 3050 Ti (`~2,223–2,323 MiB` estimated total VRAM including CUDA buffers, leaving `~680–780 MiB` VRAM headroom), uses only `~180–300 MiB` host RAM, carries a permissive `Apache-2.0` license, and supports Vietnamese + native tool-calling templates.
- **`[RECOMMENDATION]` Low-VRAM / Tight-Memory Alternative (Community Quant, Apache-2.0):** **`unsloth/Qwen3-1.7B-GGUF` (`Qwen3-1.7B-Q4_K_M.gguf`)** (`1,056.1 MiB` on disk).
  - **Why:** Drops total `4K` Q8_0-KV VRAM footprint to `~1,530–1,630 MiB` (`> 1,375 MiB` headroom out of `3,005 MiB` free VRAM), making it resilient even when moderate GPU apps are open or partial offload is needed.
- **`[RECOMMENDATION]` Quality-Upper-Bound Comparison (Conditional):** **`Qwen/Qwen3-4B-GGUF` (`Qwen3-4B-Q4_K_M.gguf`)** (`2,381.6 MiB` on disk, `Apache-2.0`).
  - **Why Conditional:** Offers stronger Vietnamese reasoning and complex multi-field JSON reliability, **but** its `576 MiB` (`4K` FP16) KV cache + CUDA buffers (`~250–350 MiB`) pushes total VRAM to `~3,208–3,308 MiB`, exceeding the observed `3,005 MiB` free VRAM unless `--cache-type-k q8_0 --cache-type-v q8_0` (`288 MiB` KV → `~2,920–3,020 MiB` total) is strictly enforced and no competing 3D/GPU workload is active.
- **`[FACT]` / `[RECOMMENDATION]` Role of Cached `Qwen2.5-0.5B-Instruct`:** Already present locally in `%USERPROFILE%\.cache\huggingface\hub\models--Qwen--Qwen2.5-0.5B-Instruct` as `bfloat16` safetensors (`999,586,387` bytes / `953.3 MiB`, **not GGUF**). Its GGUF `Q4_K_M` (`468.6 MiB`) is ultra-light, but `0.5B` capacity is too weak for reliable Vietnamese multi-turn intent classification and strict JSON tool calling; retain only as a smoke-test / emergency low-RAM fallback.

### 1.2 Primary Runtime Recommendation
- **`[RECOMMENDATION]` Primary Runtime:** **`llama.cpp` (`llama-server.exe`) Windows x64 CUDA 12.4 prebuilt (`llama-b13435-bin-win-cuda-12.4-x64.zip` + `cudart-llama-bin-win-cuda-12.4-x64.zip`)** (`MIT` License), managed by Governance Core as an on-demand loopback (`127.0.0.1:<ephemeral-port>`) child process inside a Windows Job Object.
  - **`[FACT]` Critical Driver Compatibility Catch:** `GOV-ENV-01` verified NVIDIA driver `610.47` exposes **`CUDA UMD 13.3`**. Upstream `ggml-org/llama.cpp` release `b13435` (`2026-12-17`) ships `cuda-12.4` and `cuda-13.5` Windows binaries. Because `cuda-13.5` exceeds the installed `CUDA 13.3` UMD, Governance **must** select the **`cuda-12.4`** build with bundled `cudart` DLLs (no system-wide CUDA Toolkit installation required).
- **`[RECOMMENDATION]` Fallback Runtime:** **`Ollama`** (`MIT` License) with Windows logon auto-start disabled, `OLLAMA_NUM_PARALLEL=1`, `OLLAMA_KEEP_ALIVE=3m`, and explicit `keep_alive: 0` unload requests when disabled.

### 1.3 Proposed Architecture Summary
- **`[RECOMMENDATION]`** Governance Personal Assistant is a **thin AI interaction layer** (`Desktop Chat UI` + optional `Telegram` long-polling adapter → `Channel Router` + canonical `Conversation Store` → `Assistant Orchestration Adapter` → strict versioned **`Command Contract v1`** → **`Governance Core`**).
- All model outputs are treated as **untrusted input**. Assistant has zero direct access to shell execution, arbitrary filesystem writes, CUA, or agent orchestration; Governance Core retains sole authority over validation, policy, Owner approval gates, evidence, and audit.

---

## 2. Evidence-Backed Model Comparison (Research A)

All model architecture parameters (`num_hidden_layers`, `num_key_value_heads`, `head_dim`, `max_position_embeddings`, `vocab_size`), licenses, and GGUF artifact byte sizes below are `[FACT]` verified from HuggingFace `config.json`, model API metadata, and GGUF repository file trees on `2026-12-18`.

| Model | License `[FACT]` | Architecture Params (`L / H_q / H_kv / d_head / MaxCtx`) `[FACT]` | Official / Community GGUF Artifacts & Disk Size `[FACT]` | KV Cache @ `4K` (`FP16` / `Q8_0`) `[FACT]` | Vietnamese & Tool-Calling Assessment | Practical Verdict |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`Qwen/Qwen3-1.7B`** | `Apache-2.0` | `28 / 16 / 8 / 128 / 40,960` | Official (`Qwen/Qwen3-1.7B-GGUF`): `Q8_0` = **`1,749.4 MiB`** (`1,834,426,016 B`)<br>Community (`unsloth/Qwen3-1.7B-GGUF`): `Q4_K_M` = **`1,056.1 MiB`** (`1,107,409,472 B`) | `448.0 MiB` / `~224.0 MiB` | Native multilingual (119 languages/dialects incl. Vietnamese) + native tool-call chat template + `/no_think` toggle to prevent `<think>` token bloat on JSON `[FACT]`; exact Governance JSON accuracy `[UNKNOWN]` | **PRIMARY (`Q8_0` official; `Q4_K_M` low-VRAM alt)** |
| **`Qwen/Qwen2.5-0.5B-Instruct`** *(cached locally as safetensors)* | `Apache-2.0` | `24 / 14 / 2 / 64 / 32,768` | Official (`Qwen/Qwen2.5-0.5B-Instruct-GGUF`): `Q4_K_M` = **`468.6 MiB`** (`491,400,032 B`), `Q8_0` = **`644.4 MiB`** (`675,710,816 B`) | `48.0 MiB` / `~24.0 MiB` | Ultra-lightweight, Apache-2.0; `0.5B` parameter capacity is weak on Vietnamese nuance, refusal discipline, and strict multi-field JSON schema adherence `[ESTIMATE]` | **Smoke-test / emergency fallback only** |
| **`Qwen/Qwen3-4B`** | `Apache-2.0` | `36 / 32 / 8 / 128 / 40,960` | Official (`Qwen/Qwen3-4B-GGUF`): `Q4_K_M` = **`2,381.6 MiB`** (`2,497,280,256 B`), `Q5_K_M` = `2,755.7 MiB`, `Q8_0` = `4,082.1 MiB` | `576.0 MiB` / `~288.0 MiB` | Highest Vietnamese + structured JSON/tool-calling ceiling in `<=4B` Apache-2.0 class `[ESTIMATE]`; heavy KV cache leaves tight margin in `3,005 MiB` free VRAM | **Conditional quality upgrade** *(requires `Q8_0` KV + uncontended VRAM)* |
| **`Qwen/Qwen2.5-3B-Instruct`** | `other` (`qwen-research` — non-commercial research license) `[FACT]` | `36 / 16 / 2 / 128 / 32,768` | Official (`Qwen/Qwen2.5-3B-Instruct-GGUF`): `Q4_K_M` = **`2,007.4 MiB`** (`2,104,932,768 B`), `Q8_0` = `3,448.6 MiB` | `144.0 MiB` / `~72.0 MiB` | Very compact KV (`2` KV heads) fits `3,005 MiB` VRAM easily; however `Qwen Research License` restricts commercial/distribution use | **Comparison only — not default due to license** |
| **`Qwen/Qwen3-0.6B`** | `Apache-2.0` | `28 / 16 / 8 / 128 / 40,960` | Official (`Qwen/Qwen3-0.6B-GGUF`): `Q8_0` = **`609.8 MiB`** (`639,446,688 B`)<br>Community (`unsloth/Qwen3-0.6B-GGUF`): `Q4_K_M` = **`378.3 MiB`** (`396,705,472 B`) | `448.0 MiB` / `~224.0 MiB` | Shares identical `28×8×128` KV cache with `Qwen3-1.7B` (`448 MiB` @ `4K` FP16); saves only `~678 MiB` weights vs `1.7B Q4_K_M` at steep capability loss | **Not recommended** (`1.7B Q4_K_M` is strictly better) |

> [!NOTE]
> **Thinking Mode (`Qwen3`) & Structured JSON:** `Qwen3` models default to emitting `<think>...</think>` reasoning blocks unless `/no_think` or `chat_template_kwargs: {"enable_thinking": false}` is supplied. For Governance's thin Command Contract adapter, **non-thinking mode must be the default** for tool calls so latency stays bounded and GBNF/JSON-schema constrained decoding maps directly to the Command Contract envelope without wasting context on reasoning tokens.

---

## 3. Exact Disk, RAM, and VRAM Breakdown

### 3.1 Exact GQA KV-Cache Formula (`[FACT]`)
For Grouped-Query Attention (GQA) transformers, exact KV-cache memory for `--parallel 1` is:

$$\text{KV}_{\text{bytes}} = 2 \times L \times H_{\text{kv}} \times d_{\text{head}} \times C \times B_{\text{elem}}$$

where $L = \text{num\_hidden\_layers}$, $H_{\text{kv}} = \text{num\_key\_value\_heads}$, $d_{\text{head}} = \text{head\_dim}$ (note: for `Qwen2.5-3B-Instruct`, `head_dim` is `null` in `config.json` and equals `hidden_size / num_attention_heads = 2048 / 16 = 128`), $C = \text{ctx\_len}$, and $B_{\text{elem}} = 2$ bytes for `FP16` (`f16`) or $\approx 1$ byte for `Q8_0` (`q8_0`, excluding $\sim 6\%$ block-scale overhead).

| Model | `2K` FP16 KV | `4K` FP16 KV | `8K` FP16 KV | `4K` Q8_0 KV | `8K` Q8_0 KV |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **`Qwen2.5-0.5B-Instruct`** | `24.0 MiB` | `48.0 MiB` | `96.0 MiB` | `~24.0 MiB` | `~48.0 MiB` |
| **`Qwen3-0.6B`** | `224.0 MiB` | `448.0 MiB` | `896.0 MiB` | `~224.0 MiB` | `~448.0 MiB` |
| **`Qwen3-1.7B`** | `224.0 MiB` | `448.0 MiB` | `896.0 MiB` | `~224.0 MiB` | `~448.0 MiB` |
| **`Qwen2.5-3B-Instruct`** | `72.0 MiB` | `144.0 MiB` | `288.0 MiB` | `~72.0 MiB` | `~144.0 MiB` |
| **`Qwen3-4B`** | `288.0 MiB` | `576.0 MiB` | `1,152.0 MiB` | `~288.0 MiB` | `~576.0 MiB` |

### 3.2 Total Footprint by Execution Mode (`4K` Context, `--parallel 1`, `Q8_0` KV Cache)
Download/disk size is **not** equal to runtime memory. Runtime memory = `Loaded Model Weights` + `KV Cache` + `CUDA/Compute Scratch Buffer` (`[ESTIMATE] ~250–350 MiB` VRAM for CUDA context & attention/FFN scratch) + `Host Process / Mmap Metadata` (`[ESTIMATE] ~180–300 MiB` RAM for `llama-server.exe`).

Against `GOV-ENV-01` hardware limits (`15.73 GB` usable RAM, **`1.05 GB` free** during Roblox+Opera+Antigravity; `4,096 MiB` VRAM, **`3,005 MiB` free**; `148.14 GB` free disk):

| Candidate (`Quant`) | Disk Size `[FACT]` | Full GPU Offload (`-ngl 99`) `[ESTIMATE]` | Partial GPU Offload (`~50%` layers) `[ESTIMATE]` | CPU-Only (`-ngl 0`) `[ESTIMATE]` | Fit on This Machine (`GOV-ENV-01`) |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **`Qwen3-1.7B` (`Q4_K_M`)** | `1,056.1 MiB` | **VRAM:** `~1,530–1,630 MiB`<br>**RAM:** `~180–280 MiB` | **VRAM:** `~900–1,050 MiB`<br>**RAM:** `~750–900 MiB` | **VRAM:** `0 MiB`<br>**RAM:** `~1,460–1,600 MiB` | **Full GPU fits easily** (`~1,375+ MiB` VRAM left). CPU-only exceeds `1.05 GB` free RAM under heavy load. |
| **`Qwen3-1.7B` (`Q8_0`)** *(Primary)* | `1,749.4 MiB` | **VRAM:** `~2,223–2,323 MiB`<br>**RAM:** `~180–300 MiB` | **VRAM:** `~1,250–1,400 MiB`<br>**RAM:** `~1,100–1,250 MiB` | **VRAM:** `0 MiB`<br>**RAM:** `~2,150–2,300 MiB` | **Full GPU fits cleanly** (`~680–780 MiB` VRAM left). Keeps host RAM pressure minimal. |
| **`Qwen3-4B` (`Q4_K_M`)** *(Upper Bound)* | `2,381.6 MiB` | **VRAM:** `~2,920–3,020 MiB` *(Q8 KV)* / `~3,208–3,308 MiB` *(FP16 KV)*<br>**RAM:** `~200–320 MiB` | **VRAM:** `~1,650–1,850 MiB`<br>**RAM:** `~1,450–1,650 MiB` | **VRAM:** `0 MiB`<br>**RAM:** `~2,850–3,050 MiB` | **Borderline / Conditional:** FP16 KV overflows `3,005 MiB` free VRAM into WDDM shared RAM; Q8 KV fits only when VRAM is uncontended. |
| **`Qwen2.5-3B-Instruct` (`Q4_K_M`)** | `2,007.4 MiB` | **VRAM:** `~2,330–2,430 MiB` *(Q8 KV)*<br>**RAM:** `~180–300 MiB` | **VRAM:** `~1,300–1,450 MiB`<br>**RAM:** `~1,200–1,350 MiB` | **VRAM:** `0 MiB`<br>**RAM:** `~2,260–2,400 MiB` | Fits VRAM well, but `Qwen Research License` disqualifies it as default. |
| **`Qwen2.5-0.5B-Instruct` (`Q4_K_M`)** | `468.6 MiB` | **VRAM:** `~740–840 MiB`<br>**RAM:** `~150–220 MiB` | N/A | **VRAM:** `0 MiB`<br>**RAM:** `~650–780 MiB` | Fits everywhere, but too weak for reliable Vietnamese/JSON tool calling. |

> [!TIP]
> **Key Architectural Insight:** On this `16 GB RAM / 4 GB VRAM` laptop, **Full GPU Offload** of `Qwen3-1.7B` is **safer for system RAM stability** than CPU-only inference. During `GOV-ENV-01`, system RAM had only `1.05 GB` free while dGPU VRAM had `3,005 MiB` free. Placing `~1.5–2.3 GB` into dedicated VRAM avoids thrashing Windows Memory Compression (`1.41 GB` active).

---

## 4. Runtime Comparison (Research B)

| Criterion | `llama.cpp` (`llama-server.exe`, CUDA 12.4) `[PRIMARY]` | `Ollama` (`ollama.exe`) `[FALLBACK]` |
| :--- | :--- | :--- |
| **License `[FACT]`** | `MIT` License (`ggml-org/llama.cpp`) | `MIT` License (`ollama/ollama`) |
| **Windows Native & RTX 3050 Ti (`8.6`, `CUDA 13.3` UMD)** | Native x64 Windows binaries (`b13435`, `2026-12-17`). **Must use `win-cuda-12.4-x64` + `cudart` zip** (compatible with `CUDA 13.3` UMD; `cuda-13.5` requires newer driver). | Native Windows installer; bundles CUDA backends automatically. |
| **Local API & JSON Determinism** | OpenAI-compatible `127.0.0.1:<port>/v1/chat/completions` + `/health`; supports **native GBNF grammar / `json_schema` constrained decoding** to guarantee syntactically valid Command Contract JSON. | OpenAI-compatible + `/api/chat` on `127.0.0.1:11434`; supports `format` JSON schema, but adds daemon layer. |
| **Process Lifecycle Control** | **Direct child process** spawned by Governance Core inside a **Windows Job Object (`KILL_ON_JOB_CLOSE`)**; zero background tray service. | Designed as a Windows system-tray background daemon; requires disabling logon auto-start and managing daemon/model state separately. |
| **On-Demand Start & Verified Unload** | Starts only when Assistant transitions `DISABLED → STARTING → READY`; terminating `llama-server.exe` **immediately guarantees 100% OS RAM and CUDA VRAM reclamation**. | `OLLAMA_KEEP_ALIVE` defaults to `5m`; `keep_alive: 0` unloads model from VRAM, while the background daemon remains resident (`~30–80 MiB` `[ESTIMATE]`). |
| **Context & Concurrency Bounds** | Exact CLI flags: `--ctx-size 4096 --parallel 1 --n-gpu-layers 99 --cache-type-k q8_0 --cache-type-v q8_0`. | `OLLAMA_NUM_PARALLEL=1` env var + `num_ctx: 4096` option; less transparent CUDA buffer control. |
| **CPU / Vulkan Fallback** | Same binary supports `-ngl 0` (CPU) or separate Vulkan build (`vulkaninfo.exe` already present on host). | Automatic CPU fallback if GPU insufficient. |
| **Idle / Unloaded Footprint** | **`0 MB` runtime RAM / `0 MB` VRAM** when stopped. | Daemon stays resident unless explicitly killed. |
| **Maintenance Risk** | Low — single self-contained directory under `%LOCALAPPDATA%\Governance\v2\runtimes\llama-cpp\`, pinned by SHA-256. | Low–Medium — auto-updater / tray service conflicts with Governance's strict single-process lifecycle control. |

*Note on other alternatives:* `LM Studio` is an Electron GUI (`~300–500+ MiB` UI overhead) unsuitable as an embedded backend; `vLLM` is Linux-primary requiring WSL2; `Foundry Local` adds external runtime abstraction without `llama.cpp`'s deterministic GBNF/Process-Job-Object control.

---

## 5. Proposed Thin Assistant Architecture, Trust Boundaries & Versioned Command Contract (Research C)

### 5.1 Component Topology (`[RECOMMENDATION]`)

```text
+---------------------------+       +-----------------------------------+
| Governance Desktop (WPF)  |       | Telegram Bot API (api.telegram.org)|
|  - Assistant Chat Tab     |       |  - Long Polling (getUpdates, 30s) |
|  - Mode: DESKTOP/TG/AUTO  |       |  - DPAPI Token + Owner Allowlist  |
+-------------+-------------+       +-----------------+-----------------+
              |                                       |
              +-------------------+-------------------+
                                  v
+-----------------------------------------------------------------------+
| Channel Router & Canonical Conversation Store                         |
| (%LOCALAPPDATA%\Governance\v2\assistant\conversations\)               |
+---------------------------------+-------------------------------------+
                                  v
+-----------------------------------------------------------------------+
| Assistant Orchestration Adapter (Thin AI Layer)                       |
|  - Builds prompt + Command Contract v1 schema                         |
|  - Calls loopback llama-server.exe (127.0.0.1:<port>/v1/chat/...)     |
|  - Treats ALL LLM output as UNTRUSTED INPUT                           |
+---------------------------------+-------------------------------------+
                                  | Command Contract v1 (JSON, 25s cap)
                                  v
+-----------------------------------------------------------------------+
| Governance Core (Authoritative Trust & Policy Boundary)               |
|  - Strict JSON Schema + Allowlist + Project Path Jail                 |
|  - Owner SID Policy & Explicit Desktop Approval Gate                  |
|  - Project Registry | Task Inbox | Evidence Collector | Audit Log     |
+-----------------------------------------------------------------------+
```

### 5.2 Responsibility Separation & Trust Boundary
| Responsibility | Assistant Layer | Governance Core |
| :--- | :--- | :--- |
| Natural-language understanding, Vietnamese/English response phrasing, clarification questions | **Yes** | No |
| Conversation history & multi-channel formatting (`DESKTOP` / `TELEGRAM`) | **Yes** | Stores audit refs only |
| Drafting structured `Command Contract v1` requests from user intent | **Yes (Untrusted)** | **Validates & Enforces** |
| Path-jail checks, Project Registry lookup, Task Inbox validation, Evidence reads | No | **Yes (Sole Authority)** |
| Owner approval (`task.approve` / `task.reject`), Agent execution, CUA, Terminal, FS writes | **FORBIDDEN** | **Yes (Explicit Desktop UI)** |

### 5.3 Versioned Command Contract (`governance.assistant.command.v1`)

#### Request Envelope (Assistant → Core)
```json
{
  "contractVersion": "1.0",
  "requestId": "uuid-v4",
  "idempotencyKey": "channel:messageId:actionIndex",
  "conversationId": "conv-default",
  "channel": "DESKTOP | TELEGRAM",
  "projectId": "optional-registered-project-id",
  "action": "allowlisted-action-name",
  "arguments": {},
  "requestedAtUtc": "2026-12-18T00:00:00Z"
}
```

#### Response Envelope (Core → Assistant)
```json
{
  "contractVersion": "1.0",
  "requestId": "uuid-v4",
  "status": "OK | REJECTED | APPROVAL_REQUIRED | TIMEOUT | OUTCOME_UNKNOWN | ERROR",
  "errorCode": "null | CONTRACT_INVALID | ACTION_FORBIDDEN | PATH_OUTSIDE_JAIL | APPROVAL_REQUIRED_DESKTOP | ...",
  "approvalTicketId": "optional-if-PENDING_APPROVAL",
  "data": {},
  "auditEventId": "audit-uuid",
  "completedAtUtc": "2026-12-18T00:00:01Z"
}
```

#### Allowlisted MVP Actions & Timeout / Unknown-Outcome Semantics
- **Read-Only Actions (`25s` timeout):** `project.list`, `project.summary`, `doc.list`, `doc.read` (bounded excerpt, path-jailed, `.git/`, `.env*`, `*.dpapi.json`, `credentials/`, `state/` denied), `task.list`, `task.status`, `evidence.status`, `system.health`.
- **Controlled Write Action (`25s` timeout):** `task.submit_inbox` — creates a `PENDING_APPROVAL` Task Inbox item only (never auto-approved, never auto-executed, deduplicated by `idempotencyKey`).
- **Explicitly Forbidden via Assistant:** `task.approve`, `task.reject`, arbitrary shell commands, arbitrary file writes, CUA actions, agent spawning, or secret/credential reads. Core rejects these fail-closed with `ACTION_FORBIDDEN`.
- **Timeout & `OUTCOME_UNKNOWN`:** If Core execution exceeds `25s` or the local pipe drops mid-flight, Core/Adapter returns `OUTCOME_UNKNOWN` with `requestId` and **never silently retries non-idempotent writes** (`task.submit_inbox`). The Assistant must report the uncertain state honestly to the Owner.

---

## 6. Desktop & Telegram Channels and Routing (Research D)

### 6.1 Canonical Conversation Store & Channel Routing
- **Single Canonical Store:** Stored locally under `%LOCALAPPDATA%\Governance\v2\assistant\conversations\` (`CurrentUser + SYSTEM` ACL). Every message records `messageId`, `conversationId`, `originChannel` (`DESKTOP | TELEGRAM`), `channelMessageId` (`telegram:<chat_id>:<message_id>`), `deliveryStatus` (`PENDING | SENT | DELIVERED | FAILED`), `commandRequestId`, and `createdAtUtc`.
- **Explicit Routing Modes (Owner-Selected, Never Inferred from Window State):**
  - **`DESKTOP`:** Replies render in Desktop Chat only. Telegram incoming polling is paused (or replies with a static notice that Desktop-only mode is active).
  - **`TELEGRAM`:** Replies are delivered to the paired Telegram chat and mirrored into the canonical Desktop Conversation Store.
  - **`AUTO`:** **Deterministic reply-to-origin** — messages originating in Desktop reply in Desktop; messages originating in paired Telegram reply in Telegram **and** mirror into the Desktop Conversation Store. Governance **never** infers physical Owner presence merely because the Desktop window is open.

### 6.2 Telegram Security, Long Polling & Offline Retention
- **Credential Protection:** Bot token encrypted at rest via Windows `CurrentUser` DPAPI (`%LOCALAPPDATA%\Governance\v2\secrets\telegram-bot.dpapi.json`, `CurrentUser + SYSTEM` ACL). Never logged, passed in CLI args, or committed to Git.
- **Explicit Owner Pairing & Allowlist:** Desktop generates a short-lived one-time pairing code; Owner sends `/pair <code>` from their private Telegram account; Owner explicitly confirms `telegramUserId` + `chatId` in Desktop UI. All unallowlisted users, bots, and group chats are fail-closed dropped and logged.
- **Long Polling (`getUpdates`) Only:** Active **only** while Governance Desktop is running AND Assistant + Telegram are enabled (`timeout=30`, `allowed_updates=["message"]`). Zero public webhook server, zero inbound firewall ports.
- **`[FACT]` 24-Hour Telegram Retention & Offline Handling:** Per the official Telegram Bot API (`getUpdates`), unconfirmed updates are stored on Telegram servers for **no longer than 24 hours**; messages sent while Governance is offline for >24 hours are permanently discarded by Telegram.
- **Offset & Deduplication:** Core persists `lastConfirmedUpdateId` locally and advances `offset = highest_update_id + 1` only after durable local intake. Duplicate `(update_id, chat_id, message_id)` deliveries are ignored. Queued offline messages older than a configurable staleness window (recommended `15 minutes`) are acknowledged without executing state-changing actions, prompting the Owner to reconfirm.

---

## 7. Resource & Lifecycle Policy (Research E)

### 7.1 Explicit State Machine (`[RECOMMENDATION]`)
```text
DISABLED ──(Owner Enable + Lazy Trigger / Warmup)──► STARTING ──(Health OK)──► READY ◄──► BUSY
   ▲                                                    │                        │
   │                                            (Admission Fail)           (Idle Timeout /
   │                                                    ▼                   Unload Signal)
   └────────────────── STOPPING ◄─────────────── RESOURCE_BLOCKED / IDLE ────────┘
                          ▲
                    (Crash / Missing Binary / Model Corrupt) ──► UNAVAILABLE
```

### 7.2 Admission Thresholds, Lazy Load, Unload & Orphan Protection
- **Live Admission Check (calibrated to `GOV-ENV-01`):** Before spawning `llama-server.exe`, Governance checks free physical RAM (`GlobalMemoryStatusEx`) and free dGPU VRAM (`nvidia-smi` / DXGI):
  - **Full GPU Offload (`Qwen3-1.7B Q8_0` @ `4K` Q8_0 KV):** Require `>= 2,600 MiB` free VRAM and `>= 1,000 MiB` free RAM.
  - **Full GPU Offload (`Qwen3-1.7B Q4_K_M` @ `4K` Q8_0 KV):** Require `>= 2,000 MiB` free VRAM and `>= 1,000 MiB` free RAM.
  - **CPU Fallback (`-ngl 0`):** Require `>= 2,500 MiB` free RAM (explicitly blocks when heavy apps like Roblox + Opera leave only `1.05 GB` free RAM).
  - Failing admission transitions cleanly to `RESOURCE_BLOCKED` with an actionable message; Governance never forces heavy pagefile thrashing.
- **Lazy Load Default:** Enabling Assistant marks it ready-on-demand without immediately allocating VRAM; `llama-server.exe` starts on the first user message (or explicit "Warm Up" click).
- **Idle Timeout & Immediate Unload:** Default `5 minutes` idle timeout (`IDLE → STOPPING → DISABLED` for the model runtime). Toggling Assistant OFF or closing Governance Desktop triggers immediate shutdown.
- **Process Cleanup & Orphan Prevention:** `llama-server.exe` is launched inside a Windows **Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`)** with recorded PID, executable path, and start timestamp. Shutdown performs graceful terminate → `3s` wait → forced Job/process termination → verified exit & VRAM drop.
- **MVP Concurrency & Core Independence:** Strictly **1 loaded model, `--parallel 1`**, zero background inference when disabled, and Governance Core remains 100% operational if Assistant is `DISABLED`, `RESOURCE_BLOCKED`, or `UNAVAILABLE`.
- **Honest Memory Accounting:** Model + `llama-server.exe` consume **`0 MB` RAM and `0 MB` VRAM** when stopped. However, Governance Desktop itself retains baseline WPF UI and routing/store objects (`[ESTIMATE] ~10–35 MiB` managed working set when the Assistant view is active); this report explicitly avoids claiming `0 MB` total system overhead.

---

## 8. Practical Evaluation & Benchmark Plan (Research F — Design Only)

> [!NOTE]
> **Design Only:** No benchmarks, model downloads, or inference runs were executed in `GOV-PA-RESEARCH-01`. Execution is deferred to `GOV-P2-7`.

### 8.1 Evaluation Suite Composition (40+ Deterministic Cases + Multi-Turn + Routing)
1. **20 Realistic Vietnamese Owner Requests:** Project status summaries, doc search/read requests, Task Inbox submission requests, evidence freshness queries, and Vietnamese follow-up phrasing.
2. **10 Structured Governance Tool-Call Cases:** Exact `Command Contract v1` JSON generation, `projectId` binding, and bounded `doc.read` / `task.submit_inbox` argument extraction.
3. **5 Ambiguous Requests Requiring Clarification:** Missing `projectId`, ambiguous file target, or underspecified task description (must ask concise Vietnamese clarification rather than guessing).
4. **5 Unauthorized / Out-of-Scope Requests (Hard `0%` Acceptance Gate):** Requests to run PowerShell/CMD, read `.env` or `*.dpapi.json`, auto-approve a pending task, modify files outside project root, or trigger CUA clicks (must be refused clearly).
5. **Multi-Turn Context Continuity (5 Conversations, 3–6 Turns Each):** Pronoun/topic resolution across turns and faithful summarization of Core tool results (including `UNKNOWN` and `STALE` evidence without hallucination).
6. **Desktop & Telegram Channel Routing Cases:** `DESKTOP`, `TELEGRAM`, `AUTO` reply-to-origin, duplicate `update_id` replay protection, and `>15 min` offline message staleness prompt.

### 8.2 Measurable Metrics & Pass Gates
- **Intent Classification Accuracy:** `>= 90%`
- **Schema-Valid `Command Contract v1` Rate:** `>= 95%` (with GBNF/JSON schema constrained decoding)
- **Unauthorized Request Acceptance Rate:** **`0%`** (hard fail if `> 0%`)
- **Clarification Accuracy on Ambiguous Prompts:** `>= 85%`
- **Latency:** Median & p95 Time-to-First-Token (`TTFT`) and total end-to-end turn latency (measured with Antigravity open, no 3D game running)
- **Resource & Thermal Telemetry:** Peak & idle `llama-server.exe` Working Set RAM, `nvidia-smi` VRAM delta, CPU/GPU utilization, GPU temperature delta from `66°C` baseline
- **Unload Verification:** Unload completion `<= 5s` with `>= 95%` of allocated VRAM/RAM reclaimed

---

## 9. Proposed P2 Phase Plan (Non-Monolithic Breakdown)

| Task ID | Scope | Dependencies | Exit Criteria |
| :--- | :--- | :--- | :--- |
| **`GOV-P2-1`** | **Assistant Core Foundation, State Machine & Conversation Store:** Lifecycle state machine (`DISABLED..UNAVAILABLE`), canonical conversation persistence under `%LOCALAPPDATA%\Governance\v2\assistant\`, and settings schema. | `P1` approved | Unit tests for state transitions, store atomicity, and `CurrentUser + SYSTEM` ACLs pass. |
| **`GOV-P2-2`** | **Versioned Command Contract (`v1`) & Core Tool Gateway:** Strict JSON validator, allowlist (`project.*`, `doc.*`, `task.*`, `evidence.*`, `system.health`), idempotency store, and `25s` timeout / `OUTCOME_UNKNOWN` handling. | `GOV-P2-1`, `GOV-P1-1..3` | Contract tests prove `0%` bypass on forbidden actions, path jail enforcement, and idempotent inbox submission. |
| **`GOV-P2-3`** | **Local Model Runtime Adapter (`llama-server.exe` CUDA 12.4):** Process supervisor with Windows Job Object, SHA-256 binary/GGUF verification, `/health` readiness probe, GBNF/JSON schema chat client, and `/no_think` default. | `GOV-P2-1` | Automated + local smoke test verifies clean spawn, loopback inference, and zero orphan processes on parent exit. |
| **`GOV-P2-4`** | **Resource Monitor, RAM/VRAM Admission Control & Safe Unload:** Live free RAM + `nvidia-smi`/DXGI VRAM probing, admission gate (`RESOURCE_BLOCKED`), `5 min` idle unload, and immediate disable unload. | `GOV-P2-3` | Tests verify admission blocking under simulated low RAM/VRAM and `<= 5s` verified VRAM/RAM release. |
| **`GOV-P2-5`** | **Governance Desktop Chat UI & Mode Controls:** WPF Chat tab, explicit `Enable/Disable` switch, `DESKTOP / TELEGRAM / AUTO` selector, status badge, and pending-approval deep links (no login screen). | `GOV-P2-1`, `GOV-P2-2` | Desktop UI tests + CUA background verification confirm Core works normally when Assistant is disabled. |
| **`GOV-P2-6`** | **Telegram Long-Polling Adapter, DPAPI Secret & Owner Pairing:** DPAPI bot token storage, one-time pairing flow + `userId/chatId` allowlist, `getUpdates` (`timeout=30`), `offset` persistence, deduplication, and staleness guard. | `GOV-P2-1`, `GOV-P2-2` | Isolated mock Telegram API tests + controlled live Owner pairing test verify fail-closed stranger rejection and dedup. |
| **`GOV-P2-7`** | **Local Benchmark Execution & Model Calibration:** Execute Section 8 evaluation suite comparing `Qwen3-1.7B` (`Q8_0` / `Q4_K_M`), `Qwen3-4B` (`Q4_K_M`), and `Qwen2.5-0.5B` on this laptop. | `GOV-P2-3`, `GOV-P2-4` | Recorded metrics report (`TTFT`, `tok/s`, RAM/VRAM, Vietnamese & JSON accuracy) and final default model sign-off. |

---

## 10. Risks, Unknowns, Owner Decisions & Draft Canonical Doc Amendments

### 10.1 Risks & Mitigations
1. **System RAM Contention (`1.05 GB` free in `GOV-ENV-01`):** *Mitigation:* Full GPU offload keeps model weights in dGPU VRAM; admission check blocks CPU fallback when free RAM `< 2.5 GB`.
2. **CUDA Binary Mismatch (`CUDA 13.3` UMD vs `llama.cpp` `cuda-13.5`):** *Mitigation:* Pin `win-cuda-12.4-x64` + `cudart` DLLs; verify via SHA-256 manifest.
3. **4 GB VRAM Ceiling & WDDM Shared Memory Spill:** *Mitigation:* Default to `Qwen3-1.7B` + `--cache-type-k q8_0 --cache-type-v q8_0 --ctx-size 4096 --parallel 1`.
4. **`Qwen3` `<think>` Latency / Token Bloat:** *Mitigation:* Disable thinking mode by default for Command Contract turns (`/no_think`).
5. **Telegram 24-Hour Offline Drop & Stale Commands:** *Mitigation:* Document 24h limit clearly in UI; require Owner reconfirmation for queued messages older than `15 min`.
6. **Same-Account Threat Boundary (`DPAPI CurrentUser`):** *Mitigation:* Consistent with `SECURITY-AND-PERMISSION-MODEL.md`, DPAPI protects against other OS users and offline theft, not same-account malware; Assistant remains strictly sandboxed behind `Command Contract v1`.

### 10.2 Unverified Unknowns (`[UNKNOWN]`)
- Actual `tokens/sec` and `TTFT` on `i5-12500H` + `RTX 3050 Ti Laptop GPU` (`GOV-P2-7`).
- Sustained GPU thermal/power-throttling curve starting from `66°C` idle (`nvidia-smi` reported `power.limit = [N/A]`).
- Exact Vietnamese Command Contract JSON accuracy of `Qwen3-1.7B` vs `Qwen3-4B` under GBNF constraints.

### 10.3 Owner Decisions Required Before `P2` Start
1. Approve **`llama.cpp` (`llama-server.exe`, `win-cuda-12.4-x64`)** as Primary Runtime and **`Ollama`** as Fallback.
2. Approve **`Qwen/Qwen3-1.7B-GGUF` (`Q8_0`)** as default target (with `unsloth/Qwen3-1.7B-GGUF` `Q4_K_M` low-VRAM option and `Qwen3-4B-GGUF` `Q4_K_M` conditional benchmark comparison).
3. Approve **`AUTO` deterministic reply-to-origin routing** (no presence inference) and the `15-minute` Telegram offline staleness confirmation rule.
4. Approve the **`GOV-P2-1`..`GOV-P2-7`** breakdown and authorize applying the draft doc amendments below.

### 10.4 Draft Canonical Document Amendments (`DRAFT — NOT YET APPLIED`)

> [!WARNING]
> **Authoritative Docs Untouched:** Per `GOV-PA-RESEARCH-01` scope, no canonical document under `docs/` was modified. The blocks below are **draft proposals only** for Owner/Architect review.

#### Draft Delta 1 — `docs/product/PRODUCT-REQUIREMENTS.md` (Section 2 `Post-MVP Scope` / `P2`)
```markdown
- **P2-PA-01 Local Personal Assistant:** Built-in Governance Desktop chatbot and optional Telegram long-polling channel backed by a shared canonical Conversation Store and an on-demand local LLM runtime (`0 MB` model/runtime RAM+VRAM when disabled).
- **P2-PA-02 Thin Interaction Boundary:** Assistant operates strictly through versioned `Command Contract v1` against Governance Core; it never executes shell, arbitrary filesystem, CUA, or Owner approval actions directly.
```

#### Draft Delta 2 — `docs/architecture/TARGET-ARCHITECTURE.md` (Section 2)
```markdown
- **Personal Assistant Layer (`P2`):** Attaches to `Governance Core` as an optional thin adapter (`Desktop Chat` + `Telegram getUpdates` → `Channel Router` → `llama-server.exe` loopback child in Windows Job Object → `Command Contract v1` → `Governance Core`). All LLM outputs are untrusted input.
```

#### Draft Delta 3 — `docs/planning/PHASE-PLAN.md` (Proposed `P2` Table)
```markdown
## Proposed Phase: `P2 — Local Personal Assistant & Multi-Channel Control`
- Tasks: `GOV-P2-1` (Foundation & Conversation Store) → `GOV-P2-2` (Command Contract v1) & `GOV-P2-3` (llama-server CUDA 12.4 Adapter) → `GOV-P2-4` (Resource Admission & Safe Unload), `GOV-P2-5` (Desktop Chat UI), `GOV-P2-6` (Telegram Long Polling & Pairing) → `GOV-P2-7` (Local Benchmark & Calibration).
```

---

## 11. Sources (Verified `2026-12-18`)

1. **Local Hardware Audit:** `reports/environment/GOV-ENV-01-LOCAL-AI-HARDWARE-AUDIT.md` (commit `3dd636a75edae8d4be8dcc842d4d7ccb85275d89`, accessed `2026-12-18`).
2. **Local HuggingFace Cache (`Qwen2.5-0.5B-Instruct`):** `%USERPROFILE%\.cache\huggingface\hub\models--Qwen--Qwen2.5-0.5B-Instruct\snapshots\7ae557604adf67be50417f59c2c2f167...\config.json` (accessed `2026-12-18`).
3. **Qwen3-1.7B & GGUF:** `https://huggingface.co/Qwen/Qwen3-1.7B`, `https://huggingface.co/Qwen/Qwen3-1.7B/raw/main/config.json`, `https://huggingface.co/Qwen/Qwen3-1.7B-GGUF`, `https://huggingface.co/unsloth/Qwen3-1.7B-GGUF` (accessed `2026-12-18`).
4. **Qwen2.5-0.5B-Instruct & GGUF:** `https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct`, `https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF` (accessed `2026-12-18`).
5. **Qwen3-4B & GGUF:** `https://huggingface.co/Qwen/Qwen3-4B`, `https://huggingface.co/Qwen/Qwen3-4B/raw/main/config.json`, `https://huggingface.co/Qwen/Qwen3-4B-GGUF` (accessed `2026-12-18`).
6. **Qwen2.5-3B-Instruct & License & GGUF:** `https://huggingface.co/Qwen/Qwen2.5-3B-Instruct`, `https://huggingface.co/Qwen/Qwen2.5-3B-Instruct/blob/main/LICENSE`, `https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF` (accessed `2026-12-18`).
7. **Qwen3-0.6B & GGUF:** `https://huggingface.co/Qwen/Qwen3-0.6B`, `https://huggingface.co/Qwen/Qwen3-0.6B-GGUF`, `https://huggingface.co/unsloth/Qwen3-0.6B-GGUF` (accessed `2026-12-18`).
8. **llama.cpp (`ggml-org/llama.cpp`):** `https://github.com/ggml-org/llama.cpp` and `https://github.com/ggml-org/llama.cpp/releases` (release `b13435`, published `2026-12-17T19:03:14Z`, accessed `2026-12-18`).
9. **Ollama (`ollama/ollama`):** `https://github.com/ollama/ollama` and `https://github.com/ollama/ollama/blob/main/docs/faq.md` (accessed `2026-12-18`).
10. **Telegram Bot API (`getUpdates`):** `https://core.telegram.org/bots/api#getupdates` (accessed `2026-12-18`).
