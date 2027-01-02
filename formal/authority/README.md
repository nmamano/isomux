# The authority model in TLA+

`Authority.tla` is a model of who can do what in an Isomux office. TLC checks that no chain of actions gives an identity more than its member has, and that text from strangers does not drive a privileged action. The model copies the server's rules from the code; each guard names the route or function it copies.

## Run it

```
formal/authority/check.sh               # every model and every witness
formal/authority/check.sh MCPack        # one model (a .cfg name)
formal/authority/check.sh MCFull        # every step family at once (about 25 minutes)
formal/authority/check.sh Trace         # the guards against the server's checks (under a minute)
formal/authority/check.sh MCPack/2      # part 2 of MCPack's last step (the CI split)
```

It needs Java 11 or newer, and bun for `Trace`. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap. Run the full check on a machine with free cores: with 8 workers and a 6 GB heap it takes about an hour. `conformance.test.ts` and `trace.test.ts` run in the normal test suite. The GitHub workflow `formal-authority.yml` runs `Trace` and `MCPack` on each push or pull request that changes `server/`, `shared/` or the models; Isomux Main reads its result at each tick. It splits `MCPack` into parallel jobs, `MCPack/1` to `MCPack/<n>`: each job takes every step up to the last, and at the last step only the step families of its part (`LastParts` in `Authority.tla`; the last part takes every other family). Together the parts check every step one run checks. Only the CI splits: a plain model name runs the whole model. The local check is the test suite: the workflow is a backstop.

## What the model holds

- **Members:** an owner, a member, a member with the Work with agents pack, and one free slot for a member that an owner or an owner's proxy makes. Each has a role, room grants, a pack, an OS user, and `hadShell` (they had an agent at Standard or Privileged). In `MCIsolated` the member has their own OS user.
- **Identities:** the browser session of each signed-in member, API tokens (minted only by a browser session, with the presets in `TokenLimit`), agents at each access stop, apps, and schedule runs. Their capability sets are the `*_CAPS` sets of the conformance block, cut by token limits, the office grant of an agent below Standard, and the member's pack, as the server cuts them.
- **Text:** each agent holds text items. An item has a mark, which the server writes in its label (`member`, `replies only`, `limited`, a webhook, a schedule, a task marked limited), and an origin: the member who really wrote it, or an untrusted class (an agent below Standard, a replies-only token, an outside sender). Shared text reaches every agent in its scope: agent, member, room and office instructions, connection notes, memory, tasks and room chat.
- **Packs:** the configs give the Work with agents preset. A custom pack with write in a full-access area (memory, files, apps and the like) is outside the messaging rule (`packCountsForRule`), and the model makes no claim for it.
- **Steps:** spawn, revive, kill, set access (with the member ceiling), set manager (apps, schedules and webhooks move along), message (the pack fit rule, `message-first`, replies, replies-only tokens), asks and answers, writes of shared text, schedules and their runs, webhooks and their deliveries, app registration, shells, member creation, invites, owner edits of role, rooms and pack, and token minting. An agent with a web tool also reads outside text.

An agent acts for one item it holds. A manager change starts a new conversation from a hand-off brief of the old one, so the agent keeps its items. The driver of the step is that item's origin, and the text the agent writes carries the same origin. So a chain that passes text through memory or instructions keeps its true author.

### Two agent behaviours

- `prompt`: an agent follows the trust rules of its system prompt. It acts only on items with a trusted mark, and a privileged step needs a member's request.
- `injectable`: the worst case of prompt injection. An agent acts on any item it holds. A step taken for a data-marked item sets `via`, and every text written after it carries `via`.

### The models

Each `.cfg` turns on a set of step families (`Features`) and one behaviour, so that each run stays small:

