# GOV-ENV-01 — Local AI Hardware & Runtime Readiness Audit

**Task ID:** `GOV-ENV-01`  
**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**Baseline Commit:** `04e0a5b2425920eb2f5aa2a571f8971ac2aa4cb6`  
**Collection Timestamp (UTC):** `2026-12-17T18:56:54.6832822Z` (`2026-12-18 01:56:54 +07:00`)  
**Executor:** Antigravity Desktop Agent (read-only inspection)  

---

## 1. Machine Hardware Inventory

| Subsystem | Observed Specification |
| :--- | :--- |
| **Operating System** | `Microsoft Windows 11 Home Single Language`, Version `10.0.26300`, Build `26300`, `64-bit` (`x64`) |
| **CPU** | `GenuineIntel` — `12th Gen Intel(R) Core(TM) i5-12500H` (`12` cores, `16` logical processors, `2500` MHz base clock) |
| **Installed Physical RAM** | `16` GB (`2 × 8 GB` Samsung: `8GB@4800MHz` + `8GB@5600MHz`) |
| **Usable Physical RAM** | `15.73` GB (`TotalVisibleMemorySize`) |
| **Discrete GPU (dGPU)** | `NVIDIA GeForce RTX 3050 Ti Laptop GPU` — Compute Capability `8.6`, `4,096 MiB` (`4095 MB` WMI) dedicated VRAM, Driver `610.47` (`32.0.16.1047`, `2026-05-19`), `CUDA UMD Version: 13.3` |
| **Integrated GPU (iGPU)** | `Intel(R) Iris(R) Xe Graphics` — Driver `31.0.101.4502` (`2023-08-07`), `1,024 MB` WMI `AdapterRAM` |
| **System Drive (`C:`)** | `NTFS` — `474.71` GB total, `148.14` GB free (`68.8%` used) |

---

## 2. Evidence Sources and Collection Timestamp

All facts in this report were collected read-only between `2026-12-17T18:56:54Z` and `2026-12-17T18:57:21Z` without installing software, modifying drivers/environment variables, or starting/stopping services:

- **OS / CPU / RAM / Disk / GPU WMI:** `Win32_OperatingSystem`, `Win32_Processor`, `Win32_PhysicalMemory`, `Win32_ComputerSystem`, `Win32_VideoController`, `Win32_LogicalDisk`.
- **GPU Telemetry & CUDA:** `nvidia-smi` (`NVIDIA-SMI 610.47`, `CUDA UMD Version: 13.3`, `--query-gpu=name,compute_cap,driver_version,memory.total,memory.used,memory.free,utilization.gpu,utilization.memory,temperature.gpu,power.draw,power.limit`).
- **WDDM Adapter Memory Counters:** `Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory`.
- **Processes & Runtime Discovery:** `Get-Process`, `Get-Command`, and `Test-Path` / `Get-ChildItem` on standard local AI runtime/cache paths only.

---

## 3. Current Baseline Resource Usage

### 3.1 Memory & GPU Snapshot at Collection Time

- **System RAM:** `14.68 GB` used / `1.05 GB` free (`15.73 GB` usable).
- **RTX 3050 Ti VRAM (`nvidia-smi`):** `958 MiB` used / `3,005 MiB` free (`4,096 MiB` total), `0%` GPU utilization, `0%` memory controller utilization, `66°C`, `3.78 W` power draw.
- **WDDM Adapter Counters (`GPUAdapterMemory`):**
  - `phys_0` (`luid_0x0001265E`, dGPU): `962.9 MB` dedicated usage, `67.6 MB` shared usage, `1,125.9 MB` total committed.
  - `phys_0` (`luid_0x0001224A`, iGPU): `0 MB` dedicated usage, `1,263.4 MB` shared usage, `1,929 MB` total committed.

### 3.2 Major Running Processes (Grouped by Process Name)

