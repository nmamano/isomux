// A bounded wait of the server never runs out: what it waits for (the end of a closed process) always comes.
import type { Changes } from "../code.ts";

export const turns: Changes = {
  globals: { setTimeout: "timers.ts", clearTimeout: "timers.ts" },
};
