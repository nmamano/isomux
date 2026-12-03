# Formal models

Models of parts of Isomux that a tool checks. CI does not run them; run them on a machine with free cores.

| Model                                      | What it checks                                                                                                                                                | Run                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| [opencode-retry](opencode-retry/README.md) | TLA+: when the shared OpenCode server is lost under a turn, the retry on its replacement never makes a turn act twice.                                        | `formal/opencode-retry/check.sh` |
| [turns](turns/README.md)                   | TLA+: one agent's message queue and turn lifecycle. No message is lost or delivered twice, a release never cuts a turn, and every queued message gets a turn. | `formal/turns/check.sh`          |
