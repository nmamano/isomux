// setup.ts: what a model asks outside of itself. The answers are pure, so they are no part of a state.
import { join } from "node:path";
import { ROOT } from "../code.ts";

// Buffer.from takes small buffers from one shared pool, and the pool would be a part of the state. 0 turns it off.
Buffer.poolSize = 0;

let cedar: any;
const answers = new Map<string, unknown>();
(globalThis as any).__cedar = (key: string) => {
  let answer = answers.get(key);
  if (!answer) {
    if (!cedar) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- its path is known only here
      cedar = require(join(ROOT, "server/policy/cedar.ts"));
      cedar.loadCedarPolicies();
    }
    const [action, principal, resource, context] = JSON.parse(key);
    const given = cedar.cedarDecide({ action, principal, resource, context });
    answer = { ...given, reasons: [...given.reasons].sort() };
    answers.set(key, answer);
  }
  return answer;
};
