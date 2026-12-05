# One policy core for every allow/deny decision

Status: slices 1 to 8 built (task 00d83732): rows 2 to 6 decide through `server/policy/`, and the Cedar rules decide them (slice 1 ran rows 3 to 5 in shadow beside the TS rules, slice 2 deleted the TS rules, slice 3 added the data marks on shared text and run messages, slices 4 and 5 ran row 2 in shadow on every guarded route, slice 6 deleted the TS guards, slice 7 ran row 6 (member reach) and the prompt-answer refusal in shadow, slice 8 deleted their TS rules). Section 6 is the code as built. The prototype and its logs are in `internal-docs/evidence/policy-core/`.

Nil, 2026-12-03: "in the current world formal verification is not optional"; on Cedar: "agree on cedar style check, just not sure about cedar". This doc lists the places the server decides allow or deny, proposes one pure decision function that they call, and compares rule languages that a tool can analyse.

## 1. Where the server decides today

Inventory of 2026-12-04 (main at ac98b0d73). The counts are of that commit.

| # | Decision | Where | Form |
| --- | --- | --- | --- |
| 1 | The capability set of an identity: 5 scopes, 53 capabilities, cut by the access stop, the privileged flag, app inheritance, token limits and the member's pack | `server/identity/index.ts`, `member-pack.ts`, `shared/agent-access.ts` | constant lists + functions |
| 2 | HTTP stage 1 (capability) and stage 2 (resource guard) | `server/identity/dispatch.ts`, `guards.ts`, `server/routes/table.ts` | route table + guards over `GuardDeps` |
| 3 | Token areas and the replies-only rule | `shared/api-token-limits.ts` `routeAllowedByLimits`, `server/routes/executor.ts` `authorizeRoute` | `tokenArea` per route + inline rule |
| 4 | Pack fit and the member and agent ceilings: a sender with a pack writes only to agents that fit inside it | `shared/pack-fit.ts` `fitsInside`, `server/identity/agent-fit.ts`; a second site at enqueue, `server/message-queue.ts` `agentSendDoesNotFit` | table + predicate |
| 5 | The trust label on delivered text (same manager, privileged, limited, replies only): an agent follows a message because of it | `shared/identity.ts` `AgentSenderTrust`, `formatAgentSenderPrefix` | function |
| 6 | Member reach: a member with their own OS user reaches no office-user process | `server/identity/member-reach.ts` (`REACH_TABLE`, `WS_REACH`) | table + predicate |
| 7 | Route preconditions on live state (revive last room, invite and session ownership, last owner, webhook target, Enterprise lock) | `RoutePrecondition` in `table.ts` | named checks |
| 8 | Checks inside handler bodies on the record the handler changes (post ownership, office-scope accounts, own records) | `fail(403, …)` in about a third of `server/routes/handlers/` | inline |
| 9 | Room access, and the room filter on the WebSocket (per event, per session) | `guard-deps.ts` `hasRoomAccess`, `isomux-office.ts` `roomAllowedForSession` and direct `buildLiveGuardDeps()` calls | predicate |
| 10 | Who sees what: event audiences, and cron, webhook, app and task visibility | `server/events/`, `cronjob-visibility.ts`, `webhook-visibility.ts`, `office-access-policy.ts` | facts + pure predicate |
| 11 | Chat commands: the token area of a command's twin route | `server/command-areas.ts` | table read from the route table |
| 12 | Which process may use an agent's token: the OpenCode broker, the Codex folder MCP endpoint | `backends/opencode/authority-broker.ts`, `folder-mcp-endpoint.ts` | peer and agent-type checks |
| 13 | Secret proxy: which connection may swap which secret; app secret grants | `secret-proxy/proxy.ts` `mayUse`, `secret-store.ts` | predicate on peer uid |
| 14 | Folder rules of the folder and web stops | `agent-folder-rules.ts`, `office-access-policy.ts` (`spawnAccessRefusal`, `cwdFolderRefusal` and others) | path predicates |
| 15 | App hosts: origin, sign-in, preview grants, who opens an app | `app-auth.ts`, `app-preview-grant.ts`, `office-access-policy.ts` `canUserAccessApp` | predicates |
| 16 | Outside senders: which Discord and WhatsApp sender reaches which agent (route match, bots, own-bot drop), webhook deliveries | `server/discord/inbound.ts`, `server/whatsapp/`, webhook routes | route rules |
| 17 | Devices: browser extension tabs (modelled in `formal/browser-grants`), computer companion, pairing, office pages an agent may open | `browser-extension-service.ts`, `computer-service.ts`, `device-pairing.ts`, `browser-office-gate.ts` | protocol checks |
| 18 | Sudo and secret requests: who answers an ask | `sudo-requests.ts`, `secret-requests.ts`, `step-asks*.ts` | predicates |
| 19 | Sign-in, WS upgrade, invites, sessions, owner recovery | `auth-middleware.ts`, `admin-socket.ts` | authentication |
| 20 | Usage caps | `member-usage-cap.ts`, `cron-agent-limits.ts`, `message-queue.ts` `enqueueCapRefusal` | limits |
| 21 | Safety hooks on tool calls | `server/safety-policy.ts` | command parsing; not a boundary (security audit) |