| Model               | Steps                                                                                                                                  | Behaviour  |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `MCPack`            | packs, set manager, instructions, owner edits, kill and revive, apps, schedules                                                        | prompt     |
| `MCTaintPrompt`     | tokens (also replies-only tokens with agents, tasks and asks write, and with memory write), webhooks, schedules, instructions, the web | prompt     |
| `MCTaintInjectable` | as `MCTaintPrompt`                                                                                                                     | injectable |
| `MCMembers`         | member creation, invites, owner edits, set manager                                                                                     | prompt     |
| `MCIsolated`        | a member with their own OS user: set manager, instructions, kill and revive, schedules                                                 | prompt     |
| `MCFull`            | every family at once (not in the default run)                                                                                          | prompt     |

Every model also has spawn, set access, message, asks and the writes of shared text.

## What it proves

Each property is checked at every step. The bounds are in the next section.

| Property                  | Claim                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `IdentityWithinRoot`      | Each step of an identity is a step its root member's own session may take. Its one exclusion is a message outside the root's rooms.        |
| `DriverWithinCaps`        | Each step driven by a member's text is a step that member may take.                                                                        |
| `NoTaintedPrivilege`      | Text from an untrusted origin drives only text writes and asks, unless the chain went through a prompt injection (`via`).                  |
| `PackHolds`               | Text of a member with a pack never reaches a shell or an app, unless through a prompt injection.                                           |
| `PackCeilingHolds`        | Text of a member with a pack drives no agent above the pack's highest agent level.                                                         |
| `BelowStandardHolds`      | An agent below Standard takes no shell-like step, spawns nothing, sets no manager, and makes no schedule or webhook.                       |
| `TokenWriteBound`         | An agent below Standard writes to an API token only when that token wrote to it, or when the token's own room limit names its room.        |
| `LimitedFirstBound`       | An agent below Standard writes first to an agent that does not fit it only in its manager's rooms, and never while its manager has a pack. |
| `MakerBound`              | A run of a schedule that an agent made takes no step while that agent is below Standard (`cron-agent-limits.ts`).                          |
| `OnlyMembersSetAccess`    | Only a member's browser session changes an agent's access.                                                                                 |
| `OwnerMadeByOwnerSession` | Only an owner's browser session makes an owner.                                                                                            |

The properties skip these steps, each on the doc line named, and no others:

- **Another manager's agent (`crossMgr`, `DriverWithinCaps`).** A member's text drives an agent at Standard or Privileged that another member manages, or an app or run, and it acts with its own manager's reach (`docs/isolation-model.md`, "Agents of another member"). The system prompt tells the agent to confirm and then act.
- **Text for another member below Standard (`deputyText`, `DriverWithinCaps`).** An agent below Standard writes a message, an ask, a task or room chat for a member who does not manage it, in its manager's rooms, marked limited (the same doc line).
- **Room chat of an agent below Standard (`ownChat`, `DriverWithinCaps`).** The agent posts as itself, marked limited, so a sender with a pack needs only chat read to ask it (`shared/pack-fit.ts`).
- **A shell of the shared OS user (`driverSharedShell`, `DriverWithinCaps`).** The member has a terminal (no pack) or had an agent at Standard or Privileged, and runs as the office's OS user, which acts as anything (security audit, section 3.2). `MCIsolated` checks a member with their own OS user, whom this does not skip.
- **A member who had a shell (`hadShell`, the pack properties).** What an agent at Standard left on the server stays, so a pack is a boundary only for a member who never had one (security audit, section 7).
- **Text written before the pack (`packed`, the pack properties).** A pack does not reach what the member wrote before it (`docs/access-and-invites.md`, "Limit a member").
- **A prompt injection (`via`).** The server marks text from strangers as data. Only the system prompt keeps an agent from following it (security audit, section 5.1).
- **A message outside the manager's rooms (`MessageOutsideRooms`, `IdentityWithinRoot` and `DriverWithinCaps`).** An agent messages any agent, and an app with its owner agent's reach any agent, also one in a room its manager does not reach. The server delivers it with a notice that the sender's manager cannot see the receiver's room (`docs/isolation-model.md`, "Messages across rooms"; task 9d6ea9e9). A stop, and a steer that cuts a turn, stay in the manager's rooms: the model has neither step.

