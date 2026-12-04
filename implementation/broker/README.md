# Phase 1 Isolated Broker & broker-mcp (`C:\PROJECT\broker-test`)

Zero-dependency Node.js implementation of the Phase 1 Broker (`127.0.0.1:5761`) and `broker-mcp` stdio server per `TASK-08.10`.

## Startup & Shutdown
```powershell
# Start Broker (requires BROKER_API_TOKEN or generates an ephemeral 32-byte hex token)
node src\broker.js
# Press Ctrl+C to shut down cleanly
```

## Run Phase 1 Tests (`P1-01` .. `P1-06`)
```powershell
node test\phase1.test.js
```
