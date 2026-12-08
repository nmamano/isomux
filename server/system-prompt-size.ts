// The largest system prompt each engine renders, and the largest section a
// privileged agent adds, in bytes. The cap test reads it, and the gate's
// headroom check (scripts/prompt-headroom.ts) runs it in a child process at
// the merge base and at HEAD. Keep the name and the result shape of
// largestSystemPromptSizes: the gate calls the one at the base.

import type { CodexSandboxMode } from "../shared/types.ts";
import type { IsolationForm } from "./process-isolation.ts";
import {
  sessionIsolationForm,
  setProcessIsolationProbe,
  setProcessIsolationSwitch,
} from "./process-isolation-state.ts";
import { buildSystemPrompt } from "./system-prompt.ts";

export type SystemPromptSizes = {
  claude: number;
  codex: number;
  opencode: number;
  privileged: number;
};

type Engine = "claude" | "codex" | "opencode";
const ENGINES: Engine[] = ["claude", "codex", "opencode"];

// Every Codex sandbox mode (the type check fails when one is added), and
// none stored.
const SANDBOXES = [
  undefined,
  ...Object.keys({
    "read-only": true,
    "workspace-write": true,
    "danger-full-access": true,
  } satisfies Record<CodexSandboxMode, true>),
] as (CodexSandboxMode | undefined)[];

function render(
  engine: Engine,
  privileged: boolean,
  makesSchedules: boolean,
  isolation: IsolationForm | null,
): number {
  return Buffer.byteLength(
    buildSystemPrompt(
      "A1",
      "agent-1",
      "Test Room",
      "room-1",
      null,
      null,
      null,
      "Nil",
      null,
      privileged,
      null,
      engine,
      null,
      makesSchedules,
      isolation,
      false,
      // One of the longest zone names (task 2f7ee072).
      "America/Argentina/ComodRivadavia",
    ),
  );
}

/**
 * Each engine's largest prompt, with no office text, over every isolation
 * form it can run in and both schedule lines, and the largest section a
 * privileged agent adds. The isolation forms come from the decision the spawn
 * and the prompt share (sessionIsolationForm, task 03c8baed), so an engine
 * that gains a form is measured with it. Throws when an engine has no wrapped
 * form with isolation on.
 */
export function largestSystemPromptSizes(): SystemPromptSizes {
  const previousProbe = setProcessIsolationProbe({ available: true });
  const previousSwitch = setProcessIsolationSwitch(() => true);
  let forms: Record<Engine, (IsolationForm | null)[]>;
  try {
    const formsOf = (agentType: Engine) => [
      ...new Set([
        null,
        ...SANDBOXES.map((codexSandbox) =>
          sessionIsolationForm({ agentType, codexSandbox }),
        ),
      ]),
    ];
    forms = {
      claude: formsOf("claude"),
      codex: formsOf("codex"),
      opencode: formsOf("opencode"),
    };
  } finally {
    setProcessIsolationProbe(previousProbe);
    setProcessIsolationSwitch(previousSwitch);
  }
  const sizes: SystemPromptSizes = {
    claude: 0,
    codex: 0,
    opencode: 0,
    privileged: 0,
  };
  for (const engine of ENGINES) {
    // Fail closed: with isolation on, every engine has a wrapped form.
    if (!forms[engine].some((form) => form !== null))
      throw new Error(`${engine} has no isolation form with isolation on`);
    for (const isolation of forms[engine]) {
      for (const makesSchedules of [false, true]) {
        const ordinary = render(engine, false, makesSchedules, isolation);
        const added =
          render(engine, true, makesSchedules, isolation) - ordinary;
        sizes[engine] = Math.max(sizes[engine], ordinary);
        sizes.privileged = Math.max(sizes.privileged, added);
      }
    }
  }
  return sizes;
}
