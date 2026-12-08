# Future Native Desktop Migration Boundary (GOV-P2-3.4)

## 1. Transitional Architecture

`GOV-P2-3.4` delivers a transitional Windows desktop experience:

```
GovernanceLauncher.exe (WinExe)
  -> launch-owner-console.js (single-instance coordinator & runtime checks)
    -> Owner Console BFF (src/server.js, 127.0.0.1:5762, Named Pipe bootstrap + gov_session + CSRF)
      -> Broker Lifecycle Supervisor (src/broker-supervisor.js)
        -> Governance Broker (broker.js, 127.0.0.1:5761)
    -> Microsoft Edge App Mode (msedge.exe --app=http://127.0.0.1:5762/) [TEMPORARY RENDERER]
```

**Critical Architectural Rule:** Microsoft Edge is a **temporary presentation dependency**, never a Broker or orchestration dependency.

## 2. Five Explicit Architectural Boundaries

1. **Application Lifecycle & Startup (`GovernanceLauncher.exe` + `launch-owner-console.js`):**
   - Owns runtime dependency checks (Node.js, Edge), single-instance coordination (`.launcher.lock` / `.launcher.coord.lock`), hidden backend startup (`windowsHide: true`), and window launch/focus.
   - Never manipulates Broker `.broker.lock`, Broker state files, or DPAPI credentials directly.
2. **Owner Console Backend / API (`src/server.js`, `src/auth.js`, `src/broker-client.js`):**
   - Exposes local loopback HTTP+JSON APIs (`/api/auth/bootstrap`, `/api/session`, `/api/overview`, `/api/broker/*`, `/api/credentials/status`, `/api/edge/native-messaging/status`) protected by `gov_session`, `Origin`, and `X-Governance-CSRF`.
   - Zero dependency on Edge internals, DOM state, or browser command-line arguments.
3. **Frontend Presentation (`public/index.html`, `public/app.js`, `public/styles.css`):**
   - Pure standard HTML/CSS/JS consuming Owner Console's authenticated JSON APIs.
   - Replaceable by any native WebView2/Desktop shell without changing backend APIs.
4. **Broker Orchestration (`src/broker-supervisor.js` + `implementation/broker/src/broker.js`):**
   - Broker remains the sole RBAC, task, event, subscription, and webhook authority.
   - Broker and its HTTP/MCP APIs remain usable independently of Edge and the Owner Console frontend.
5. **Windows-Specific Integration (`src/windows-inspect.js`, `extension-host/src/dpapi.js`):**
   - Encapsulates `Win32_Process` CIM inspection, `PipeSecurity` Named Pipes, DPAPI `CurrentUser` storage, and read-only Edge Native Messaging inspection.

## 3. Target Future Migration Path

When migrating from Edge App Mode to a Native Desktop App:

```
Windows Launcher -> Native Desktop Shell (e.g. WebView2 / Native UI) -> Owner Console API -> Broker Supervisor
```

Because `src/server.js`, `src/auth.js`, `src/broker-supervisor.js`, and `implementation/broker/src/broker.js` have zero coupling to `msedge.exe` or browser tabs, the future Native Desktop Shell can replace `defaultOpenEdgeApp()` in the Launcher without redesigning Broker orchestration, DPAPI credentials, or lifecycle supervision.
