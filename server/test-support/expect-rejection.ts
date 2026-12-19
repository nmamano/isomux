// Shared rejection assertion for the test tiers: awaits the promise, fails if
// it resolved, and matches the rejection's message against a pattern. Only
// imported by test files (runs under `bun test`).
import { expect } from "bun:test";

export async function expectRejection(
  p: Promise<unknown>,
  pattern: RegExp,
): Promise<void> {
  try {
    await p;
  } catch (err) {
    expect((err as Error).message).toMatch(pattern);
    return;
  }
  throw new Error("expected promise to reject, but it resolved");
}
