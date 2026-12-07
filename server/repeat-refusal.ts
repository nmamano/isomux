// The stop for a model that repeats a refused call (task bf05ce14). Neither
// engine stops a model that sends the same call the safety policy refused,
// again and again: each refusal goes back to the model and the next step
// runs at once, hundreds of model requests a minute. Each engine's safety
// layer keeps one guard per session and stops the session (or the subagent)
// at the limit-th refusal of the same call with no call passing in between.
// No imports: the OpenCode safety plugin bundles this file.

export const REPEAT_REFUSAL_LIMIT = 3;

// The sentence the limit-th refusal adds to its reason.
export const REPEAT_REFUSAL_STOP = `Isomux stopped this agent: it sent the same refused call ${REPEAT_REFUSAL_LIMIT} times.`;

// The identity of a call: its tool and its input. Can throw (an input that
// JSON.stringify refuses): callers keep the refusal as it was.
export function repeatRefusalKey(tool: string, input: unknown): string {
  return JSON.stringify([tool, input ?? null]);
}

export interface RepeatRefusalGuard {
  // A call of this scope passed the check: its counts start again.
  passed(scope: string): void;
  // A call of this scope was refused: true exactly when this key reaches the
  // limit, which also clears the scope.
  refused(scope: string, key: string): boolean;
}

// Scope: a session, or a subagent of one. Counts per key within a scope.
export function createRepeatRefusalGuard(
  limit: number = REPEAT_REFUSAL_LIMIT,
): RepeatRefusalGuard {
  const scopes = new Map<string, Map<string, number>>();
  return {
    passed(scope) {
      scopes.delete(scope);
    },
    refused(scope, key) {
      let counts = scopes.get(scope);
      if (!counts) scopes.set(scope, (counts = new Map<string, number>()));
      const count = (counts.get(key) ?? 0) + 1;
      if (count < limit) {
        counts.set(key, count);
        return false;
      }
      scopes.delete(scope);
      return true;
    },
  };
}
