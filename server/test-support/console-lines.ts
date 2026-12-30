// What the code under test writes to the console, for tests that look at it.
// Test files share a process, so a capture also gets the lines of work
// that another file left running. A check that a secret is not in the log reads
// every line; a check that counts or compares lines reads linesOf(). A late line
// with the same tag, from another case, still counts there.

const METHODS = ["log", "info", "warn", "error", "debug"] as const;

let restore: (() => void) | null = null;

// The live list of all lines. Call restoreConsole() in afterEach.
export function captureConsole(): string[] {
  restoreConsole();
  const lines: string[] = [];
  const originals = METHODS.map((m) => console[m]);
  for (const m of METHODS)
    console[m] = (...args: unknown[]) => {
      lines.push(
        args.map((a) => (typeof a === "string" ? a : Bun.inspect(a))).join(" "),
      );
    };
  restore = () => METHODS.forEach((m, i) => (console[m] = originals[i]));
  return lines;
}

export function restoreConsole(): void {
  restore?.();
  restore = null;
}

// The lines that start with a tag such as "[voice]".
export const linesOf = (lines: string[], tag: string) =>
  lines.filter((line) => line.startsWith(tag));
