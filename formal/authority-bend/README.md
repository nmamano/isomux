# The access decision core in Bend 2

An experiment: the rules of who may do what in an office, written in [Bend 2](https://github.com/bendlang/bend) as one pure function, with security laws that Bend proves for every input. `formal/authority` checks the same rules in TLA+.

## Run it

```
formal/authority-bend/check.sh                 # the proofs, with the BendTT kernel; core.mjs is fresh
formal/authority-bend/check.sh --mjs           # build core.mjs from core.bend
python3 formal/authority-bend/proof/build.py   # write PROOF.bend
bun test formal/authority-bend/conformance.test.ts
```

check.sh needs bun and git. It fetches Bend 2 at a pinned commit once into `~/.cache/isomux-bend`. The kernel check needs `BENDTT` set to a built kernel, or Lean v4.34.0 from elan (bend builds the kernel once). The check takes about 2 seconds. CI does not run check.sh; `conformance.test.ts` runs in the normal test suite.

## Files

- `core.bend`: `Core.decide(i, s)`, the decision for identity `i` and step `s`. Each guard copies the route's capability, token area, resource guard, and the fit, ceiling and isolation refusals, and names its route ids and the TypeScript it copies. It also holds the marks the server writes on text, and a model of the system prompt's trust rules.
- `LAWS.bend`: the laws, the well-formedness conditions, and the witnesses.
- `PROOF.bend`: the proofs, generated: edit the files in `proof/` and run `proof/build.py`. Bend infers no argument, so every lemma call spells its terms; the generators build them from each guard's conjuncts (`proof/chains.py`, which must follow `core.bend`). The kernel checks `PROOF.bend` itself, so the generator needs no trust.
- `core.mjs`: the JavaScript build of `core.bend`, with the sha256 of the `core.bend` it came from.
- `conformance.test.ts`: runs `core.mjs` against the TypeScript. Part A compares the helpers (stops, areas, capabilities, limits, fit, ceiling) with their TypeScript twins over random identities built as the server builds them; the twins of the area and fit rules are the policy core's `decide` (Cedar). Part B compares `Core.decide` with the executor's `authorizeRoute` for every step that has a route, both ways. It asks the server through `formal/guard-calls.ts`, which the TLA+ trace check (`formal/authority/README.md`) uses too.

## The laws

Every law passes the BendTT kernel (`--verdict`), not only the bend2 checker.

| Law                             | Claim                                                                                                                                                                                                                                                                                          |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `within_root`                   | Every step a well-formed identity may take, its member's own browser session may take, with two exceptions. An agent or an app messages an agent in a room the session does not reach. An app of a member whose pack gives apps write has a shell; the session has none, but registers an app. |
| `limited_text_marked`           | Text that an agent below Standard or a replies-only token may write carries a data mark, or goes only to one agent below Standard. The server alone; no model of the agent.                                                                                                                    |
| `limited_text_never_privileged` | An agent that reads such text and acts on it, as the system prompt's trust rules allow, takes only a text step: a message, an answer, memory, a task or room chat.                                                                                                                             |
| `below_standard_text_only`      | An agent below Standard takes only text steps.                                                                                                                                                                                                                                                 |

The laws hold for any number of members, rooms, agents and tokens, and for any pack areas and token limits.

`within_root` holds for the server only as far as Part B of the test links `Core.decide` to the executor: it compares two decisions, so a model looser than the server on the session's side would hide an escalation. Part B asserts equality. Memory, tasks, schedules and webhooks call the server's scope and target checks through `formal/guard-calls.ts`, with the TLA+ trace's pins, and one more: a webhook on a schedule names a job made by the caller's agent (`HSched` has no maker). Where a check is in a handler, a Bend copy stands in for it: the room of room chat, no message to oneself (`self_send`), no Privileged at spawn, the revive's last room (`reviveLastRoomAccess`), and no pack on an owner (`owner_has_no_pack`).

A `Message` step carries one `heard` fact for both sides. On the server the two are different facts: an agent may reply to an agent that wrote to it, and the session may reply to an agent that opened an ask to the member.

`limited_text_marked` and `below_standard_text_only` together cover every hop: an agent below Standard that reads limited text is itself a limited writer, so what it writes falls under `limited_text_marked` again.

A replies-only token counts for the messaging rule: the server lowers its writes in full-access areas and agent management to read (`Areas.replies_read`, `repliesOnlyLimits` in TypeScript), so `limited_text_marked` has no exception. No limited writer puts trusted text on an agent any more: a replies-only token manages no agent, and an agent below Standard spawns none and sets no instructions. So all limited text carries a data mark, and no input meets the premise of `limited_text_never_privileged`: no agent acts on limited text.

`limited_text_never_privileged` depends on the model of the system prompt (`Core.prompt_acts`), which is not code. `limited_text_marked` does not.

### Well-formed identities

`within_root` holds for identities that meet three conditions the server keeps across steps. A single decision cannot see them, and `formal/authority` checks that the steps keep them. Each one has a law (`needs_*`) with an identity that breaks only that condition and gets a shell, so no condition hides a case:

| Condition                                                                  | Kept by                                                                                                   | Without it                                                     |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| An agent sits at or below its manager's pack ceiling.                      | `agentStopRefusal` at spawn and access changes; revive, manager change and pack save move the agent down. | An agent at Standard of a member with a pack has a shell.      |
| The app of a member with a pack runs only while the pack gives apps write. | `appsMayRunFor`: pack save stops the other apps, and a start refuses them.                                | An app of a member whose pack gives no apps write has a shell. |
| A member with a pack has no running schedule without a target agent.       | `cron.create` refuses one; pack save turns them off.                                                      | A run with no target agent has a shell.                        |

A pack's agent ceiling is Chat, Office, Folder or Web by its type, as `parseMemberPack` accepts.

`witness_limited_first` shows that an agent below Standard writes first to an agent with a shell, as its member's session may, and that the text carries a data mark.

Each exception of `within_root` has a law that shows it is needed (`needs_agent_message`, `needs_app_message`, `needs_app_shell`). Witnesses show that the premise of `within_root` holds for a token, an agent, a run and an app, and that the premise of `limited_text_marked` holds for some input. Each witness uses one record per member.

## What it leaves out

- Chains of steps and state changes: the decision is one step. That is `formal/authority`.
- Reads: what an identity can see.
- A shell (`Core.has_shell`) has no route, so the test does not compare it. An agent's own asks and token inbox writes have no member twin and are not in `Step`.
- The folder rules, the engines, the prompt as code, credentials and crypto, the secret proxy.
- The token limits of an app whose owner agent is below Standard (`routeLimitsOf`), and the messaging rule's bound on such an app as an agent sender (`packSenderOf`). `AppToken` has its member's limits, which include the agent's, so each law holds for the narrower app too.

## Report

- **Did every law prove?** Yes. Every law passes the BendTT kernel: the 4 laws above, and the witnesses and counterexamples. A missing proof fails check.sh.
- **What it took.** `core.bend` is about 1,800 lines, `LAWS.bend` 300. `PROOF.bend` is about 3,400 lines, generated by about 1,350 lines of Python and 520 lines of hand-written lemmas and witnesses. Proofs are Bool implications: a guard is a chain of conjuncts, and a lemma per conjunct shows the member's session passes what the identity passes.
- **What the test found.** Part B found nine places where the first `core.bend` was stricter or looser than the server (the message room check, replies, kill, revive, schedules, notes, app messages, member creation). Each was fixed in `core.bend`, and the laws were proved again. Later, the TLA+ trace's server calls found two more (another member's memory, a webhook on a schedule), fixed the same way.
- **The JavaScript backend.** `bend core.bend -o core.mjs` gives a 64 KB ES module with no import and no host access. Bun imports it and calls every def: a constructor crosses as `{$: "Name", ...fields}`, a `Nat` as a number, a `Bool` as a JS boolean. One `Core.decide` call takes about 2 µs. The module does not check its input: a value of the wrong shape (for example `{$: "False"}` for a `Bool`) is read silently as a different value, so a caller must build the values exactly. The server could run the core; this task does not.
- **Caveats.**
  - The bend2 checker has no proof; `--verdict` checks again with the BendTT kernel, which has a Lean proof. The translation to the kernel has no proof: the law statements in `PROOF.bendtt` (`-o PROOF.bendtt`) read as in `LAWS.bend`.
  - The bend2 checker alone refuses a def that does not terminate, a match with a missing case, and any def that relies on `@unsafe` or foreign code.
  - The compiler is young and 99% AI-written (its README). The proofs are about Bend's semantics; the JS build is checked against the TypeScript by the test, not proved.
  - No inference: each lemma call spells every argument, which is why `PROOF.bend` is generated.
  - A `match` takes only a parameter or a pattern variable, in binder order; a computed condition goes through `Bool.pick` or a helper.
  - `--verdict` needs Lean v4.34.0 exactly. `App` is a Base type, so the app identity is `AppToken`.
