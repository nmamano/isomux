# Formal models

Models of parts of Isomux that a tool checks. CI does not run them; run them on a machine with free cores.

| Model                                      | What it checks                                                                                                                                                                   | Run                              |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| [browser-grants](browser-grants/README.md) | TLA+: an agent drives only a tab the member's setting lets it drive, a released grant runs nothing more, and no grant or connection touches another grant's debugger attachment. | `formal/browser-grants/check.sh` |
| [companion](companion/README.md)           | TLA+: the computer use companion acts only on apps the member allowed, Stop and Unpair win over an update, no grant outlives its pairing, and two companions never run at once.  | `formal/companion/check.sh`      |
| [opencode-retry](opencode-retry/README.md) | TLA+: when the shared OpenCode server is lost under a turn, the retry on its replacement never makes a turn act twice.                                                           | `formal/opencode-retry/check.sh` |
| [secret-proxy](secret-proxy/README.md)     | TLA+: no agent, app or member without show rights holds a secret value, and a value reaches only the hosts bound to it.                                                          | `formal/secret-proxy/check.sh`   |
| [turns](turns/README.md)                   | TLA+: one agent's message queue and turn lifecycle. No message is lost or delivered twice, a release never cuts a turn, and every queued message gets a turn.                    | `formal/turns/check.sh`          |