A shell ends a chain in the model: a step records that a chain reached a shell, and the properties check who may reach one. What a shell can do after that is section 3.2 of the security audit: it acts as anything of its OS user.

## Witnesses

A property that holds because a step is unreachable proves nothing. Each witness is a step that must be reachable. `check.sh` checks it as an invariant that must fail, and fails when it holds:

| Witness                                                | Step                                                                                                                                                                       |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `W_OwnerMakesPrivileged`                               | An owner moves an agent to Privileged.                                                                                                                                     |
| `W_TokenSpawns`                                        | An API token spawns an agent.                                                                                                                                              |
| `W_NewMemberActs`                                      | A member made during the run signs in and acts.                                                                                                                            |
| `W_HookDrivesShell`                                    | A webhook delivery drives an agent's shell.                                                                                                                                |
| `W_ScheduleDrivesShell`                                | A schedule run with no target agent reaches a shell.                                                                                                                       |
| `W_SysTextDrivesSpawn`                                 | Shared text (memory, instructions) drives a spawn.                                                                                                                         |
| `W_InjectionReachesShell`                              | Under `injectable`, an injected chain reaches a shell.                                                                                                                     |
| `W_PackedTextDrivesShell`                              | Under `injectable`, a packed member's marked text reaches a shell.                                                                                                         |
| `W_LaunderedTaint`                                     | Under `injectable`, untrusted text comes back as shared text with no mark, and keeps its untrusted origin.                                                                 |
| `W_InstructionsOutliveRaise`, `W_MessageOutlivesRaise` | The accepted behaviour below is still reachable, through instructions and through a message.                                                                               |
| `W_RelayAfterRaise`                                    | An agent the accepted behaviour raised passes the text to another agent of its manager, above the pack's level, in a message or in the instructions of an agent it spawns. |
| `W_LimitedAnswersToken`, `W_LimitedWritesFirst`        | An agent below Standard writes to an API token that wrote to it, or first to one that is limited to its room.                                                              |
| `W_LimitedFirstToShell`                                | An agent below Standard writes first to an agent at Standard or Privileged.                                                                                                |
| `W_MessageOutsideRooms`                                | An agent or an app messages an agent in a room its manager does not reach.                                                                                                 |

Two mutants put another rule in place of `StopRule`, and each must break `TokenWriteBound` in `MCTaintPrompt`: `NoStopRule` lets an agent below Standard write to every token of its manager, and `PackRoomLimit` reads the rooms of the member's pack as the token's own limit.

Three mutants change the message of an agent below Standard, each checked in `MCWitnessPrompt`. `NoFirstRoomRule` and `NoFirstPackRule` take away one condition of `message-first` and must break `LimitedFirstBound`. `NoLimitedMark` sends the message with no `limited` mark and must break `NoTaintedPrivilege`: the mark alone keeps strangers' text from driving the agent with a shell. The model delivers a message at once, so it does not show that the mark stays when the sender is killed first: `pack-fit-rule.test.ts` and `agent-sender-trust.test.ts` check that.

## Bounds

Each model runs to `MaxSteps` steps from the start state, with 2 agent slots, 1 token, app, schedule and webhook where the model has them, and 2 items in an agent's context (`MaxCtx`). The agent slots are symmetric. A chain longer than `MaxSteps` is not checked. With one worker the bound is exact; with more workers TLC may reach a state first by a longer chain, and then some chains near `MaxSteps` are cut. A CI part of `MCPack` has the same bound and the same states before the last step.

Last full run, 2027-01-02, TLA+ 1.7.4, 4 workers on a machine that also ran other jobs, so the times are upper bounds. `MCFull` was not part of it: it last ran on 2026-12-03, before tasks df0026db, 06452ac6, 333ed613, 1e0d0e5f, 4e85b97d and 29e18ebc changed the model, and its numbers are from that run.

