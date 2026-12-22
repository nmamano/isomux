import { type LogMessage, msg } from "../../../shared/i18n/log-message.ts";

// Isomux runs codex against its own isolated CODEX_HOME (~/.isomux/codex-home/
// by default), separate from the user's interactive `~/.codex/`. The member
// signs in on the sign-in card or in Integrations, never with a terminal
// command (task 741023b9).
// The sign-in walkthrough. The JSON-RPC reply to a token refresh request is
// for the engine, so it carries the English render.
export function loginInstructions(): LogMessage {
  return msg("systemEntries.loginInstructions.codex");
}
