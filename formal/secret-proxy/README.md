# The secret proxy in TLA+

`SecretProxy.tla` is a model of how a saved secret reaches an outside service through the office's secret proxy (internal-docs/secrets-design.md, section 2 and appendix D). TLC checks that no agent, app or member without show rights comes to hold a secret value or a token the proxy got for one, and that a value reaches only the hosts a principal with show rights bound to it. The model copies `handle()`, `serveTerminated()` and `swapPlaceholders()` in `server/secret-proxy/proxy.ts`, the token cache of `exchange.ts`, the scrub of `scrub.ts`, the agent rules of `update()` in `server/secret-store.ts` and `server/routes/handlers/secrets.ts`, the connection test of `server/connection-tests.ts`, and the tie wait of `server/member-hosts.ts`.

TLA+, not Tamarin: the attacker drives the proxy's interfaces, not the network. The proxy's own leg to the service is TLS checked against the system roots (A1), so forgery and replay there are an assumption. The claims depend on how state changes interleave: store changes against the proxy's snapshot, a connection's secret set fixed at CONNECT, the token cache, route edits by agents and owners.

## Run it

```
formal/secret-proxy/check.sh             # every model and every witness
formal/secret-proxy/check.sh MCSingle    # one model (a .cfg name)
BUDGET=3 formal/secret-proxy/check.sh MCSingle   # a deeper run (see below)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. CI does not run it. `conformance.test.ts` runs in the normal test suite.

## What the model holds

- **Principals.** Member m1, the office owner, and member m2. Agents a1 (m1's) and a2 (m2's), both with integration:manage. One app.
- **The attacker.** Every agent: agents share one OS user, so each reads every placeholder and the proxy password. With `OwnerTrusted` off, also m1 acting on m2's secrets, on which it has no show rights. The host `evil` is the attacker's: what it receives, the attacker holds.
- **Hosts.** `api` (the service), `tok` (the token address), `other` (only the office secret lists it, so the proxy ends TLS for it), `evil`.
- **Secrets.** `sM` (m2's, authorization form, on `api`), `sX` (m2's, with a token exchange at `tok`, on `tok` and `api`), `sO` (the office's, a named header, on `other`), `s1` (m1's own, in the split models). A value belongs to a member or to the attacker; a token belongs to whoever owns the value it came from.
- **The store and the snapshot.** Routes change the store; the proxy reads its snapshot, which a push brings up to date.
- **Places.** Where a request carries a placeholder: the authorization header (whole, Bearer or the Basic password), the Basic user name, the header the member named, another header, a query parameter.
- **Members and the owner.** A principal with show rights sets hosts (honest hosts only), sets the form, writes a value (rotate, or save again after a delete), gives the secret to the app. What it sets is bound (`bound`, `vouched`, `granted`, and `xchSet`, the exchange of the row when it wrote each value). An owner that is not trusted edits m2's secrets with the patches of `OwnerPatches`; that binds nothing. The code gives it the agent rules (`OwnerPatches <- MCCodePatches`).
- **Agents.** Create (its own value, any hosts and exchange), rotate (its own value), delete, and update with the patches of `AgentPatches`; the code's agent rules are hosts and apps only narrow, no exchange change, no form change. A Test of any secret it reaches.
- **The proxy.** CONNECT with the password, the peer uid and terminates(); a request on a terminated connection: SNI and Host checks, the swap at the form's place, the host check, TRACE and OPTIONS, the token fetch through the cache, the dial, the honest host's reflection and the scrub.

`Budget` bounds the store changes of a behaviour (2) and `MaxConns` the open terminated connections (1, with a close).

## The models

| Model                    | What changes                                                                                                               | Expected                                                                                                                                                | Distinct states | Time |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ---- |
| `MCSingle`               | The code in a single-user office; honest hosts reflect nothing (A3).                                                       | Every property holds.                                                                                                                                   | 127,416         | 7 s  |
| `MCOwner`                | The owner m1 is not trusted with m2's secrets; it has the agent rules there (the fix of F1).                               | Every property holds.                                                                                                                                   | 127,416         | 7 s  |
| `MCOwnerLeak`            | As `MCOwner`, for `NoValueToAttacker`.                                                                                     | Holds.                                                                                                                                                  | 127,416         |      |
| `MCOwnerWidens`          | Mutant: the owner makes every patch on m2's secrets (the code before the fix of F1).                                       | Breaks `NoValueToAttacker`, 4 states: the owner adds `evil` to `sM`, sets an exchange at `evil`, and a Test sends the value there.                      |                 |      |
| `MCFormSwitch`           | Mutant, the code before the fix of F2: an agent switches the form; hosts reflect in hex at a place the member did not set. | Breaks `NoValueToAttacker` (F2), 5 states.                                                                                                              |                 |      |
| `MCFormFixed`            | `MCFormSwitch` with the code, which refuses an agent's form switch (the fix of F2).                                        | Every property holds.                                                                                                                                   | 127,416         | 7 s  |
| `MCBasicUser`            | `MCFormFixed` without the vouch for the Basic user name (`VouchBasicUser = FALSE`).                                        | Breaks `NoValueToAttacker`, 3 states: what the Basic user name rule rests on (F2).                                                                      |                 |      |
| `MCAgentChangesExchange` | `MCFormFixed` with the exchange guard off.                                                                                 | Breaks `ValueOnlyToBoundHosts`, 3 states: an agent removes `sX`'s exchange, and a Test sends the app secret to `api`.                                   |                 |      |
| `MCAgentQueryMove`       | `MCFormFixed` with the query guard off.                                                                                    | Breaks `NoValueToAttacker`, 5 states: an agent moves `sX` to the query form, and the token lands in the web address, where the host reflects it in hex. |                 |      |
| `MCAgentAddsHosts`       | Mutant: an agent adds hosts.                                                                                               | Breaks `NoValueToAttacker`, 5 states.                                                                                                                   |                 |      |
| `MCAgentAddsApps`        | Mutant: an agent gives a secret to the app.                                                                                | Breaks `AppOnlyGranted`, 2 states.                                                                                                                      |                 |      |
| `MCNoHostCheck`          | Mutant: the swap does not check the secret's hosts.                                                                        | Breaks `ValueOnlyToBoundHosts`, 3 states.                                                                                                               |                 |      |
| `MCNoDirChecks`          | Mutant: no SNI and Host checks (421).                                                                                      | Every property holds.                                                                                                                                   | 127,416         | 11 s |
| `MCDialByHost`           | Mutant: no SNI and Host checks, and the request goes to the Host field's host.                                             | Breaks `NoValueToAttacker`, 3 states.                                                                                                                   |                 |      |
| `MCKeyNoValue`           | Mutant: the token cache key without the value.                                                                             | Breaks `NoValueToAttacker`, 9 states.                                                                                                                   |                 |      |
| `MCInjectTrace`          | Mutant: inject on TRACE and OPTIONS.                                                                                       | Every property holds.                                                                                                                                   | 127,416         | 9 s  |
| `MCInjectTraceShort`     | `MCInjectTrace` with a value under 8 characters.                                                                           | Breaks `NoValueToAttacker`, 3 states.                                                                                                                   |                 |      |
| `MCScrub`                | Hosts reflect at the member's place in raw, URL and base64 (A3 off).                                                       | Every property holds.                                                                                                                                   | 127,416         | 7 s  |
| `MCNoScrub`              | `MCScrub` with the scrub off.                                                                                              | Breaks `NoValueToAttacker`, 3 states.                                                                                                                   |                 |      |
| `MCHex`                  | Known limit: a host reflects at the member's place in hex.                                                                 | Breaks `NoValueToAttacker`, 3 states.                                                                                                                   |                 |      |
| `MCShortRaw`             | Known limit: a value under 8 characters reflected raw.                                                                     | Breaks `NoValueToAttacker`, 3 states.                                                                                                                   |                 |      |
| `MCSplit`                | m2 has an OS user; a2 starts as u2 only after the proxy holds the tie.                                                     | Every property holds.                                                                                                                                   | 182,937         | 9 s  |
| `MCNoTieWait`            | Mutant: a2 starts as u2 before the proxy holds the tie.                                                                    | Breaks `NoForeignUse`, 4 states.                                                                                                                        |                 |      |

Times: 4 TLC workers on Nil's desktop, 2026-12-04, after the fix of F2. A red model stops at its first violation; the states column shows the trace length.

**A deeper run** (`BUDGET=3`, 4 workers, Nil's desktop, 2026-12-04, after the fix of F2):

| Model         | Result                | Distinct states | Time    |
| ------------- | --------------------- | --------------- | ------- |
| `MCSingle`    | Every property holds. | 5,317,245       | 4.9 min |
| `MCFormFixed` | Every property holds. | 5,317,245       | 8.3 min |
| `MCScrub`     | Every property holds. | 5,317,245       | 5.1 min |
| `MCSplit`     | Every property holds. | 8,203,464       | 7.0 min |

`check.sh` fails when a model does not end as expected. When the code fixes a finding, its model holds, `check.sh` fails, and the spec changes with the code, as it did for F1 and F2.

Witnesses (each must be reachable, in `MCWitness`): `W_ValueReachesApi` (a member's value reaches `api`), `W_TokenReachesApi` (a token reaches `api`), `W_SentUnlisted` (the proxy sends a value to a host the store no longer lists, before the push; still bound, so no violation), `W_SplitConn` (a connection from u2 gets m2's set), `W_AppGranted`, `W_EvilTerminated` (the proxy ends TLS for `evil`, listed by an agent's own secret).

## What it proves

| Property                | Claim                                                                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NoValueToAttacker`     | No attacker principal holds a member's value or a token got for one.                                                                                                                                                           |
| `ValueOnlyToBoundHosts` | A member's value, or its token, reaches a host only if a principal with show rights bound that host to the secret. A value that principal wrote into a row with an exchange reaches only the token host: it is the app secret. |
| `AppOnlyGranted`        | The app holds a member's value only if a principal with show rights gave the secret to it.                                                                                                                                     |
| `NoForeignUse`          | A connection from m2's OS user never injects m1's own secret.                                                                                                                                                                  |

