// The warning a member reads before an app becomes public (task 505d8d4f),
// the same in the dialog of the Apps page and on the ask card: every catalog
// line of it, whatever it says. A line that is missing on one of them is a
// risk its reader did not see.
import { expect } from "bun:test";

const { en } = await import("../../shared/i18n/en.ts");

const PART =
  /^apps\.public\.(anyone|warning|risk\..+|sandbox|cannot(\..+)?|stops|members|poweredBy)$/;

export function missingWarningLines(warning: HTMLElement): string[] {
  const lines = Object.entries(en).filter(([key]) => PART.test(key));
  // The enabling condition: the catalog has the warning.
  expect(lines.length).toBeGreaterThanOrEqual(10);
  return lines
    .filter(([, text]) => !(warning.textContent ?? "").includes(String(text)))
    .map(([key]) => key);
}
