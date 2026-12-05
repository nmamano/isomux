// Single source of truth for the T3 "live" test gate. Live tests make real
// LLM/provider/network calls, so they are OFF by default: `bun test` (CI,
// pre-commit) sees LIVE === false and every live test self-skips. The
// `test:live` package.json script sets ISOMUX_TEST_LIVE=1 to turn them on.
//
// Usage in a live test file:
//   import { LIVE } from "../test-support/live-gate.ts";
//   describe.skipIf(!LIVE)("...live...", () => { ... });
// or it.skipIf(!LIVE)("...", ...). Gating on this constant (rather than an
// ad-hoc env read) keeps the skip uniform and greppable.
export const LIVE: boolean = !!process.env.ISOMUX_TEST_LIVE;

// The env of a live test that starts a real engine with the box's sign-in.
// The preload gives every run empty Claude and Codex homes and keeps the
// inherited ones in ISOMUX_TEST_INHERITED_*. This puts the Claude one back,
// and leaves CLAUDE_CONFIG_DIR unset when the process that ran the tests had
// none. CODEX_HOME stays unset, so Codex runs in the temp state root's
// codex-home: its sign-in comes from live-codex-signin.ts.
export function liveEngineEnv(): { [key: string]: string | undefined } {
  const env = { ...process.env };
  const inherited = process.env.ISOMUX_TEST_INHERITED_CLAUDE_CONFIG_DIR;
  if (inherited === undefined) delete env.CLAUDE_CONFIG_DIR;
  else env.CLAUDE_CONFIG_DIR = inherited;
  delete env.CODEX_HOME;
  return env;
}
