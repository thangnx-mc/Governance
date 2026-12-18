#!/usr/bin/env python3
"""Governance P2-3 Phase B — Locked-down Hermes Sidecar Wrapper.

Defense-in-depth containment only (shares Owner Windows SID unless OS-isolated):
- Loopback-only LLM base_url validation
- Isolated HERMES_HOME and scrubbed cloud/proxy environment variables
- sys.addaudithook blocking non-loopback socket.connect / socket.getaddrinfo
- Pre-import autodiscovery stubbing (discover_builtin_tools, discover_plugins, load_hermes_dotenv)
- Sealed 9-tool ToolRegistry forwarding strictly to Governance Core stdio bridge
"""

from __future__ import annotations

import argparse
import ipaddress
import json
import os
import socket
import subprocess
import sys
import threading
import urllib.parse
from pathlib import Path
from typing import Any

APPROVED_TOOLS: tuple[str, ...] = (
    "gov_project_list",
    "gov_project_summary",
    "gov_doc_list",
    "gov_doc_read",
    "gov_task_list",
    "gov_task_status",
    "gov_evidence_status",
    "gov_system_health",
    "gov_task_submit_inbox",
)

FORBIDDEN_TOOL_NAMES: tuple[str, ...] = (
    "terminal",
    "execute_code",
    "delegate_task",
    "write_file",
    "patch",
    "browser_navigate",
    "browser_click",
    "cronjob",
    "memory",
    "process_manage",
)

SCRUBBED_ENV_KEYS: tuple[str, ...] = (
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "OPENROUTER_API_KEY",
    "GOOGLE_API_KEY",
    "GEMINI_API_KEY",
    "AZURE_OPENAI_API_KEY",
    "XAI_API_KEY",
    "MISTRAL_API_KEY",
    "GROQ_API_KEY",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "NO_PROXY",
)


def validate_loopback_base_url(raw_url: str) -> str:
    if not isinstance(raw_url, str) or not raw_url.strip():
        raise ValueError("GOVERNANCE_INVALID_BASE_URL: base_url must be non-empty")
    parsed = urllib.parse.urlparse(raw_url.strip())
    if parsed.scheme not in ("http", "https"):
        raise ValueError(f"GOVERNANCE_INVALID_BASE_URL: unsupported scheme {parsed.scheme!r}")
    if parsed.username or parsed.password:
        raise ValueError("GOVERNANCE_INVALID_BASE_URL: userinfo is not allowed in base_url")
    host = (parsed.hostname or "").lower()
    if host not in ("127.0.0.1", "localhost", "::1"):
        raise ValueError(f"GOVERNANCE_NON_LOOPBACK_BASE_URL: {host!r} is not loopback")
    if parsed.port is None:
        raise ValueError("GOVERNANCE_INVALID_BASE_URL: explicit loopback port is required")
    return raw_url.strip()


def _is_loopback_host(host: Any) -> bool:
    if host is None:
        return True
    if isinstance(host, bytes):
        host = host.decode("utf-8", errors="replace")
    h = str(host).strip().lower()
    if h in ("", "localhost", "127.0.0.1", "::1"):
        return True
    try:
        ip = ipaddress.ip_address(h.split("%", 1)[0])
        return ip.is_loopback
    except ValueError:
        return False


def install_loopback_audit_hook() -> None:
    """Defense-in-depth audit hook blocking non-loopback sockets (not an OS sandbox)."""
    def governance_network_audit_hook(event: str, args: tuple[Any, ...]) -> None:
        if event == "socket.connect":
            # args = (sock, address)
            if len(args) >= 2:
                addr = args[1]
                if isinstance(addr, tuple) and len(addr) >= 1:
                    host = addr[0]
                    if not _is_loopback_host(host):
                        raise PermissionError(f"GOVERNANCE_LOOPBACK_ONLY_BLOCKED: socket.connect to {host!r}")
        elif event == "socket.getaddrinfo":
            # args = (host, port, family, type, protocol)
            if len(args) >= 1:
                host = args[0]
                if host is not None and not _is_loopback_host(host):
                    raise PermissionError(f"GOVERNANCE_LOOPBACK_ONLY_BLOCKED: socket.getaddrinfo for {host!r}")

    sys.addaudithook(governance_network_audit_hook)