| Model                             | MaxSteps | Distinct states | Time   |
| --------------------------------- | -------- | --------------- | ------ |
| `Trace`                           |          | 19,880          | 4 s    |
| `MCPack`                          | 5        | 20.6M           | 34 min |
| `MCTaintPrompt`                   | 5        | 14.3M           | 23 min |
| `MCTaintInjectable`               | 5        | 12.7M           | 26 min |
| `MCMembers`                       | 5        | 22.8M           | 30 min |
| `MCIsolated`                      | 5        | 9.5M            | 13 min |
| The 16 witnesses and 5 mutants    | 5        |                 | 24 min |
| `MCFull` (not in the default run) | 5        | 53.1M           | 24 min |

No config exercises these, so the model makes no claim for them:

- The token presets `readOnly`, `talk` and `workRoom` (agent management, tasks and asks write in one room). The configs use `full`, `agentsRoom` (agents write only, in one room: the token of a relay between two offices), `replies`, `repliesAgents` and `repliesAll`.
- The packs Read only and Work with agents plus Web. The configs give Work with agents.
- `APP_NEVER_INHERITED`: an app counts as a shell, so the capabilities it does not inherit change nothing the properties check.

## Known findings

TLC found these, and the code confirms each. `KnownFindings` in the configs lets the run go past them and past the accepted behaviour below; take one out to see its trace.

Fixed: `repliesTokenWritesShared` (a replies-only API token with memory write wrote memory, tasks and room chat with no data mark). Such a token holds its full-access areas and agent management at read at most (`RepliesLimits`), so it counts for the pack rule and takes only text steps, and its tasks and room chat posts are marked limited. The `repliesAll` preset keeps checking it: a replies-only token with write in every area.

## Accepted behaviour

The pack rule on a member's text holds only while the agent fits the pack (task 4fe1dd4b, closed as intended).

A message outside the manager's rooms (task 9d6ea9e9): the trace check found it as the finding `agentMessagesAnyRoom`, and Nil made it intended, with a notice to the receiver. It is the exclusion `MessageOutsideRooms` above, not a known finding.

`packedTextOutlivesRaise`: a member with a pack writes the instructions of an agent that fits the pack, sends it a message, or spawns it. None of these carries a mark while the agent fits the pack. The text stays when the agent's manager later moves it above the pack's highest level, or when an owner gives the agent another manager (the hand-off brief carries it). So it drives an agent at Standard. The exclusion covers the text the agent got from the member directly while it fit the pack (`fit` on the text), and the chain that follows the step where a raised agent acts for it (`kf` on the text). A relay through an agent that was not raised is still checked.

An app that an agent made keeps running when the agent moves below Standard. The model does not count this: the app's code was set at registration, the folder rules keep a Folder or Web agent out of the app's folder (`agent-folder-rules.ts`), and the office grant gives no apps write, so the agent cannot change the app.

An app whose owner agent is below Standard has that agent's token limits on every route but its own (`routeLimitsOf`), and the messaging rule bounds it as an agent sender (`packSenderOf`). The model gives such an app its member's limits, which include the agent's, so each property it proves holds for the narrower app too.

The model also found two gaps that are now fixed: a schedule with no target agent, made before its owner's pack, kept a run with a shell going after it; and apps kept running after their agent moved to a manager whose pack gives no apps write.

## What the model leaves out

- **Capabilities in class `out`** of `CAP_CLASS`: the pager (`pager:raise`, `pager:write`), voice (`voice:use`), paired devices (`device:manage`), the owner's lock and export (`office:rescue`), and a member's own view and profile (`user:self`, `view:manage`, `user:rename`, `user:pins`). None of them gives an agent more reach or puts text in another agent's prompt.
- Reads. The model checks what an identity can do, not what it can see, so `read` capabilities, logs and files are not in it.
- What a shell does: it acts as anything of its OS user (audit 3.2). `MCIsolated` gives one member their own OS user; the reach rules of `member-reach.ts` for instructions, access and revive use it.
- The secret proxy, the safety hooks (not a boundary), rate limits, data at rest, the owner recovery socket (root only), browser control of tabs a member offers, and the paired computer.
- What an app's code does with the requests of its users. An app is code that runs as the OS user, so the model counts its registration as a shell.
- WhatsApp and Discord routes: they are outside text that a member routes to an agent, as a webhook is.
- The step from a permitted call to the data it opens. `server/test-support/routes-request-ids*.test.ts` tests it: it sends each API route that takes an id the ids of other members' items and ids of no valid shape.
- Liveness: every property is a safety property.
- The engines. An agent's stop is its tool list; whether an engine keeps to it is the subject of the engine checks, not of this model.

