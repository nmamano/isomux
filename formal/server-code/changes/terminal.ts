// The recorder of a terminal writes files that no rule reads.
import type { Changes } from "../code.ts";

export const terminal: Changes = {
  imports: { "./terminal-recorder.ts": "terminal-recorder.ts" },
};