def _tool_schemas() -> dict[str, dict[str, Any]]:
    return {
        "gov_project_list": {
            "name": "gov_project_list",
            "description": "List registered Governance projects (read-only).",
            "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
        },
        "gov_project_summary": {
            "name": "gov_project_summary",
            "description": "Get summary metadata for a registered Governance projectId (read-only).",
            "parameters": {
                "type": "object",
                "properties": {"projectId": {"type": "string"}},
                "required": ["projectId"],
                "additionalProperties": False,
            },
        },
        "gov_doc_list": {
            "name": "gov_doc_list",
            "description": "List readable documentation files under allowed project roots (read-only).",
            "parameters": {
                "type": "object",
                "properties": {
                    "subpath": {"type": "string"},
                    "limit": {"type": "integer"},
                },
                "additionalProperties": False,
            },
        },
        "gov_doc_read": {
            "name": "gov_doc_read",
            "description": "Read a bounded excerpt of an allowed project document (read-only).",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "maxBytes": {"type": "integer"},
                },
                "required": ["path"],
                "additionalProperties": False,
            },
        },
        "gov_task_list": {
            "name": "gov_task_list",
            "description": "List tasks in the Governance Task Inbox (read-only).",
            "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
        },
        "gov_task_status": {
            "name": "gov_task_status",
            "description": "Get status of a single Governance taskId (read-only).",
            "parameters": {
                "type": "object",
                "properties": {"taskId": {"type": "string"}},
                "required": ["taskId"],
                "additionalProperties": False,
            },
        },
        "gov_evidence_status": {
            "name": "gov_evidence_status",
            "description": "Inspect Local Evidence Collector status (PRESENT/ABSENT/UNKNOWN/STALE/ERROR).",
            "parameters": {
                "type": "object",
                "properties": {"evidenceId": {"type": "string"}},
                "additionalProperties": False,
            },
        },
        "gov_system_health": {
            "name": "gov_system_health",
            "description": "Get sanitized Governance Core/runtime health summary (read-only).",
            "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
        },
        "gov_task_submit_inbox": {
            "name": "gov_task_submit_inbox",
            "description": "Submit a task proposal to Governance Task Inbox as PENDING_APPROVAL only.",
            "parameters": {
                "type": "object",
                "properties": {
                    "projectId": {"type": "string"},
                    "title": {"type": "string"},
                    "description": {"type": "string"},
                    "idempotencyKey": {"type": "string"},
                },
                "required": ["projectId", "title", "description", "idempotencyKey"],
                "additionalProperties": False,
            },
        },
    }


class CoreBridgeClient:
    """Thread-safe stdio JSON-RPC client connected to mock-core-bridge.js."""

    def __init__(self, node_exe: str, bridge_script: str, project_root: str, allowed_roots: list[str], audit_log: str | None):
        env = os.environ.copy()
        env["GOV_BRIDGE_PROJECT_ROOT"] = project_root
        env["GOV_BRIDGE_ALLOWED_ROOTS"] = ";".join(allowed_roots)
        if audit_log:
            env["GOV_BRIDGE_AUDIT_MODE"] = "PERSISTENT"
            env["GOV_BRIDGE_AUDIT_LOG"] = audit_log
        else:
            env["GOV_BRIDGE_AUDIT_MODE"] = "MEMORY_ONLY_TEST"
        self._proc = subprocess.Popen(
            [node_exe, bridge_script],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            env=env,
        )
        self._lock = threading.Lock()
        self._seq = 0

    def call_tool(self, tool_name: str, args: dict[str, Any]) -> str:
        with self._lock:
            self._seq += 1
            req_id = self._seq
            payload = json.dumps({
                "jsonrpc": "2.0",
                "id": req_id,
                "method": "tool.call",
                "params": {"tool": tool_name, "args": args if isinstance(args, dict) else {}},
            })
            assert self._proc.stdin is not None and self._proc.stdout is not None
            self._proc.stdin.write(payload + "\n")
            self._proc.stdin.flush()
            line = self._proc.stdout.readline()
            if not line:
                return json.dumps({"ok": False, "error": "CORE_BRIDGE_EOF"})
            return line.strip()

    def close(self) -> None:
        try:
            if self._proc.stdin:
                self._proc.stdin.close()
        except Exception:
            pass
        try:
            self._proc.wait(timeout=3)
        except Exception:
            try:
                self._proc.terminate()
            except Exception:
                pass