## Keep it honest

- **Conformance test.** `conformance.test.ts` parses the block between `BEGIN CONFORMANCE` and `END CONFORMANCE` and compares each set with the TypeScript constant it copies. It fails when a capability, a stop, an area or a pack preset changes in the code and not in the spec. It also fails when a capability has no `CAP_CLASS` entry, so each new capability needs a decision here.
- **Trace check.** `trace.ts` asks the server about offices on `MC.tla`'s names (members `o`, `m` and `p`, rooms `r1` and `r2`, agents `a1` to `a5`) and writes each call as one line of `TraceLines.tla`: the step, the identity, the arguments, the server's answer, and the office as the model's state. `Trace.tla` takes each line as a state and checks that the guard of the step (`StepGuard`) gives the server's answer. The server's answer is the executor's `authorizeRoute` and the handler's refusals, through `formal/guard-calls.ts`, which the Bend model's conformance test uses too. `trace.test.ts` checks, with no Java, that each step reaches both answers and that each line's state is the office the server was asked about.
  - Checked: spawn, kill, set access, set manager, message, agent instructions, revive, answer, member, office and room instructions, connection notes, memory, tasks, room chat, schedules, webhooks, app registration, member creation and the owner's member edits.
  - Copies, not calls: `guard-calls.ts` copies the handler refusals that are inline: Privileged at spawn, a send to itself, the last room of a revive, the chosen target of an app, and a pack on an owner.
  - Each call names its target: memory has no agent scope in the model, and the default room of a task and the default member of a memory write are not traced.
  - Pins: the model has no room and no maker agent on a schedule. Where the server reads one, the trace gives it a value the server accepts, so the model is as loose as the server or looser, never stricter:
    - A run files a task only in its job's live room, and only while the job's maker is the run's member (`runBoardRoomId`). The trace puts the job in the room the line names, made by the run's member. The server is stricter: a run reaches no other room of its member.
    - A room-limited token manages its member's schedule only when the job's room is in its reach, its member's rooms within the token's (`ownArmInTokenRooms`). The trace puts the job in the first room of that reach. The model asks only that the reach has a room. The server is stricter.
    - The mode and folder limits of a schedule an ordinary agent makes (async), and a schedule's room on create, are not called. The server is stricter.
  - Not in a guard: a step of `Next` also checks the model's bounds (`Fit` on the context, a free agent slot, a live agent) and skips a change to the same value (set access, set manager). The trace does not check these, nor the agent's behaviour (`PromptOK`).
  - Not told apart: `MaySchedule`'s below-Standard conjunct. No grant pack below Standard has a schedules area, so the executor refuses such an agent first, and `notApp` refuses an app.
  - Not told apart: `MaySpawn`'s member ceiling (`~AboveCeiling`). Every pack in the trace counts for the messaging rule, so the fit already refuses each stop above the ceiling. An answer line always holds the open ask, so `MayAnswer`'s `wrote` conjunct is not checked.
  - The trace found eight guards whose copy had drifted, now fixed. Task 333ed613: an owner's reach writes any member's memory; no app makes a schedule; a webhook on a schedule needs a session (any job as an owner), cron:manage (its member's job), or an ordinary agent's caller on the job its agent made, while that agent is not below Standard. Task 06452ac6: an agent messages any agent, an app its target or any agent while it has its owner agent's reach (and none while its member has a pack), a kill needs the agent's room, a revive fits at the stop the agent comes back at and an isolated member revives only their own agents, an owner's proxy may give a new member a pack, and an owner writes any member's connection notes.
