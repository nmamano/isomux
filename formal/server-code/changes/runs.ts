// Schedule runs.
import type { Changes } from "../code.ts";
import { between, replaceFunction } from "../text.ts";

const first = (name: string, line: string) =>
  replaceFunction(name, (old) => old.replace(/\{\n/, `{\n${line}\n`));

export const runs: Changes = {
  files: {
    // An isolated member's host is the model's own, and it answers at once.
    "server/member-hosts.ts": (text) =>
      `import { modelHost } from "${import.meta.dir}/../stand-ins/member-host.ts";\n${first("memberRunnerAnswers", "  if (modelHost.host) return true;")(first("hostFor", "  if (userId && modelHost.host) return modelHost.host;")(text))}`,
    // The log of a run is not in the model.
    "server/cronjob-persistence.ts": replaceFunction(
      "appendRunLog",
      "export function appendRunLog(): boolean {\n  return true;\n}",
    ),
    // No rule reads the prompt of a run.
    "server/cronjob-run-session.ts": (text) =>
      text.replace(
        between(text, "buildCronjobSystemPrompt(\n      job,", "\n    )"),
        '""',
      ),
  },
};
