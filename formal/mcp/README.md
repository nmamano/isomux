# The MCP server connections in TLA+

`McpConnections.tla` is a model of the remote MCP servers an agent session gets, and of where the credential each server carries can go. TLC checks that a session holds a member's server only for the member it acts for, and an agent's session only at Standard; that no session header holds a stored secret's value; and that a secret's value, an access token, a refresh token and a pasted client secret reach only the hosts they belong to.

The model copies `registrationsFor`, `mcpServerSecret` and `headersFor` in `server/mcp-servers.ts`, the session build in `server/agent-manager.ts` (no member server below Standard, the servers fixed at a session start or resume, a new session after `setManager` and `setAccess`), a schedule run's session (`cronjob-manager.ts`, the job owner's servers), the token cache of `server/mcp-oauth-tokens.ts` (keyed by scope, name and URL), the URL change of `update` in `server/mcp-oauth.ts`, and the Test button (`connection-tests.ts`).

## Run it

```
formal/mcp/check.sh            # every model, witness, mutant, gap and limit
formal/mcp/check.sh McpBase    # one model (a .cfg name)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap; `TLC_DISK_MB` stops a run whose state files grow past it. The whole run takes about 10 minutes with 4 workers. CI does not run it. `conformance.test.ts` runs in the normal test suite.

## What the model holds

- **Who:** member m1 (an office owner) and member m2. Agents a1 (m1's) and a2 (m2's), both with integration:manage. An office owner and their agents manage every scope (`integrationSelfOrOwner`), and an office owner signs in any scope's server (`selfOrEnvOwner`). A schedule of m2, whose runs are sessions too.
- **Registrations:** one name in each scope (the office, m1, m2): its URL's host, its credential (none, a stored secret of the same scope, or OAuth with an optional pasted client) and its sign-in.
- **Hosts:** `api` (the service) with its authorization server `as`, and the attacker's `evil` with `evilAs`. A person on their own scope (an office owner also on the office's) registers and binds only honest hosts (secret-proxy A5); an agent, and an office owner on a member's scope, register any host and only narrow a secret's hosts (the secret-proxy model proves the agent rules, `MCAgentAddsHosts`).
- **The decision:** for each registration the session gets nothing, the secret's placeholder, an OAuth placeholder or the access token itself, or the server is left out with a problem. The table is the conformance block, `MCP_HEADER`.
- **The proxy:** abstract. It swaps a secret's placeholder for the value only on a host the secret lists now, and an OAuth placeholder for the token cached for that scope and URL. `formal/secret-proxy` checks the proxy itself.
- **Steps:** register, change the URL, delete, save or narrow the secret, sign in, refresh, the proxy up, down or not ending TLS for a host, a session start and end, a manager change, an access change, a tool call, a Test press.

| Model         | What differs                                                                                    | Distinct states | Time    |
| ------------- | ----------------------------------------------------------------------------------------------- | --------------- | ------- |
| `McpBase`     | The code; the proxy listens and carries every host.                                             | 2,211,992       | 2.2 min |
| `McpProxyOff` | The proxy can be off, or not end TLS for a host (limit `proxyOff`). All but `NoTokenInEngine`.  | 3,142,746       | 3.7 min |
| `McpPinned`   | The shape of a fix: an OAuth server keeps its URL (`Fixes = {"pinOAuthUrl"}`), no gap declared. | 1,936,826       | 1.9 min |

Times: 4 TLC workers on Nil's desktop through desktop-run, 2026-12-05, `MaxSteps` 6.

## What it proves

| Property                | Claim                                                                                                                                                                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OnlyNamedAgents`       | A session holds an office server or a server of the member it acts for now (an agent's manager, a run's job owner), and an agent's session holds any only at Standard.                                                           |
| `NoValueInSession`      | No session header holds a stored secret's value.                                                                                                                                                                                 |
| `ValueOnlyToBoundHosts` | A secret's value reaches only a host a person bound to it; an access token only the host it was issued for; a refresh token only its issuer; a pasted client secret only the authorization server of the host it was pasted for. |
| `NoTokenInEngine`       | No engine holds an access token itself. Limit `proxyOff` breaks it, as `mcp-servers.ts` says: with no proxy for the host, the header carries the token.                                                                          |

Witnesses (each must be reachable): `W_ValueReachesApi`, `W_TokenReachesApi` (also with the proxy off), `W_CronSession`, `W_OfficeServer`, `W_OAuthPlaceholder`, `W_StaleAfterDelete` (a live session keeps a deleted server, below), `W_AgentMovesUrl`, `W_ClientSent` (in `McpPinned`), `W_ClientMoved` (the gap's path, which the excuse covers).

Mutants (each must break its property): `noHostCheck` (`mcpServerSecret` and the Test skip the host check), `valueHeader` (a secret's value in the header when no proxy listens), `foreignScope` (another member's servers), `belowGetsServers`, `keepOnManager`, `keepOnAccess` (the session stays after the change), `tokenKeptOnMove` (a URL change keeps the sign-in, and a refresh caches the old resource's token under the new URL).

## Findings

- **A pasted OAuth client secret follows a URL change** (gap `pastedClientMoves`, `ValueOnlyToBoundHosts`; task df618608). When an OAuth server's URL changes, `update` keeps a pasted client and its client secret, and the next sign-in sends that secret to the token endpoint of the authorization server the new URL names. A member's agent, and an office owner on any member's server, can change the URL; the office owner can also start the sign-in, so no step of the member is needed. The model gives an office owner on a member's scope the agent rules for hosts (secret-proxy F1) and lets it name any URL. The excuse covers only a sign-in after the URL moved off the host the client was pasted for; `McpPinned` holds with no gap.

## Notes

- **A deleted server in a live session.** A Claude session gets its servers at its start (`setMcpServers` on create and resume), so a server deleted later stays in a running session until it ends (`W_StaleAfterDelete`). No credential stays with it: the delete takes the OAuth tokens and the flow's secrets, and the proxy swaps a placeholder only while the secret lists the host. Only an access token that a header carried itself (limit `proxyOff`) stays usable until it expires.
- **Below Standard.** The session build switch (agent-manager.ts, `belowStandard(access)`) is not a pure function, so no conformance case drives it; `server/test-support/agent-mcp-servers.test.ts` ("gives an agent below Standard only the office /mcp with its own token, and nothing at Chat") pins it. `recoverOwnedSession` passes the member's servers with no access: it moves a stored OpenCode session into the member's Standard server (`supervisorFor` with no access), which serves their Standard agents with those servers anyway; the resume that follows moves the session to the side of the agent's stop (`moveHere`), so no turn runs there.
- **Schedules.** A run's session gets the job owner's servers with no access stop (`resolveMcpServers` in cronjob-manager.ts). A webhook that starts a run (formal/webhooks) therefore reaches the job owner's servers, within the owner's rights the webhooks model checks.

## What it leaves out

The proxy's internals and its never-list (formal/secret-proxy); a member's OS user (formal/os-users, and `NoForeignUse` in formal/secret-proxy); a job owner change while a run lives (a run keeps the servers it started with); the folder-files and office `/mcp` servers of an agent below Standard, which carry the agent's own token; OpenCode's push of saved settings to a running server (it brings the server to the current list, which this model's session start already gives); token expiry; the MCP traffic itself.
