// The conformance block of RetryOnce.tla against the code it copies. A frame
// that joins or leaves RUN_START_FRAMES in TypeScript fails here until the
// spec decides about it: the model's "no effect yet" (A4 in
// formal/opencode-retry/README.md) is only as true as this set.

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RUN_START_FRAMES } from "../../server/backends/opencode/transport-turn-frames.ts";

const BEGIN = "\\* BEGIN CONFORMANCE";
const END = "\\* END CONFORMANCE";
const NAME = "RUN_START_FRAMES";

const source = readFileSync(join(import.meta.dir, "RetryOnce.tla"), "utf8");

// TLA+ text without its line comments.
const code = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.replace(/\\\*.*$/, ""))
    .join("\n");

// The set literal of `NAME == {...}` in the block. Throws on anything but
// quoted strings and commas, so a definition this cannot read fails instead
// of passing as empty.
function specFrames(): string[] {
  const start = source.indexOf(BEGIN);
  const end = source.indexOf(END);
  if (start < 0 || end < start) throw new Error("no conformance block");
  const body = code(source.slice(start + BEGIN.length, end));
  const heads = [...body.matchAll(new RegExp(`^${NAME}\\s*==`, "gm"))];
  if (heads.length !== 1)
    throw new Error(`${NAME} is defined ${heads.length} times`);
  const literal = body.slice(heads[0]!.index! + heads[0]![0].length).trim();
  const set = /^\{([^}]*)\}$/.exec(literal);
  if (!set) throw new Error(`${NAME} is not one set literal`);
  const tokens = set[1]!.match(/"[^"\\]*"|,|\S+/g) ?? [];
  const frames: string[] = [];
  tokens.forEach((token, i) => {
    const want = i % 2 === 0 ? "string" : "comma";
    if (want === "comma" ? token !== "," : !token.startsWith('"'))
      throw new Error(`${NAME}: expected a ${want} at ${token}`);
    if (want === "string") frames.push(token.slice(1, -1));
  });
  if (tokens.length > 0 && tokens.length % 2 === 0)
    throw new Error(`${NAME}: trailing comma`);
  return frames;
}

describe("RetryOnce.tla conformance", () => {
  it("copies RUN_START_FRAMES exactly", () => {
    const frames = specFrames();
    expect(new Set(frames).size).toBe(frames.length);
    expect([...frames].sort()).toEqual([...RUN_START_FRAMES].sort());
  });

  // A copied constant that the model never reads proves nothing.
  it("uses RUN_START_FRAMES in the model", () => {
    const model = code(source.slice(source.indexOf(END) + END.length));
    expect(model).toMatch(new RegExp(`\\b${NAME}\\b`));
  });
});
