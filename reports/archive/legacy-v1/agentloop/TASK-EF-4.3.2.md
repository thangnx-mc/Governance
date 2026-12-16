# TASK-EF-4.3.2 — IPv6 Special-Purpose Destination Coverage

**Status:** COMPLETE
**Workspace:** `C:\PROJECT\broker-test`
**Governance Mirror:** `C:\PROJECT\Governance\implementation\broker`
**Baseline:** `0c6c585`

---

## 1. IANA IPv6 Special-Purpose Address Registry Audit & Fixes

Audited `isProhibitedIp()` in `implementation/broker/src/webhook.js` against the IANA IPv6 Special-Purpose Address Registry:
- **Explicitly Blocked Non-Globally-Reachable Prefixes Added:**
  - `3fff::/20` (Documentation, RFC 9637 — previously inside `2000::/3` and unblocked).
  - `5f00::/16` (SRv6 Segment Routing SIDs, RFC 9602 — explicitly blocked alongside the `2000::/3` global unicast boundary).
- **Distinguished Globally Reachable vs Non-Globally-Reachable Ranges:**
  - Non-globally-reachable/transition ranges remain blocked: `::/128`, `::1/128`, `::/96`, `::ffff:0:0/96` (checked against `isProhibitedIpv4Int`), `64:ff9b::/96`, `64:ff9b:1::/48`, `100::/64`, `2001::/32` (Teredo), `2001:2::/48` (Benchmarking), `2001:10::/28` & `2001:20::/28` (ORCHID), `2001:db8::/32` (Documentation), `3fff::/20` (Documentation), `2002::/16` (6to4), `5f00::/16` (SRv6), `fc00::/7` (ULA), `fe80::/10` (Link-Local), `fec0::/10` (Deprecated Site-Local), `ff00::/8` (Multicast), and anything outside `2000::/3`, plus zoned (`%`) or malformed addresses.
  - Globally reachable special-purpose prefixes inside `2000::/3` (`2001:1::1/128`, `2001:3::/32`, `2001:4:112::/48`, `2001:5::/32`, `2620:4f:8000::/48`) and adjacent public IPv6 addresses (`3fff:1000::1`, `3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff`, `2606:4700:4700::1111`) remain allowed.

---

## 2. Verification & Source Mirror Hashes

### Tests Added (`EF-4.3.2` in `implementation/broker/test/phase1.test.js`)
- `3fff::`, `3fff::1`, `3fff:0fff:ffff:ffff:ffff:ffff:ffff:ffff` blocked; `3fff:1000::1` and `3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff` allowed.
- `5f00::`, `5f00::1`, `5f00:ffff:ffff:ffff:ffff:ffff:ffff:ffff` blocked.
- Globally reachable special-purpose IPv6 addresses (`2001:1::1`, `2001:3::1`, `2001:4:112::1`, `2001:5::1`, `2620:4f:8000::1`) remain allowed.
- Socket-level `socket.remoteAddress` verification blocks `3fff::1` and `5f00::1` before sending request bytes.
- Loopback `::1` remains rejected unless `allowLoopbackMockCallbacksForTest: true`.

### Test Command & Exit Code
```powershell
Push-Location C:\PROJECT\broker-test; node test\phase1.test.js; $ec = $LASTEXITCODE; Pop-Location; exit $ec
```
- **Exit Code:** `0`
- **Results:** `P1-01` through `P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3`, `EF-3.4`, `EF-4.1`, `EF-4.1.1`, `EF-4.2`, `EF-4.2.1`, `EF-4.2.2`, `EF-4.3`, `EF-4.3.1`, `EF-4.3.2` — ALL PASS.

### Source Mirror SHA-256 Correspondence

| File | SHA-256 | Match |
| --- | --- | --- |
| `README.md` | `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4` | `True` |
| `src/broker.js` | `00BB2782702C9E31639A53EDEEA50AF9182D8132640173F5F6647C2254290ED8` | `True` |
| `src/broker-mcp.js` | `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F` | `True` |
| `src/store.js` | `7C88C6FD8B5134D3D25031744E3DC6DB6B7C349EA02714BFDF3D7854E92863B4` | `True` |
| `src/webhook.js` | `3FBDD64C823708B0E2279D9094BF299D037719A2BA287022BE003F34F043C67A` | `True` |
| `test/phase1.test.js` | `852FDA7EB51018CFA49F65A9069BCA2CB25640514E458F2E95F6F439D827D25A` | `True` |
