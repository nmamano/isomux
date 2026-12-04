# Formal models

Models of parts of Isomux that a tool checks. CI does not run them; run them on a machine with free cores.

A conformance test compares the constants a spec copies with the code. A new one reads its spec's conformance block with `formal/tla-literal.ts`.

The allow/deny rules of the policy core are checked apart from these models: their Cedar properties (`server/policy/proofs.ts`) run in CI (`internal-docs/policy-core-design.md`).

| Model                                      | What it checks                                                                                                                                                                                                                        | Run                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| [authority](authority/README.md)           | TLA+: no chain of actions gives an identity more than its member has, and text from strangers does not drive a privileged action.                                                                                                     | `formal/authority/check.sh`      |
| [authority-bend](authority-bend/README.md) | Bend 2: the access decision as one pure function. Bend proves for every input that an identity takes only steps its member's session may take, with two named exceptions, and that limited text never drives a privileged step.       | `formal/authority-bend/check.sh` |
| [browser-grants](browser-grants/README.md) | TLA+: an agent drives only a tab the member's setting lets it drive, a released grant runs nothing more, and no grant or connection touches another grant's debugger attachment.                                                      | `formal/browser-grants/check.sh` |
| [companion](companion/README.md)           | TLA+: the computer use companion acts only on apps the member allowed, Stop and Unpair win over an update, no grant outlives its pairing, and two companions never run at once.                                                       | `formal/companion/check.sh`      |
| [opencode-retry](opencode-retry/README.md) | TLA+: when the shared OpenCode server is lost under a turn, the retry on its replacement never makes a turn act twice.                                                                                                                | `formal/opencode-retry/check.sh` |
| [secret-proxy](secret-proxy/README.md)     | TLA+: no agent, app or member without show rights holds a secret value, and a value reaches only the hosts bound to it.                                                                                                               | `formal/secret-proxy/check.sh`   |
| [sign-in](sign-in/README.md)               | Tamarin: sign-in links, email sign-in, sessions, member delete, admin revoke and device pairing against a network attacker. No takeover of a session or device without a named leak. It finds gaps in admin revoke and member delete. | `formal/sign-in/check.sh`        |
| [turns](turns/README.md)                   | TLA+: one agent's message queue and turn lifecycle. No message is lost or delivered twice, a release never cuts a turn, and every queued message gets a turn.                                                                         | `formal/turns/check.sh`          |
