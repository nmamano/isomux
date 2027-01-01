// The suffix that tells an office's later orders from its first.

/** "" for the first order, whose ids are the office's own, then "-r2", "-r3". */
export function attemptSuffix(attempt: number): string {
  if (!Number.isInteger(attempt) || attempt < 1)
    throw new Error(`no order has the number ${attempt}`);
  return attempt === 1 ? "" : `-r${attempt}`;
}
