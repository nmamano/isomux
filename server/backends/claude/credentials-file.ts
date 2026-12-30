// What a Claude .credentials.json says about its sign-in: never a value of
// it, only its state and its recorded end date. A leaf.
//
// Claude Code 2.1.354, checked 2026-12-22 with fake credentials: a sign-in
// writes refreshTokenExpiresAt, the date it can end; a renewal moves that
// date only earlier. When the server refuses a renewal because the sign-in
// reached its time limit, the CLI empties the tokens and writes loginEnded
// "time_limit". Other refusals and a sign-out leave no reason.

// The most a read of the file takes. The file is about 1 KB, but a member's is
// theirs to fill.
export const MAX_CLAUDE_CREDENTIALS_BYTES = 1024 * 1024;

export type ClaudeSignInReading =
  // endsAt: the recorded end date in epoch ms, or null when there is none.
  | { kind: "live"; endsAt: number | null }
  | { kind: "ended"; endsAt: number | null }
  | { kind: "signed_out" }
  // Nothing was learned: text that is not JSON, or a read that failed.
  | { kind: "unknown" };

// `text` is null only when the file does not exist.
export function parseClaudeCredentials(
  text: string | null,
): ClaudeSignInReading {
  if (text === null) return { kind: "signed_out" };
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return { kind: "unknown" };
  }
  const oauth = (file as { claudeAiOauth?: unknown } | null)?.claudeAiOauth;
  if (!oauth || typeof oauth !== "object") return { kind: "signed_out" };
  const { accessToken, refreshToken, refreshTokenExpiresAt, loginEnded } =
    oauth as Record<string, unknown>;
  const endsAt =
    typeof refreshTokenExpiresAt === "number" &&
    Number.isFinite(refreshTokenExpiresAt)
      ? refreshTokenExpiresAt
      : null;
  const token = (value: unknown) => typeof value === "string" && value !== "";
  if (token(accessToken) || token(refreshToken))
    return { kind: "live", endsAt };
  return loginEnded === "time_limit"
    ? { kind: "ended", endsAt }
    : { kind: "signed_out" };
}

/** Whether the file's text counts as a sign-in: text that is not JSON does. */
export function holdsClaudeSignIn(text: string): boolean {
  const { kind } = parseClaudeCredentials(text);
  return kind === "live" || kind === "unknown";
}
