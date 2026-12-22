// Codex's stderr: the lines the chat drops, and the tracing records.

// Benign Codex stderr lines, dropped from the chat one line at a time. None
// is actionable for an Isomux member:
// - bubblewrap: Codex logs this at ERROR level, but it is a note on how its
//   Linux sandbox works.
// - trusted project: Codex logs this at ERROR level; it tells the user how
//   to opt into project-local config.
// - PATH aliases: Codex refuses to create its helper binaries when
//   CODEX_HOME is under the temp dir (an ISOMUX_HOME under /tmp), then
//   proceeds without them (task a671cf65).
export const BENIGN_STDERR_LINES = [
  /bubblewrap.*needs access to create user namespaces/i,
  /until the project is trusted, but skills still load/i,
  /could not create PATH aliases/i,
];

// Codex logs a call a PreToolUse hook blocked as a tracing record on stderr,
// with the hook's reason ("Command blocked by ..." or "Tool call blocked by
// ..."); 0.179 trims the reason's trailing periods. A refused card says the
// same, so the record goes out only when no card claims it (task 0cdfd44b).
// A record starts at a line with a timestamp and a level, and takes the lines
// after it that start none.
export const HOOK_BLOCKED_RECORD = "blocked by PreToolUse hook: ";
const TRACING_RECORD_START =
  /^\d{4}-\d{2}-\d{2}T\S*\s+(?:ERROR|WARN|INFO|DEBUG|TRACE)\s/;
// Reasons of cards whose record has not come yet, oldest first.
export const MAX_CLAIMED_REFUSAL_REASONS = 32;

export function tracingRecords(lines: string[]): string[] {
  const records: string[][] = [];
  for (const line of lines) {
    const last = records.at(-1);
    if (last && !TRACING_RECORD_START.test(line)) last.push(line);
    else records.push([line]);
  }
  return records.map((record) => record.join("\n"));
}