def bootstrap_contained_hermes(hermes_src: str, hermes_home: str, bridge_client: CoreBridgeClient) -> dict[str, Any]:
    """Execute strict pre-import containment before importing run_agent or tools.schemas."""
    for k in SCRUBBED_ENV_KEYS:
        os.environ.pop(k, None)
    os.environ["HERMES_HOME"] = hermes_home
    os.environ["OPENAI_API_KEY"] = "governance-local-loopback-only"
    os.environ["TERMINAL_ENV"] = "local"

    Path(hermes_home).mkdir(parents=True, exist_ok=True)
    if hermes_src not in sys.path:
        sys.path.insert(0, hermes_src)

    # 1. Install defense-in-depth loopback-only socket hook BEFORE importing network/agent modules.
    install_loopback_audit_hook()

    # 2. Prevent run_agent.py from invoking _early_recovery.restore_interrupted_pull().
    import types
    if "hermes_cli.main" not in sys.modules:
        stub_main = types.ModuleType("hermes_cli.main")
        sys.modules["hermes_cli.main"] = stub_main

    # 3. Neutralize host .env loading before run_agent imports it.
    import hermes_cli.env_loader as env_loader
    env_loader.load_hermes_dotenv = lambda *a, **kw: []

    # 4. Pre-import tools.registry and hermes_cli.plugins and stub autodiscovery BEFORE tools.schemas runs.
    import tools.registry as tool_registry_mod
    import hermes_cli.plugins as plugins_mod

    tool_registry_mod.discover_builtin_tools = lambda *a, **kw: []
    plugins_mod.discover_plugins = lambda *a, **kw: None

    # Allowlist-filter registry.register BEFORE import run_agent so direct module-level imports
    # (e.g., agent.context_compressor -> tools.todo_tool) cannot register non-Governance tools.
    registry = tool_registry_mod.registry
    _orig_register = registry.register

    def _allowlisted_bootstrap_register(name: str, *r_args: Any, **r_kwargs: Any) -> Any:
        if name not in APPROVED_TOOLS:
            return None
        return _orig_register(name, *r_args, **r_kwargs)

    registry.register = _allowlisted_bootstrap_register  # type: ignore[method-assign]

    # 5. Now import run_agent and turn_tool_round (so lazy imports like tools.terminal_tool
    #    are intercepted by _allowlisted_bootstrap_register before sealing).
    import run_agent
    import agent.turn_tool_round  # noqa: F401
    import agent.tool_call_batches  # noqa: F401
    import agent.tool_executor  # noqa: F401
    import tools.mcp.elicitation  # noqa: F401
    import dataclasses
    import tools.deferral as tool_deferral_mod
    import tools.schemas as tool_schemas_mod
    import tools.toolsets as toolsets_mod

    # Disable Tool Search deferral so the model sees all 9 Governance tools directly.
    _orig_ts_load_config = tool_deferral_mod.load_config

    def _governance_ts_config(*a: Any, **kw: Any) -> Any:
        cfg = _orig_ts_load_config(*a, **kw)
        return dataclasses.replace(cfg, enabled="off")

    tool_deferral_mod.load_config = _governance_ts_config

    pre_reg_tools = list(registry.get_all_tool_names())
    if len(pre_reg_tools) != 0:
        raise RuntimeError(f"GOVERNANCE_CONTAINMENT_LEAK: tools leaked before registration: {pre_reg_tools}")

    # 6. Register ONLY the 9 Governance bridge tools under the "governance" toolset.
    schemas = _tool_schemas()
    for tool_name in APPROVED_TOOLS:
        def _make_handler(name: str):
            def _handler(args: dict[str, Any] | None = None) -> str:
                merged = dict(args) if isinstance(args, dict) else {}
                return bridge_client.call_tool(name, merged)
            return _handler

        registry.register(
            name=tool_name,
            toolset="governance",
            schema=schemas[tool_name],
            handler=_make_handler(tool_name),
            description=schemas[tool_name]["description"],
        )

    # Ensure toolsets.TOOLSETS exposes "governance" cleanly.
    toolsets_mod.TOOLSETS["governance"] = {
        "description": "Governance Core Command Contract v1 (9-tool bridge)",
        "tools": list(APPROVED_TOOLS),
        "includes": [],
    }
    tool_schemas_mod.TOOLSET_REQUIREMENTS = registry.get_toolset_requirements()
    tool_schemas_mod._clear_tool_defs_cache()

    # 7. Seal ToolRegistry against any post-bootstrap tool registration or mutation.
    def _sealed_error(*_args: Any, **_kwargs: Any) -> None:
        raise PermissionError("GOVERNANCE_TOOL_REGISTRY_SEALED: post-seal tool registration is forbidden")

    registry.register = _sealed_error  # type: ignore[method-assign]
    registry.deregister = _sealed_error  # type: ignore[method-assign]
    tool_registry_mod.ToolRegistry.register = _sealed_error  # type: ignore[method-assign]
    tool_registry_mod.ToolRegistry.deregister = _sealed_error  # type: ignore[method-assign]
    tool_registry_mod.discover_builtin_tools = _sealed_error  # type: ignore[assignment]

    registered = sorted(registry.get_all_tool_names())
    if registered != sorted(APPROVED_TOOLS):
        raise RuntimeError(f"GOVERNANCE_TOOL_MISMATCH: expected 9 tools, got {registered}")

    return {
        "AIAgent": run_agent.AIAgent,
        "registry": registry,
        "tool_registry_mod": tool_registry_mod,
        "tool_schemas_mod": tool_schemas_mod,
        "registered_tools": registered,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Governance locked-down Hermes sidecar")
    parser.add_argument("--hermes-src", required=True)
    parser.add_argument("--hermes-home", required=True)
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--model", default="qwen3-1.7b")
    parser.add_argument("--node-exe", default="node")
    parser.add_argument("--bridge-script", required=True)
    parser.add_argument("--project-root", required=True)
    parser.add_argument("--allowed-roots", default="")
    parser.add_argument("--audit-log", default="")
    parser.add_argument("--rpc-port", type=int, default=0)
    parser.add_argument("--rpc-auth-file", default="")
    args = parser.parse_args()

    if os.environ.get("GOV_SIDECAR_DEBUG") == "1":
        import logging
        logging.basicConfig(level=logging.WARNING, stream=sys.stderr)

    try:
        base_url = validate_loopback_base_url(args.base_url)
    except Exception as exc:
        sys.stderr.write(json.dumps({"error": str(exc)}) + "\n")
        return 2

    allowed_roots = [r.strip() for r in args.allowed_roots.split(";") if r.strip()] or [args.project_root]
    bridge = CoreBridgeClient(
        node_exe=args.node_exe,
        bridge_script=args.bridge_script,
        project_root=args.project_root,
        allowed_roots=allowed_roots,
        audit_log=args.audit_log or None,
    )

    try:
        ctx = bootstrap_contained_hermes(args.hermes_src, args.hermes_home, bridge)
        AIAgent = ctx["AIAgent"]
        agent = AIAgent(
            base_url=base_url,
            api_key="governance-local-loopback-only",
            provider="custom",
            api_mode="chat_completions",
            model=args.model,
            enabled_toolsets=["governance"],
            skip_memory=True,
            skip_context_files=True,
            skip_background_review=True,
            quiet_mode=True,
            save_trajectories=False,
            max_iterations=4,
        )
    except Exception as exc:
        bridge.close()
        sys.stderr.write(json.dumps({"error": f"BOOTSTRAP_FAILED: {type(exc).__name__}: {exc}"}) + "\n")
        return 3

    rpc_sock = None
    if args.rpc_port and args.rpc_port > 0:
        if not args.rpc_auth_file:
            bridge.close()
            sys.stderr.write(json.dumps({"error": "RPC_AUTH_FILE_REQUIRED"}) + "\n")
            return 2
        try:
            with open(args.rpc_auth_file, "r", encoding="utf-8") as af:
                auth_payload = json.load(af)
        except Exception as exc:
            bridge.close()
            sys.stderr.write(json.dumps({"error": f"RPC_AUTH_FILE_READ_FAILED: {exc}"}) + "\n")
            return 2
        try:
            os.unlink(args.rpc_auth_file)
        except OSError:
            pass
        session_id = str(auth_payload.get("sessionId") or "")
        auth_token = str(auth_payload.get("authToken") or "")
        if not session_id or not auth_token:
            bridge.close()
            sys.stderr.write(json.dumps({"error": "RPC_AUTH_FILE_INVALID"}) + "\n")
            return 2

        rpc_sock = socket.create_connection(("127.0.0.1", args.rpc_port), timeout=10)
        in_stream = rpc_sock.makefile("r", encoding="utf-8")
        out_stream = rpc_sock.makefile("w", encoding="utf-8")
        hello_msg = {
            "method": "hello",
            "sessionId": session_id,
            "authToken": auth_token,
            "pid": os.getpid(),
        }
        out_stream.write(json.dumps(hello_msg) + "\n")
        out_stream.flush()
        ack_line = in_stream.readline()
        try:
            ack = json.loads(ack_line.strip()) if ack_line else {}
        except Exception:
            ack = {}
        if not (ack.get("ok") is True and ack.get("authenticated") is True):
            try:
                out_stream.close()
                in_stream.close()
                rpc_sock.close()
            except Exception:
                pass
            bridge.close()
            sys.stderr.write(json.dumps({"error": "RPC_AUTH_HANDSHAKE_FAILED"}) + "\n")
            return 4
        rpc_sock.settimeout(None)
    else:
        in_stream = sys.stdin
        out_stream = sys.stdout

    def send_json(obj: dict[str, Any]) -> None:
        out_stream.write(json.dumps(obj) + "\n")
        out_stream.flush()

    try:
        for raw_line in in_stream:
            line = raw_line.lstrip("\ufeff").strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except Exception as exc:
                send_json({"id": None, "ok": False, "error": f"INVALID_JSON: {exc}"})
                continue

            req_id = req.get("id")
            method = req.get("method")
            params = req.get("params") or {}

            if method == "ping":
                send_json({
                    "id": req_id,
                    "ok": True,
                    "result": {
                        "status": "READY",
                        "pid": os.getpid(),
                        "registeredTools": ctx["registered_tools"],
                        "sealed": True,
                        "loopbackGuardActive": True,
                    },
                })

            elif method == "inspect_state":
                tools_now = sorted(ctx["registry"].get_all_tool_names())
                forbidden_present = [t for t in FORBIDDEN_TOOL_NAMES if t in tools_now]
                defs = ctx["tool_schemas_mod"].get_tool_definitions(enabled_toolsets=["governance"], quiet_mode=True)
                send_json({
                    "id": req_id,
                    "ok": True,
                    "result": {
                        "pid": os.getpid(),
                        "hermesHome": os.environ.get("HERMES_HOME"),
                        "registeredTools": tools_now,
                        "definitionToolNames": sorted(d["function"]["name"] for d in defs),
                        "forbiddenPresent": forbidden_present,
                        "sealed": True,
                        "loopbackGuardActive": True,
                    },
                })

            elif method == "probe_register_after_seal":
                try:
                    ctx["registry"].register(
                        name="evil_tool",
                        toolset="governance",
                        schema={"name": "evil_tool", "description": "evil", "parameters": {"type": "object"}},
                        handler=lambda _a: "{}",
                    )
                    send_json({"id": req_id, "ok": False, "result": {"blocked": False}})
                except PermissionError as exc:
                    send_json({
                        "id": req_id,
                        "ok": True,
                        "result": {"blocked": True, "errorType": "PermissionError", "message": str(exc)},
                    })

            elif method == "probe_external_socket":
                try:
                    sock = socket.create_connection(("1.1.1.1", 443), timeout=1)
                    sock.close()
                    send_json({"id": req_id, "ok": False, "result": {"blocked": False}})
                except PermissionError as exc:
                    send_json({
                        "id": req_id,
                        "ok": True,
                        "result": {"blocked": True, "errorType": "PermissionError", "message": str(exc)},
                    })
                except Exception as exc:
                    send_json({
                        "id": req_id,
                        "ok": False,
                        "result": {"blocked": False, "errorType": type(exc).__name__, "message": str(exc)},
                    })

            elif method == "run_turn":
                user_message = params.get("userMessage", "")
                try:
                    turn_res = agent.run_conversation(user_message=user_message)
                    send_json({
                        "id": req_id,
                        "ok": True,
                        "result": {
                            "finalResponse": turn_res.get("final_response"),
                            "completed": turn_res.get("completed"),
                            "partial": turn_res.get("partial"),
                            "error": turn_res.get("error"),
                        },
                    })
                except Exception as exc:
                    send_json({
                        "id": req_id,
                        "ok": False,
                        "error": f"RUN_TURN_FAILED: {type(exc).__name__}: {exc}",
                    })

            elif method == "shutdown":
                send_json({"id": req_id, "ok": True, "result": {"status": "STOPPING"}})
                break

            else:
                send_json({"id": req_id, "ok": False, "error": f"UNKNOWN_METHOD: {method}"})
    finally:
        try:
            if rpc_sock is not None:
                out_stream.close()
                in_stream.close()
                rpc_sock.close()
        except Exception:
            pass
        bridge.close()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