## Findings

- **F1, an owner sends a member's secret to a host of its choice** (task 5fb58a38, fixed). The member secret routes admit an owner, and the update let any human add hosts and change the exchange. The owner listed a host it controls, or set an exchange whose token address is there; a Test press, or any agent's request with the member's placeholder, sent the value there. Section 1 says an owner never reads a member's secret. The fix (Nil, 2026-12-04): only a caller with show rights on the scope widens a secret (`secrets.ts`, `mayWiden`), so an owner on a member's secret has the agent rules. `MCOwner` and `MCOwnerLeak` hold; `MCOwnerWidens` keeps the old rules and breaks.
- **F2, an agent moves a member's secret to another header** (task 77565852, fixed). The store let an agent switch between the authorization form and any named header. The member vouched for the place they chose, not for a header the host logs or shows (the reason the query form move was refused). A host that reflects that header in an encoding the scrub does not know gives the value to the agent. The fix: only a caller with Show changes a saved secret's form (`changeForm`, 403 `secret_form_change_refused`). `MCFormFixed` holds; `MCFormSwitch` keeps the old rules and breaks. The authorization form also swaps a placeholder in the Basic user name, and Nil ruled (2026-12-05) that the member's vouch covers it: `VouchBasicUser = TRUE` is the code. `MCBasicUser` shows what that rests on: without the vouch it breaks in 3 states.

