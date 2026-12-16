# TASK-EF-4.3.3 — Correct IANA IPv6 Reachability Audit

**Status:** COMPLETE
**Baseline:** `d04f400`
**Supplemental Correction to:** `reports/agentloop/TASK-EF-4.3.2.md`
**Authoritative Registry Reference:** https://www.iana.org/assignments/iana-ipv6-special-registry/iana-ipv6-special-registry.xhtml

---

## 1. Correction to `TASK-EF-4.3.2.md`

`TASK-EF-4.3.2.md` previously grouped `64:ff9b::/96` and `2001:20::/28` under "Non-globally-reachable/transition ranges". That conflated **IANA's `Globally Reachable` registry attribute** with **Broker's stricter destination security policy**.

In the IANA IPv6 Special-Purpose Address Registry:
- **`64:ff9b::/96` (NAT64 Well-Known Prefix, RFC 6052):** IANA `Globally Reachable = True`. Broker **intentionally blocks** the entire `64:ff9b::/96` prefix (even when embedding a public IPv4 address such as `64:ff9b::93.184.216.34`) to prevent NAT64 IPv4-translation SSRF bypasses.
- **`2001:20::/28` (ORCHIDv2, RFC 7343):** IANA `Globally Reachable = True`. Broker **intentionally blocks** `2001:20::/28` as a conservative non-endpoint cryptographic overlay-ID policy.
- **`2001:30::/28` (Drone Remote ID Protocol Entity Tags / DETs, RFC 9374):** IANA `Globally Reachable = True`. Broker **allows** `2001:30::/28` (inside `2000::/3`, not in the prohibited list).

### Registry Classification Legend
- `True` — IANA registry explicitly reports `Globally Reachable = True`.
- `False` — IANA registry explicitly reports `Globally Reachable = False`.
- `N/A – deprecated/terminated/transition` — the entry is deprecated, terminated, or does not provide an applicable `Globally Reachable` value.
- `Not listed in this registry` — the address range is not an entry in the current IANA IPv6 Special-Purpose Address Registry.

---

## 2. Current IANA IPv6 Special-Purpose Address Registry Audit

| Prefix | Registry Name | IANA Globally Reachable | Broker Policy | Rationale |
| --- | --- | --- | --- | --- |
| `::1/128` | Loopback | `False` | **Blocked** (unless `allowLoopbackMockCallbacksForTest`) | Loopback isolation |
| `::/128` | Unspecified | `False` | **Blocked** | Non-routable |
| `::ffff:0:0/96` | IPv4-mapped IPv6 | `False` | **Checked via `isProhibitedIpv4Int`** | Prevents IPv4 SSRF via v4-mapped form |
| `64:ff9b::/96` | NAT64 Well-Known | `True` | **Blocked (Stricter Policy)** | Prevents NAT64 IPv4 translation SSRF |
| `64:ff9b:1::/48` | NAT64 Local-Use | `False` | **Blocked** | Local-use translation |
| `100::/64` | Discard-Only | `False` | **Blocked** | Non-routable discard |
| `2001::/32` | Teredo | `N/A – transition` | **Blocked (Stricter Policy)** | Transition tunneling SSRF risk |
| `2001:1::1/128`, `2001:1::2/128`, `2001:1::3/128` | PCP / TURN / DNS-SD Anycast | `True` | **Allowed** | Globally reachable IETF anycast |
| `2001:2::/48` | Benchmarking | `False` | **Blocked** | Non-routable benchmarking |
| `2001:3::/32` | AMT | `True` | **Allowed** | Globally reachable |
| `2001:4:112::/48` | AS112-v6 | `True` | **Allowed** | Globally reachable |
| `2001:5::/32` | LISP EID | `True` | **Allowed** | Globally reachable |
| `2001:10::/28` | ORCHID (deprecated) | `N/A – deprecated/terminated` | **Blocked** | Deprecated / non-routable |
| `2001:20::/28` | ORCHIDv2 | `True` | **Blocked (Stricter Policy)** | Conservative non-endpoint overlay block |
| `2001:30::/28` | DETs (RFC 9374) | `True` | **Allowed** | Globally reachable |
| `2001:db8::/32` | Documentation | `False` | **Blocked** | Documentation prefix |
| `2002::/16` | 6to4 | `N/A – transition` | **Blocked (Stricter Policy)** | Transition tunneling SSRF risk |
| `2620:4f:8000::/48` | Direct Delegation AS112 | `True` | **Allowed** | Globally reachable |
| `3fff::/20` | Documentation (RFC 9637) | `False` | **Blocked** | Documentation prefix |
| `5f00::/16` | SRv6 SIDs (RFC 9602) | `False` | **Blocked** | Segment Routing internal SIDs |
| `fc00::/7` | Unique Local (ULA) | `False` | **Blocked** | Private IPv6 |
| `fe80::/10` | Link-Local | `False` | **Blocked** | Link-local / metadata |

### Additional Broker Policy Checks (Not Listed in IANA Special-Purpose Registry)

| Prefix / Scope | Description | IANA Registry Status | Broker Policy | Rationale |
| --- | --- | --- | --- | --- |
| `::/96` | IPv4-compatible (deprecated) | `Not listed in this registry` | **Blocked** | Deprecated / non-routable |
| `fec0::/10` | Site-Local (deprecated) | `Not listed in this registry` | **Blocked** | Deprecated private |
| `ff00::/8` | Multicast | `Not listed in this registry` | **Blocked** | Multicast |
| Outside `2000::/3` | Reserved / Non-Global Unicast | `Not listed in this registry` | **Blocked (Fail-Closed)** | Non-global unicast |

---

## 3. Regression Tests & Source Mirror Verification

### Added Tests (`EF-4.3.3` in `implementation/broker/test/phase1.test.js`)
- Locked intentional conservative blocks: `64:ff9b::93.184.216.34`, `64:ff9b::10.0.0.1`, `2001:20::1`, `2001:2f:ffff:ffff:ffff:ffff:ffff:ffff`.
- Confirmed `2001:30::/28` (`2001:30::1`, `2001:3f:ffff:ffff:ffff:ffff:ffff:ffff`) remains allowed.

### Test Command & Exit Code (from `88f9e88`, unchanged code/tests)
```powershell
Push-Location C:\PROJECT\broker-test; node test\phase1.test.js; $ec = $LASTEXITCODE; Pop-Location; exit $ec
```
- **Exit Code:** `0`
- **Results:** `P1-01` through `P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3`, `EF-3.4`, `EF-4.1`, `EF-4.1.1`, `EF-4.2`, `EF-4.2.1`, `EF-4.2.2`, `EF-4.3`, `EF-4.3.1`, `EF-4.3.2`, `EF-4.3.3` — ALL PASS.

### Source Mirror SHA-256 Correspondence

| File | SHA-256 | Match |
| --- | --- | --- |
| `README.md` | `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4` | `True` |
| `src/broker.js` | `00BB2782702C9E31639A53EDEEA50AF9182D8132640173F5F6647C2254290ED8` | `True` |
| `src/broker-mcp.js` | `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F` | `True` |
| `src/store.js` | `7C88C6FD8B5134D3D25031744E3DC6DB6B7C349EA02714BFDF3D7854E92863B4` | `True` |
| `src/webhook.js` | `5134DA840FA232BBBAC7E1B8E7F216D08A177A8835CBB616F195E29815267793` | `True` |
| `test/phase1.test.js` | `88E20BBA83328FF1BB687CFEF9100003B120420D653371DEDDC94126F5E69368` | `True` |