What the inventory shows:

- HTTP goes through one function, `authorizeRoute`, but it runs five rule layers (rows 3, 2, 4, 6, then 7), and row 8 adds checks after it. The WebSocket, visibility, and rows 12 to 18 decide in their own modules.
- The rules live in at least six tables and dozens of predicates. The TLA+ authority model (`formal/authority/Authority.tla`, on branch `t-46e0b8e5`, not yet in main) copies them by hand; its conformance test compares constants, not rules.
- Rows 10 and parts of 2 already use the target shape: a fact record, then a pure predicate (`cronjobFactsFor` then `cronjobVisibleTo`). Cedar calls that entities plus policies.

## 2. The proposal: one decision function

```ts
// server/policy/core.ts
type Decision = { allow: true } | { allow: false; code: string; rule: string | null };
function decide(req: { principal: Principal; action: Action; resource: Resource; context: Context }): Decision;
```

- **Pure.** `decide` reads only its argument. A fact loader (`server/policy/facts.ts`, `GuardDeps` grown up) builds the records from live state.
- **What it answers:** "may this principal do this to this resource". In scope: rows 1 to 6, 8 to 11, 13 to 16 and 18. Rows 12 and 17 establish who the principal is, as row 19 does; after them the request goes to `decide`.
- **Out of scope, with the reason:** row 7 is state integrity (the last owner, a live room), not authority, and it answers 409, not 403: it stays a precondition. Row 20 limits how much, not who; it stays with the rate limits. Row 21 is a command filter, not a boundary. The control plane of Hosted has its own authorization code.
- **Several decisions per request.** A row 8 check reads the record that the handler then changes, so the handler calls `decide` on that same record. One request can make more than one decision.
- **One envelope.** `decide` returns the rule that decided (Cedar returns the policy ids; a default deny names none). A TS map turns that into the HTTP status and code, with the non-leak 403 of `guards.ts` (`FORBIDDEN`) as the default for "no permit". A hidden resource and a missing one stay the same answer. A deny by `facts-invalid` (below) is a bug, not a refusal: the loader and the rules disagree, for example after a seventh stop is added in TS. It gets its own code and an error log line, never the silent 403.
- **One log line per decision** (principal kind, action, resource kind, allow or deny, rule). The trace checking of task 06452ac6 reads this one stream; it must expect several lines per request.
- **Invariants live in the rules.** An analysis checks a rule over every value the schema allows, and a Cedar schema cannot bound a number. So each family gets one `forbid` policy, `facts-invalid`, that denies a request whose facts no office can hold (a stop is one of six; a folder exists exactly at folder and web; a level is 0, 1 or 2). At run time it is the loader's check, and it fails closed; in a proof it is the hypothesis. The run time and the proof read one text (section 4, item 3). It is still a hand statement of TS facts (`AGENT_ACCESS_STOPS`, `stopHasPack`, `stopHasFolder`); the shadow (before a family switches) and the tests check it against the TS.
- **Precomputed facts are lookups.** To keep the JSON small, the loader may pass a fact as a context flag ("this agent wrote to this token"). Such a flag is one raw lookup (one membership or one field), never a condition; the condition stays in Cedar, where it is proved.
- **Labels.** The trust label (row 5) has four values, and `decide` answers allow or deny. So each label is one action (`label.sameManager`, `label.privileged`, `label.limited`, `label.repliesOnly`), and the delivered label is the most trusted one that `decide` allows.

