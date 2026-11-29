// The system prompt's byte caps. No imports: the gate's headroom check
// (scripts/prompt-headroom.ts) loads it without the server, and measures the
// prompt in a child process (server/system-prompt-size.ts).

// Task 215ae677 (Nil, 2026-11-02): each engine's largest rendered prompt, and
// the section a privileged agent adds, stays under its cap. Each cap was the
// trimmed size rounded up to 250 bytes. A new line pays for itself with a cut;
// raising a cap needs Nil.
export const SYSTEM_PROMPT_CAPS = {
  claude: 8_750,
  codex: 8_250,
  opencode: 8_750,
} as const;
export const PRIVILEGED_SECTION_CAP = 1_750;
// Over this share of a cap, the cap test warns (task f7a6f63d), and the gate
// fails a diff that makes the size grow (task 3886eae4).
export const SYSTEM_PROMPT_WARN_AT = 0.9;
