// How the hook reads a patch (OpenCode's patch tool, Codex's apply_patch):
// as the engine's parser reads it, and always as a superset of the files the
// engine touches (task 027105af). OpenCode 2.4.4 trims the whole text,
// unwraps a heredoc, drops one "\r" per line and matches the boundary and
// file header lines after trim(). A patch whose files cannot be read is still
// denied. These cases are classified only; none of them run.

import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { STATE_ROOT } from "./config.ts";
import { evaluateProposedAction, type PolicyContext } from "./safety-policy.ts";

const repo = mkdtempSync(join(tmpdir(), "safety-patch-"));
mkdirSync(join(repo, "server"));
afterAll(() => rmSync(repo, { recursive: true, force: true }));

const state = join(STATE_ROOT, "agents.json");
const repoFile = join(repo, "server/a.test.ts");

function decide(patch: string, context: PolicyContext = { cwd: repo }) {
  return evaluateProposedAction(
    { kind: "patch-files", toolName: "patch", patch },
    context,
  );
}

// The reason paragraph of a denial, without the tool name around it.
function reason(patch: string, context?: PolicyContext): string {
  const result = decide(patch, context);
  if (result.decision !== "deny") throw new Error(`not denied: ${patch}`);
  return result.reason.split("\n\n")[1];
}

const lines = (...body: string[]) => body.join("\n");
const update = (path: string) =>
  lines(
    "*** Begin Patch",
    `*** Update File: ${path}`,
    "@@",
    ' describe("x", () => {',
    "+  const y = 1;",
    "*** End Patch",
  );

// Reference denials, from shapes the reader read before this task.
const stateRule = reason(
  lines("*** Begin Patch", `*** Delete File: ${state}`, "*** End Patch"),
);
const unreadable = reason(lines("*** Begin Patch", "*** End Patch"));

it("has two different reference reasons", () => {
  expect(stateRule).not.toBe(unreadable);
});

// The refused OpenCode call ended its patchText with a newline after
// "*** End Patch"; its header named a repository file by absolute path, and a
// retry by relative path.
const shapes: Array<[string, (patch: string) => string]> = [
  ["a trailing newline (the refused call)", (p) => `${p}\n`],
  ["CRLF line ends", (p) => p.replaceAll("\n", "\r\n")],
  ["CRLF and a trailing CRLF", (p) => `${p.replaceAll("\n", "\r\n")}\r\n`],
  ["leading blank lines", (p) => `\n\n${p}`],
  ["surrounding spaces", (p) => `  ${p}  \n`],
  [
    "indented boundary lines",
    (p) =>
      p
        .replace(/^\*\*\* Begin Patch/, "  *** Begin Patch")
        .replace(/\*\*\* End Patch$/, "*** End Patch \t"),
  ],
  ["a quoted heredoc", (p) => `<<'EOF'\n${p}\nEOF`],
  ["a cat heredoc", (p) => `cat <<"PATCH"\n${p}\nPATCH\n`],
];

describe("a patch in a shape the engine accepts", () => {
  it.each(shapes)("%s: allows a repository file", (_, shape) => {
    for (const path of [repoFile, "server/a.test.ts"])
      expect({ path, decision: decide(shape(update(path))).decision }).toEqual({
        path,
        decision: "allow",
      });
  });

  it.each(shapes)("%s: denies a state file by the state rule", (_, shape) => {
    expect(reason(shape(update(state)))).toBe(stateRule);
  });

  it("checks every file, not only the first", () => {
    const patch = `${lines(
      "*** Begin Patch",
      `*** Update File: ${repoFile}`,
      "@@",
      "+x",
      `*** Delete File: ${state}`,
      "*** End Patch",
    )}\n`;
    expect(reason(patch)).toBe(stateRule);
  });
});

// The engine matches a file header after trim(), so an indented header ends
// an Add body and names a file. A reader that matches only at column 0 reads
// it as body and misses the file.
describe("an indented file header", () => {
  const afterAdd = (header: string) =>
    lines(
      "*** Begin Patch",
      `*** Add File: ${join(repo, "x")}`,
      "+x",
      header,
      "*** End Patch",
    );

  it.each([
    ["a space before Delete", ` *** Delete File: ${state}`],
    ["a tab before Update", `\t*** Update File: ${state}`],
    ["spaces before Add", `   *** Add File: ${state}`],
    ["a CR before Delete", `\r*** Delete File: ${state}`],
    // Rust's str::trim (Codex's apply_patch parser) strips U+0085 (NEL);
    // JavaScript's trim() does not.
    ["a NEL before Delete", `\u0085*** Delete File: ${state}`],
    ["a no-break space before Delete", `\u00a0*** Delete File: ${state}`],
  ])("%s: denies by the state rule", (_, header) => {
    expect(reason(afterAdd(header))).toBe(stateRule);
  });

  it("after a Delete header, denies by the state rule", () => {
    const patch = lines(
      "*** Begin Patch",
      `*** Delete File: ${join(repo, "old")}`,
      `  *** Delete File: ${state}`,
      "*** End Patch",
    );
    expect(reason(patch)).toBe(stateRule);
  });

  // OpenCode reads an indented Move as a context line; the hook reads it as
  // a move, which only adds a file to check.
  it("reads an indented Move as a move", () => {
    const patch = lines(
      "*** Begin Patch",
      `*** Update File: ${repoFile}`,
      `  *** Move to: ${state}`,
      "@@",
      "+x",
      "*** End Patch",
    );
    expect(reason(patch)).toBe(stateRule);
  });
});