## 3. The rule language

| | Cedar in the server | TypeScript core |
| --- | --- | --- |
| Where rules live | `.cedar` files, with the properties beside them | TS tables and predicates in `server/policy/` |
| What runs | Cedar's Rust evaluator, compiled to WASM (`@cedar-policy/cedar-wasm`, Apache-2.0) | TS |
| What a tool proves | Each property over all inputs, and each rule change (`implies` both ways names every request it opens or closes), with no test to write per property | Bounded exhaustive checks, which someone writes per rule (section 4, item 2) |
| Cost | 4.4 MB WASM that ships with every release to self-hosters (no native build); 0.25 to 0.45 ms per decision with a slim fact slice (section 4, item 5); a second language | None new |
| Analysis limits | No loops or recursion: per-area conditions are generated | None |

A third shape, Cedar as a checked copy beside TS rules, is the state of each family during step 2 below. As an end state its only tie to the running code is a differential test, and item 2 shows a weak one passes a wrong rule. Not recommended.

What Cedar's verification covers, and what it does not:

- The Lean model in `cedar-spec` is the specification. Proved about it: a satisfied forbid denies, a request with no satisfied permit is denied, the validator is sound, and the symbolic compiler (SymCC) and its checks (equivalence, implication) are sound and complete against it.
- The Rust evaluator (also in the WASM build) and the Rust SymCC that `cedar symcc` runs are ports. Cedar ties them to the Lean model by differential random testing (`cedar-drt`, including the `symcc-term-drt-*` targets), not by proof. Running the Lean SymCC in CI is possible; unchecked.
- cvc5 is trusted: an UNSAT answer is not checked.
- Hand-made links stay: the translation of each TS rule to Cedar (shadow mode checks it), the fact loader (it maps live state to facts; `facts-invalid` checks the facts' shape, not their truth), the precomputed context flags, and the properties (each a hand copy of a TLA+ property).

Other options, set aside: OPA / Rego (no verified evaluator, no equivalence or implication check), OpenFGA / Zanzibar (relationship tuples suit rooms and managers, but no analysis, and a separate service), rules written in Lean (no path from Lean to the TS server), AWS Verified Permissions (a cloud call per request does not fit self-hosted offices).

## 4. Prototype

`internal-docs/evidence/policy-core/`. Cedar 4.15.0 (WASM in Bun on auntie-2); `cedar symcc` 4.15.0 with cvc5 1.4.2 on the desktop.

1. **Pack fit in Cedar.** `fit/gen.ts` writes `fitsInside` (`shared/pack-fit.ts`) as two Cedar policies, one condition per token area, plus `facts-invalid`. `fit/diff.ts` compares it with the TS rule: 0 mismatches on 20,000 random pairs, and 0 on 46,656 per-area pairs (every area at every sender and target level, with every stop, ceiling, sender kind and room shape) (`fit/diff*.txt`).
2. **Bounded tests against proofs.** `fit-mut.cedar` drops the room-chat exception (a sender needs only read in room chat). The 20,000 random pairs miss it; the per-area pairs find it (34 mismatches); `symcc equivalent` finds it in 0.04 s. So a TS core can catch this mutant too, with an exhaustive test written for the rule's shape. Cedar catches it with no such test, and proves the result for all inputs.
3. **Properties.** Each in under 0.05 s (`fit/symcc.txt`): the fit rule never errors; never fits an agent above the sender's ceiling; never fits an agent outside a room-limited sender's rooms. Without `facts-invalid`, "an agent never fits an agent with a folder" failed with a chat agent that has a folder, and the mutant's counterexample had levels of -1: values no office has. With `facts-invalid` the property holds, and the mutant's counterexample is the real case: a sender with read in room chat, a folder agent with write there.
4. **A known finding, reproduced.** `replies/` writes the token-area and replies-only rules of `authorizeRoute`. The property "a replies-only token reaches an agent only as a reply" holds for send and set-instructions, and fails for memory write, with a replies-only token that has memory write (`replies/symcc.txt`). That is task df0026db, which the TLA+ model found by searching states (fixed since, with task 1e0d0e5f). I wrote the property knowing the finding; the point is that one query of a few milliseconds shows it.
5. **Cost** (`fit/bench.txt`). The fit decision: 0.41 ms, 0.63 ms with request validation. A room guard with 20 rooms as entities and 50 tokens the agent wrote to: 2.2 to 2.9 ms. The same guard with a slim slice (rooms as strings, the one "wrote to this token" fact as a context flag): 0.24 to 0.46 ms. The cost is the JSON at the WASM boundary, so the loader sends only what the rules read. A route call makes one to a few decisions: fine. The WebSocket room filter and visibility run per event and per session: not fine as they are.

## 5. Recommendation: Cedar in the server

Cedar proves each rule property and each rule change over all inputs, with a checker whose method is proved sound and complete in Lean. A TS core gets bounded tests that someone writes per rule. The cost is the WASM dependency, about 0.3 ms per decision, and a second language.

The plan, one rule family at a time, first proof in the first task:

1. **First slice.** `decide` and the loader for token areas, replies-only, pack fit and the trust label (rows 3, 4, 5), TS rules behind them. Cedar runs the same family in shadow: both run, TS decides, and a mismatch fails the tests and is logged in production. The properties live in the repo beside the rules, and `cedar symcc` runs in CI on the desktop: a failing property fails the merge. Per action, CI also runs `always-denies` on the family with `facts-invalid`, and it must come back DOES NOT HOLD: a `facts-invalid` that denies everything would make every property hold with no meaning. Ship the first properties (below) with this slice.
2. **Switch the family** when shadow has run clean, and delete its TS rules.
3. **Next families**, each with the same shadow harness before its old path goes: route guards (2), member reach (6), handler checks (8), chat commands (11), secrets (13), folder rules (14), app hosts (15), outside senders (16), asks (18). Existing tests passing is not enough for a family whose tests are thin; shadow is the check.
4. **Hot paths last:** room access (9) and visibility (10). Options then: Cedar's type-aware partial evaluation per viewer, or a cache keyed on fact versions. Measure first.

Properties for the first slice, each a single-request mirror of a TLA+ property:

- A replies-only token reaches an agent only as a reply, writes in no full-access area and manages no agent (df0026db, 1e0d0e5f).
- A sender with a pack writes to no agent above the pack's highest stop (`PackCeilingHolds`), and to no agent that does not fit.
- Text from a limited agent or a replies-only token is labelled as data.
- Every rule change: `implies` in both directions, so a review sees each request it opens or closes.

Later families add: an agent below Standard is never allowed a shell, a spawn, a manager change, a schedule or a webhook (`BelowStandardHolds`); only a member's browser session changes an agent's access (`OnlyMembersSetAccess`), and only an owner's makes an owner (`OwnerMadeByOwnerSession`).

Cedar checks each decision over all inputs; the TLA+ authority model checks chains of steps. With one core, the model's guards copy one source, and the trace checking of 06452ac6 reads one log.

Not proved by this: that the loader's facts and context flags are true, what a shell does once allowed, the engines' tool lists, and the OS boundaries of per-member users.

If Cedar is not chosen, step 1 still stands without the shadow and symcc parts: `decide` gives one choke point and one log stream, and each family gets exhaustive tests of its rule's shape plus the TLA+ trace checking.

## 6. As built

- `server/policy/core.ts`: the fact types, `decide`, `onDecision` (no subscriber yet) and `agentSenderLabel`. `facts.ts` is the loader; `cedar.ts` the engine (one preparsed set per action: a policy whose action scope leaves an action out never applies to it, and fewer policies make a call about twice as fast); `policy-events.ts` the record of failures.
- Actions: `route.call` (token areas and replies-only: `authorizeRoute`), `route.area` (the same areas without the replies-only rule for agents: the MCP tool list, chat command areas), `agent.fit` and `agent.write` (`identityFitsAgent`, `agentWriteRefusal`, the queue's `agentSendDoesNotFit`), `label.text.plain` (the data mark on a token's or a member's text: it shares the fit permits), `agent.place` (`agentStopRefusal`), the three `label.agent.*` actions (`agentSenderTrust`), `label.shared.plain` (`writesAsData`: the data mark on a board task and a room chat or 1:1 chat post) and `label.run.plain` (`runMessageIsData`: a schedule run message). Row 2 (`route-guard.ts`): `route.guard` (stage 1 and the route's guard). The rules are `server/policy/rules/*.cedar`.
- `decide` answers with Cedar: an allow lists its permits, a deny names the first forbid that fired (code `forbidden`), both sorted by id. A `facts-invalid` forbid wins over the others (code `policy_facts_invalid`). No loaded rules, a Cedar exception, or a rule that errored is a deny with code `policy_engine_error`: Cedar skips a policy that errors, so a skipped forbid would let the request through. Both failure codes are recorded and logged once per key; `authorizeRoute` and `runAuthorize` answer them with 500, the other sites refuse, and a label falls to `limited`. The test preload fails a test that recorded one.
- The rules load once per process: the office's main process at boot, and it refuses to start when they do not load (every decision would deny); any other process at its first decision.
- Facts come from server state and the route table; a request value enters only through a parser that accepts only valid values (`facts.ts`).
- Proofs: `scripts/policy-proofs.ts`, the `policy proofs` stage of CI (`internal-docs/testing-guide.md`). `never-errors` takes one policy, so it runs per policy of each action.
- Row 2 (slices 4 to 6): `runAuthorize` makes one `route.guard` decision per request on a guarded route (`authorizeGuard`): an allow passes, a deny is the non-leak 403. Each route names its guard by id (`RouteAuth.guard`, a key of `GUARD_FACTS`, so the type checker refuses an id with no rule), and `rules/guard.cedar` has one permit per id. `GUARD_FACTS` in `route-guard.ts` names, per guard id, the context facts its permit reads besides the four every request carries, and the loader (`loadGuardFacts`) computes only those: a killed agent's lookups parse `agent-history.json`, and the app and webhook lookups throw on a damaged registry. A throw propagates to `runAuthorize`: a damaged registry's `registry_corrupt` error becomes the answer, with the registry's recovery advice, for every caller of that route (as the handlers and the list routes answer it); any other throw is a 500 `internal`. `guardAllows` asks one guard alone for a handler (who reads an agent's logs, who manages a schedule). `passesRouteStageOne` (`dispatch.ts`) stays for the OpenCode broker, which asks stage 1 with no request. The tests compare the rules with a frozen copy of the TS guards (`server/test-support/guards-frozen.ts`); a rule change edits that copy in the same commit.
- The room answers are facts, not rules: `agentRoomAccess`, `paramRoomAccess`, `bodyRoomAccess`, `bodyTargetRoomAccess`, `killedRoomAccess`, the app, webhook and cronjob room answers (read only for a room-limited caller, as the TS asks) and `sharesMemberRoom` are `hasRoomAccess` on the room the TS resolves (`resolveRoomId`), and `cronRunVisible` is `cronRunVisibleTo`. They are the answers of rows 9 and 10, which move last (section 5): the tests do not check them, the properties treat them as free inputs, and rows 9 and 10 replace them. Every branch around them is in the rules.
- Row 2 properties: stage 1; an app with no owner agent passes only `appScope`; no owner reach for a room-limited token or a cron run; `officeOwner` only for an owner's session; a member or a token passes a room-gated guard only with the room answer; an ordinary agent resets only itself and kills only an agent it spawned; a cron run reaches no agent's controls and messages an agent only for its job's creator; a room-limited token or a cron run passes an owner guard only through its own arm; a killed agent's conversation only for an owner or its own member; an owner's proxy creates only a member.
- Cost of a `route.guard` decision (measured in shadow, slice 5, Bun on auntie-2, 300 calls each; slice 6 removed the TS guard beside it): a decision not in the answer cache takes about 1 ms on a kind B route (messageSend for a member 1.04 ms, a webhook route 0.84 ms) and on a kind A route (1.04 ms, from 0.69 ms in slice 4: the context has 29 facts now); a cached one 0.01 ms. A log read of a killed agent adds two parses of `agent-history.json` (545 KB): 5 to 7 ms.
- Slice 3 switched the two data marks with no shadow: their facts have 120 values, and a test checks every one against a frozen copy of the TS rules. Each next family runs in shadow beside its TS rule first, as slice 1 did.
- Row 6 (slices 7 and 8): `reach.call` is one call of `reachRuleRefusal` (`identity/member-reach.ts`), so one decision point covers the executor's route check and `agentReachRefusal` (terminal frames, a command's Run, the prompt check). `prompt.answer` is `promptAnswerRefusal`, one decision: a message answers no pending prompt when it comes through MCP, when its text is marked as data (the `label.text.plain` answer the handler already made), or when the agent row refuses. Slice 7 ran both in shadow beside the TS rule; slice 8 deleted the TS rule, and the tests compare the rules with a frozen copy of it (`server/test-support/reach-frozen.ts`), status, code and message included. `REACH_TABLE` and `WS_REACH` stay the route data (as `tokenArea` is for `route.call`). The loader (`server/policy/reach.ts`) makes the old TS rule's lookups, in its order: for an actor without its own OS user only `reachActor` and `memberIsolated`; the agent, same-OS-user and killed-agent lookups only for an isolated actor on a row that reads them. A `policy_facts_invalid` or `policy_engine_error` deny is a 500 with no message on a route, and on a command's Run (`commandRunRefusal`); the terminal and the prompt check refuse. Any other deny is the 403 `member_reach`: the refusal message stays in TS as a map on the facts, in the old rule's order (no row, then a gone agent, then the row's kind). Rules: `rules/reach.cedar`; properties: an isolated actor passes an agent row only on its own or a same-OS-user agent, no owners, refuse or no-row route, only open rows when its agent is gone, only the open keys of another's agent, a spawn or revive only of an agent it manages, and no room folder; a prompt is never answered through MCP or by text marked as data. That an actor without its own OS user passes every row is a lower bound, which a property cannot state: the grid in `reach.test.ts` checks it on every row kind. Cost (Bun on auntie-2, 300 calls each): a `reach.call` decision not in the answer cache 0.37 ms for an actor without its own OS user, 0.45 ms for an isolated one; a repeated one, as each `terminal_input` frame of one terminal, hits the answer cache: 0.006 ms.
- What stays TS after row 6 switched: the constant `refusePromptAnswer: true` of the admin socket and the browser share (`isomux-office.ts`), and the device marker of a member's pack reply (`agent-manager.ts`, `isRepliesOnlyDevice`).