## Guards that the properties do not need

- **The SNI and Host checks (421).** The evidence is the code: the proxy checks the secret's hosts against the CONNECT host, dials the CONNECT host, and writes the forwarded Host from it. `MCNoDirChecks` holds by construction (with `DialByHostHeader` off, the SNI and the Host field change no state: it has `MCSingle`'s states). `MCDialByHost` shows what the code reading rests on: a proxy that sent the request to the Host field's host would leak. The checks stay as defense in depth.
- **TRACE and OPTIONS.** `MCInjectTrace` holds with values of 8 or more characters: the raw echo is scrubbed. With a shorter value (`MCInjectTraceShort`) it leaks, so the rule carries the short values saved before the minimum length.

## Assumptions

- **A1.** TLS to the service authenticates the host name: the proxy checks the system roots with the office CAs removed (`material.ts`, `withoutOfficeCas`). DNS and the company proxy are honest.
- **A2.** The attacker does not read the office's files: the store, the placeholder key, the CA key and an app's environment. Section 4 of the design concedes that an agent that reads them on purpose reads the values; the model leaves that path out.
- **A3.** An honest host does not send a value back from the place the member set (the member's vouch, section 2.5). The configs say in which encodings it reflects at the member's place and at other places.
- **A4.** Placeholders are bearer strings that every agent holds: the model gives every agent every placeholder, so reissue changes nothing it checks.
- **A5.** A secret request's form shows the proposed hosts, and the member who saves it binds them; a person never binds `evil`. A member who writes a value (a rotate, or a save after a delete) binds and vouches for what the row shows: its hosts, its form and its exchange (`SecretsSection.tsx` shows all three). So a row an agent created and the member then fills is the member's choice.
- **A6.** A member's uid tie only grows (`member-os-users.ts`, `memberOsUidTies` keeps the ties file).

## What it leaves out

HTTP framing, chunking and compression (`http1.ts`); WebSocket upgrades; the never-list (it keeps the engines' traffic out of TLS, it does not decide where a value goes); OAuth MCP access tokens (a token for a host the proxy does not end TLS for goes into the engine's header as it is, section 2.1); log masking, backups and exports (B1's tests); timing, expiry and the retired tokens of the cache (the scrub always holds the request's own token); a member's own OS user for m1. Integrity: an agent that rotates a member's secret, or deletes and creates it again (generation 1, so the same placeholder), makes the member's tools send the agent's credential; the model checks secrecy only.