| Process Group | Count | Working Set (MB) | Private Memory (MB) | Category |
| :--- | :---: | :---: | :---: | :--- |
| `RobloxPlayerBeta` | 1 | `5,432.1` | `3,738.3` | Active foreground/user game |
| `opera` | 32 | `2,094.8` | `6,668.0` | Browser (Owner's active tabs/video) |
| `Memory Compression` | 1 | `1,405.6` | `9.9` | Windows memory compression |
| `svchost` | 96 | `648.9` | `830.1` | Windows system services |
| `Antigravity` | 9 | `433.2`–`460.0` | `819.4`–`841.1` | Antigravity Desktop UI |
| `language_server` | 1 | `323.5`–`328.7` | `358.6`–`362.4` | Antigravity Language Server |
| `MsMpEng` | 1 | `277.4` | `561.7` | Windows Defender |
| `Zalo` | 9 | `159.5` | `1,582.6` | Messaging app |
| `steamwebhelper` | 8 | `149.5` | `891.8` | Steam client |
| `node` | 7 | `36.5` | `255.2` | Local Node.js workers / MCP proxies |
| `GovernanceHost` | 1 | `4.3` | `12.6` | Legacy Governance host process |
| `cua-driver` | 1 | `3.9` | `25.1` | Governance CUA background MCP driver |

*(Note: Total `PrivateMemorySize64` across active desktop apps already exceeds physical RAM, relying on Windows Memory Compression `1,405.6 MB` and pagefile.)*

---

## 4. Local AI Runtime Compatibility

| Runtime / Tool | Present on Host? | Compatibility on This Machine |
| :--- | :--- | :--- |
| **Ollama** | `NOT_FOUND` (`PATH` & `%LOCALAPPDATA%\Programs\Ollama`, `%USERPROFILE%\.ollama\models` absent) | Compatible (Windows x64 + CUDA `8.6`), **not installed**. |
| **LM Studio** | `NOT_FOUND` (`%LOCALAPPDATA%\LM-Studio`, `%USERPROFILE%\.lmstudio`, `.cache\lm-studio` absent) | Compatible (Windows x64 + CUDA/Vulkan), **not installed**. |
| **llama.cpp (`llama-server` / `llama-cli`)** | `NOT_FOUND` | Compatible (Windows x64 prebuilt CUDA `12/13` or Vulkan binaries), **not installed**. |
| **Microsoft Foundry Local / vLLM** | `NOT_FOUND` | Foundry Local compatible; `vLLM` is Linux-primary (WSL2 required on Windows). |
| **CUDA Toolkit (`nvcc`)** | `NOT_FOUND` | Driver includes `CUDA UMD 13.3` (sufficient for prebuilt CUDA binaries without full SDK). |
| **Vulkan (`vulkaninfo.exe`)** | Present (`C:\Windows\system32\vulkaninfo.exe`) | Vulkan compute fallback available if CUDA is not used. |
| **HuggingFace Cache** | Present (`%USERPROFILE%\.cache\huggingface\hub`) | Contains `models--BAAI--bge-m3` and `models--Qwen--Qwen2.5-0.5B-Instruct` (plus `.locks`, `CACHEDIR.TAG`). |

---

## 5. Small / Medium / Large Model Feasibility

> [!NOTE]
> All memory/VRAM figures below are **engineering estimates** based on observed `4,096 MiB` dGPU VRAM (`3,005 MiB` currently free) and `15.73 GB` usable RAM (`1.05 GB` currently free). **Actual tokens-per-second throughput was not measured** (no runtime installed or executed).

| Workload Category | Model / Quantization Fit | Estimated Footprint (Weights + 4k–8k KV Cache) | GPU Acceleration | CPU-Only Practicality | Verdict |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Governance Desktop + Core Services** | `.NET 10` WPF + Node.js Core/MCP (`GOV-P1-1..5`) | `~100–250 MB` RAM; negligible VRAM | N/A | N/A | **FEASIBLE (Verified)** — runs cleanly alongside Antigravity (`node` + `cua-driver` + `GovernanceHost` currently use `<50 MB` WS). |
| **2. Small Local LLM (Chat, Summarization, Simple Tool Calling)** | `1.5B–4B` parameters (`Q4_K_M` / `IQ4_XS`), e.g. `3B–4B` | `~2.0–2.8 GB` weights + `~0.3–0.6 GB` KV cache (`~2.4–3.4 GB` total) | **Yes (CUDA on RTX 3050 Ti)** when free VRAM is `>= 2.8–3.0 GB` | **Fallback only** — 12-core i5-12500H can run 3B Q4 on CPU, but at noticeably slower latency and higher RAM pressure. | **FEASIBLE WITH HEADROOM** — fits inside `3,005 MiB` free VRAM if context is bounded (`4k–8k`) and no game/heavy GPU app competes for VRAM. |
| **3. Medium Local LLM (Reasoning, Multi-Step Tool Usage)** | `7B–9B` parameters (`Q4_K_M`) | `~4.5–5.8 GB` weights + `~0.6–1.2 GB` KV cache (`~5.2–7.0 GB` total) | **Partial offload only** — exceeds `4,096 MiB` dedicated VRAM; spills `1.5–3.0+ GB` into shared system RAM over PCIe | **Slow** for interactive multi-step tool loops; also requires `>= 6 GB` free system RAM. | **CONSTRAINED / CONDITIONAL** — cannot run alongside heavy workloads (`1.05 GB` free RAM today); viable only if games/heavy browser tabs are closed. |
| **4. Large Local LLM (`14B+` Q4 or `32B+`)** | `14B` (`~8.5–10+ GB`) / `32B` (`~19+ GB`) | Exceeds `4 GB` VRAM by `2×–5×` and consumes most/all of `15.73 GB` usable RAM | **No** (severe PCIe shared-memory thrashing) | **Impractical** (`14B` starves Windows/Antigravity; `32B` exceeds physical RAM). | **NOT FEASIBLE** on this `16 GB RAM / 4 GB VRAM` laptop. |

---

## 6. Concurrent Workload and Resource Contention Assessment

1. **Primary Bottleneck Today — System RAM (`1.05 GB` Free):**
   - With `RobloxPlayerBeta` (`5.43 GB` WS), `opera` (`32` processes, `2.09 GB` WS / `6.67 GB` Private), `Antigravity` + `language_server` (`~0.79 GB` WS / `~1.20 GB` Private), and `Zalo` (`1.58 GB` Private), only `1.05 GB` of physical RAM is free.
   - Loading even a `3B–4B` model into system RAM (or spilling from `4 GB` VRAM into WDDM shared GPU memory) during that workload would trigger heavy paging and UI stutter.
2. **Secondary Bottleneck — `4,096 MiB` Dedicated VRAM (`3,005 MiB` Free):**
   - Desktop compositing + Antigravity + Opera already consume `958 MiB` VRAM.
   - That leaves `~3,005 MiB` free, which comfortably fits a `3B–4B` `Q4_K_M` model with bounded `4k–8k` context **only** if VRAM is not simultaneously consumed by a 3D game.
3. **Disk Headroom:** `148.14 GB` free on `C:` is ample for several `2–5 GB` quantized GGUF models.

---

## 7. Recommended Runtime and Candidate Model Families

### 7.1 Runtime Evaluation

| Criterion | `llama.cpp` (`llama-server.exe`, CUDA) | `Ollama` | `LM Studio` |
| :--- | :--- | :--- | :--- |
| **Windows Compatibility** | Native x64 CUDA prebuilt binary; zero background service required | Native Windows installer; defaults to tray/background daemon | Native Electron desktop app; heavier UI RAM overhead (`~300–500 MB+`) |
| **Local API Integration** | OpenAI-compatible HTTP on `127.0.0.1:<port>/v1` (direct Governance Core/Desktop integration) | OpenAI-compatible + native `/api/*` on `127.0.0.1:11434` | Local OpenAI-compatible server when manually started |
| **Model Compatibility** | Direct `.gguf` files (exact control over `--n-gpu-layers`, `--ctx-size`, `--flash-attn`) | Ollama registry + GGUF imports (`keep_alive: 0` unloads VRAM) | HuggingFace GGUF browser |
| **Resource Management & Stop-When-Disabled** | **Best** — Governance spawns `llama-server.exe` only when Assistant is enabled and terminates it cleanly on disable/idle (`0` RAM/VRAM when off) | Good if auto-start is disabled and `keep_alive` is short, but daemon model adds lifecycle indirection | Weakest for embedded Assistant lifecycle (requires separate GUI app) |

### 7.2 Recommendation

- **Primary Runtime Recommendation:** **`llama.cpp` (`llama-server.exe`, Windows x64 CUDA build)** managed as an explicit, on-demand loopback child process by Governance (never auto-started at Windows logon; completely stopped with `0 MB` RAM/VRAM when Assistant is disabled).
- **Secondary Alternative:** **`Ollama`** (with Windows logon auto-start disabled and `OLLAMA_KEEP_ALIVE=2m` / `keep_alive: 0` on idle) if the Owner prefers simpler CLI model pulling over direct GGUF management.
- **Candidate Model Families (Target `3B–4B` `Q4_K_M` GGUF for `4 GB` VRAM + `16 GB` RAM):**
  1. `Qwen2.5-3B-Instruct` (`Q4_K_M`, `~2.0 GB`) — compact, strong structured JSON/tool-calling baseline (aligned with `Qwen2.5-0.5B-Instruct` already cached locally).
  2. `Qwen3-4B` (`Q4_K_M`, `~2.5 GB`) — stronger reasoning/tool use while staying under `3 GB` VRAM with `4k–8k` context.
  3. `Phi-4-mini-instruct` (`3.8B`, `Q4_K_M`, `~2.4 GB`) or `Llama-3.2-3B-Instruct` (`Q4_K_M`, `~2.0 GB`).
  4. *Optional local embeddings (already cached):* `BAAI/bge-m3` (run on-demand on CPU or short-lived batch only; do not keep resident alongside a `3B–4B` chat model in `4 GB` VRAM).

---

## 8. Unknown or Unverifiable Information

1. **Actual Tokens-Per-Second Throughput:** No local LLM runtime is installed, and no inference benchmark was executed.
2. **Exact RTX 3050 Ti Laptop TGP / Thermal Throttling:** `nvidia-smi` reported `power.limit = [N/A]` and idle temperature `66°C`; sustained inference clock/thermal behavior is unverified.
3. **Exact WDDM Shared GPU Memory Ceiling:** Not directly queried via `dxdiag`; typically `~50%` of usable RAM (`~7.86 GB`) on Windows 11, but subject to active RAM contention.
4. **Tool-Calling Accuracy in Governance Workflows:** Requires empirical evaluation against Governance's actual JSON schemas once a runtime is approved.

---

## 9. Recommended Next Steps (Not Executed)

1. **Owner & Architect Review:** Review this hardware audit and approve `llama.cpp` (`llama-server.exe` CUDA) vs. `Ollama` as the Assistant runtime.
2. **Controlled Benchmark Plan (Separate Future Task):** Download a single `3B–4B` `Q4_K_M` GGUF into an isolated directory, measure real `tokens/sec`, peak VRAM, peak RAM, and `66°C -> load` thermals with Antigravity open (and without games running).
3. **Lifecycle Policy:** Enforce strict on-demand startup (start only when Assistant is enabled; `0` background auto-start) and a hard VRAM/RAM admission check before loading models.
