// A one-shot prompt (topic, conversation summary) that the engine refused
// for a usage limit. Each backend throws it from oneShotPrompt, so a caller
// tests the class and parses no engine text. `resetsAtMs`: when the limit
// resets, if the engine named it; the callers wait for it.
export class OneShotUsageLimitError extends Error {
  constructor(
    message: string,
    readonly resetsAtMs?: number,
  ) {
    super(message);
    this.name = "OneShotUsageLimitError";
  }
}

// When a failed one-shot may run again: after its backoff, and never before
// the reset of a usage limit that named one.
export function oneShotRetryAt(err: unknown, backoffUntil: number): number {
  return err instanceof OneShotUsageLimitError &&
    err.resetsAtMs !== undefined &&
    err.resetsAtMs > backoffUntil
    ? err.resetsAtMs
    : backoffUntil;
}