// The header's path is the engine's: OpenCode trims it with JS trim(), which
// keeps a leading U+0085. "\u0085/tmp/x" is then a relative path, under the
// working directory. Stripping the NEL from the path checks /tmp/x instead.
describe("the path a header names", () => {
  it("keeps a leading NEL, so the path stays relative to the directory", () => {
    const patch = lines(
      "*** Begin Patch",
      "*** Add File: \u0085/tmp/safety-patch-x",
      "+x",
      "*** End Patch",
    );
    expect(reason(patch, { cwd: STATE_ROOT })).toBe(stateRule);
  });

  // Rust's trim (Codex) may strip the same NEL: then the path is absolute.
  // The hook checks both readings.
  it.each([
    ["a header", [`*** Delete File: \u0085${state}`]],
    [
      "a Move",
      [
        `*** Update File: ${repoFile}`,
        `*** Move to: \u0085${state}`,
        "@@",
        "+x",
      ],
    ],
  ])("also reads %s's NEL-led path as absolute", (_, body) => {
    const patch = lines("*** Begin Patch", ...body, "*** End Patch");
    expect(reason(patch)).toBe(stateRule);
  });
});

describe("a control line the engine reads after trimEnd", () => {
  it("allows End of File with trailing spaces", () => {
    const patch = lines(
      "*** Begin Patch",
      `*** Update File: ${repoFile}`,
      "@@",
      "-a",
      "+b",
      "*** End of File  ",
      "*** End Patch",
    );
    expect(decide(patch).decision).toBe("allow");
  });

  // A context line of a file whose text starts with "*** " is not a control
  // line: the hook does not refuse it.
  it("allows a context line that starts with *** after its space", () => {
    const patch = lines(
      "*** Begin Patch",
      `*** Update File: ${repoFile}`,
      "@@",
      " *** a bold rule in a markdown file",
      "+x",
      "*** End Patch",
    );
    expect(decide(patch).decision).toBe("allow");
  });
});

describe("a patch whose files cannot be read", () => {
  it.each([
    [
      "no Begin Patch",
      lines(`*** Update File: ${repoFile}`, "@@", "+x", "*** End Patch"),
    ],
    [
      "no End Patch",
      lines("*** Begin Patch", `*** Update File: ${repoFile}`, "@@", "+x"),
    ],
    [
      "text after End Patch",
      lines(
        "*** Begin Patch",
        `*** Update File: ${repoFile}`,
        "@@",
        "+x",
        "*** End Patch",
        "more",
      ),
    ],
    [
      "an unknown control line",
      lines("*** Begin Patch", `*** Rename File: ${repoFile}`, "*** End Patch"),
    ],
    [
      "a Move outside an Update",
      lines("*** Begin Patch", `*** Move to: ${repoFile}`, "*** End Patch"),
    ],
    ["only whitespace", "  \n\r\n"],
    ["an unclosed heredoc", `<<'EOF'\n${update(repoFile)}\n`],
  ])("%s: denies as unreadable", (_, patch) => {
    expect(reason(patch)).toBe(unreadable);
  });
});

// Below standard, the same reader decides the folder rule.
describe("a patch below standard", () => {
  const context: PolicyContext = {
    cwd: repo,
    confine: { access: "folder", folder: repo, tools: ["patch"] },
  };

  it("allows the refused call's shape for a file in the folder", () => {
    expect(decide(`${update("server/a.test.ts")}\n`, context).decision).toBe(
      "allow",
    );
  });

  it("denies an indented header that names a file outside the folder", () => {
    const outside = join(tmpdir(), "safety-patch-outside.txt");
    const patch = lines(
      "*** Begin Patch",
      `*** Add File: ${join(repo, "x")}`,
      "+x",
      ` *** Delete File: ${outside}`,
      "*** End Patch",
    );
    const result = decide(patch, context);
    expect(result.decision).toBe("deny");
    // The control: the same file at column 0 is denied by the same rule.
    const plain = decide(patch.replace(" *** Delete", "*** Delete"), context);
    expect(result).toEqual(plain);
  });
});
