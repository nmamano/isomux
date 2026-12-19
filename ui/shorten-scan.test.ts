// Every cut of display text in the UI goes through ui/shorten.ts (task
// 5c470482): recording mode swaps hidden words only after React commits, so
// a label cut on the real text can end inside a hidden word and show the
// piece. This scan fails when new UI code cuts text and adds an ellipsis by
// itself, so no new label can skip the helper.
//
// It finds the marked cut only: a slice, substring or substr with an ellipsis
// ("…", "\u2026" or a quoted "...") within 2 lines of it. A plain cut with no
// mark looks like any other slice and is not found.

import { expect, it } from "bun:test";
import { join } from "node:path";

const UI = import.meta.dir;

const CUT = /\.(?:slice|substring|substr)\(/;
const MARK = /…|\\u2026|\.\.\.(?=["'`])|(?<=["'`])\.\.\./;
const COMMENT = /^\s*(?:\/\/|\*|\/\*)/;

// The 1-based lines of source that cut text and add a mark.
function markedCuts(source: string): number[] {
  const lines = source.split("\n");
  const code = (i: number) =>
    i >= 0 && i < lines.length && !COMMENT.test(lines[i]) ? lines[i] : "";
  const found: number[] = [];
  lines.forEach((line, i) => {
    if (COMMENT.test(line) || !CUT.test(line)) return;
    const near = [i - 2, i - 1, i, i + 1, i + 2].map(code).join("\n");
    if (MARK.test(near)) found.push(i + 1);
  });
  return found;
}

// Files that may cut by themselves, with the count of cuts each holds, so a
// new cut in one of them fails too.
const ALLOWED: Record<string, { cuts: number; why: string }> = {
  "office/overview/OfficeOverview.tsx": {
    cuts: 2,
    why: "fits the plaque name to a width, and fits the shown name (task 538abf79)",
  },
  "demo-server.ts": {
    cuts: 1,
    why: "demo data: a webhook URL masked to its last 4 characters, not a cut label",
  },
};

it("finds the marked cut in each shape it has in the code", () => {
  const shapes = [
    `return s.length > max ? s.slice(0, max - 1) + "…" : s;`,
    "const a = `${name.slice(0, 12)}…`;",
    "const a = `${name.slice(0, 12)}\\u2026`;",
    `const p = long ? content.slice(0, 150) + "..." : content;`,
    "const a = `${chars.substring(0, 9)}...`;",
    // The mark on the next line.
    `const start = words.slice(0, 4).join(" ");\nreturn words.length > 4 ? \`\${start}…\` : start;`,
  ];
  for (const shape of shapes) expect(markedCuts(shape)).toEqual([1]);
  // A spread, a slice with no mark, and a mark only in a comment.
  for (const other of [
    "const all = [...xs.slice(1)];",
    "const head = text.slice(0, 80);",
    `// Cut to 80 and end with "…".\nconst head = text.slice(0, 80);`,
  ])
    expect(markedCuts(other)).toEqual([]);
});

it("no UI code cuts display text with a mark outside ui/shorten.ts", async () => {
  const found: Record<string, number[]> = {};
  let scanned = 0;
  for (const rel of new Bun.Glob("**/*.{ts,tsx}").scanSync(UI)) {
    if (/\.test\.tsx?$/.test(rel) || rel === "shorten.ts") continue;
    scanned++;
    const lines = markedCuts(await Bun.file(join(UI, rel)).text());
    if (lines.length > 0) found[rel] = lines;
  }
  // The scan read the UI tree.
  expect(scanned).toBeGreaterThan(100);
  const unexpected = Object.entries(found)
    .filter(([rel, lines]) => ALLOWED[rel]?.cuts !== lines.length)
    .map(([rel, lines]) => `${rel}:${lines.join(",")}`);
  expect(unexpected).toEqual([]);
  // Each allowed file still holds its cuts: an entry that no longer
  // matches anything is removed.
  for (const rel of Object.keys(ALLOWED)) expect(found[rel]).toBeDefined();
});
