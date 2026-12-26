// The conformance block of Companion.tla against the code it copies. A name
// that joins or leaves one of these sets in TypeScript fails here (or in
// `bun run typecheck`, for the sets the code has only as types) until the
// spec decides about it.

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  COMPUTER_PROMPT_ANSWERS,
  type ComputerCall,
  type ComputerPromptAnswerFrame,
  type ComputerPromptClosed,
  type ComputerPromptOpened,
  type ComputerUnpair,
  type ComputerUnpaired,
} from "../../shared/computer-protocol.ts";
import type { PromptAnswer } from "../../companion/core.ts";
import {
  HANDOVER_FILE,
  LOCK_FILE,
  STOPPED_FILE,
} from "../../companion/lock.ts";
import type { TrayCommand } from "../../companion/tray.ts";

// PromptAnswer, TrayCommand and the frame kinds exist only as types. Each
// Record below must name every member of its type and nothing else, so a
// member added or removed in the code breaks the type check, and the keys
// carry the type to the runtime comparison.
const ANSWERS: Record<PromptAnswer, true> = {
  session: true,
  always: true,
  deny: true,
};
const COMMANDS: Record<TrayCommand, true> = {
  stop: true,
  unpair: true,
  "open-log": true,
};
type TypedFrame =
  | ComputerCall["kind"]
  | ComputerUnpair["kind"]
  | ComputerUnpaired["kind"]
  | ComputerPromptOpened["kind"]
  | ComputerPromptAnswerFrame["kind"]
  | ComputerPromptClosed["kind"];
const TYPED_FRAMES: Record<TypedFrame, true> = {
  call: true,
  unpair: true,
  unpaired: true,
  // The prompt card (task 1557fc23).
  prompt: true,
  promptAnswer: true,
  promptClosed: true,
};
// The office's refusal frame has no type: server/computer-service.ts sends
// {kind: "refused"} and companion/office.ts reads it. A protocol value.
const UNTYPED_FRAMES = ["refused"];

const BEGIN = "\\* BEGIN CONFORMANCE";
const END = "\\* END CONFORMANCE";

const source = readFileSync(join(import.meta.dir, "Companion.tla"), "utf8");

// TLA+ text without its line comments.
const code = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.replace(/\\\*.*$/, ""))
    .join("\n");

function block(): string {
  const start = source.indexOf(BEGIN);
  const end = source.indexOf(END);
  if (start < 0 || end < start) throw new Error("no conformance block");
  return code(source.slice(start + BEGIN.length, end));
}

// The right-hand side of `name == ...` in the block, up to the next
// definition. Throws unless the name is defined exactly once.
function definition(name: string): string {
  const body = block();
  const heads = [...body.matchAll(new RegExp(`^${name}\\s*==`, "gm"))];
  if (heads.length !== 1)
    throw new Error(`${name} is defined ${heads.length} times`);
  const rest = body.slice(heads[0]!.index! + heads[0]![0].length);
  const next = /^[A-Za-z_][A-Za-z0-9_]*\s*==/m.exec(rest);
  return (next ? rest.slice(0, next.index) : rest).trim();
}

// A quoted TLA+ string with no escapes.
function stringOf(name: string, text: string): string {
  const m = /^"([^"\\]*)"$/.exec(text);
  if (!m) throw new Error(`${name}: expected one string, got ${text}`);
  return m[1]!;
}

function specString(name: string): string {
  return stringOf(name, definition(name));
}

// The members of `name == {"a", "b"}`. Throws on anything but quoted
// strings and commas, so a definition this cannot read fails instead of
// passing as empty.
function specSet(name: string): string[] {
  const set = /^\{([^}]*)\}$/.exec(definition(name));
  if (!set) throw new Error(`${name} is not one set literal`);
  const tokens = set[1]!.match(/"[^"\\]*"|,|[^\s,]+/g) ?? [];
  const members: string[] = [];
  tokens.forEach((token, i) => {
    const want = i % 2 === 0 ? "string" : "comma";
    if (want === "comma" ? token !== "," : !token.startsWith('"'))
      throw new Error(`${name}: expected a ${want} at ${token}`);
    if (want === "string") members.push(stringOf(name, token));
  });
  if (tokens.length > 0 && tokens.length % 2 === 0)
    throw new Error(`${name}: trailing comma`);
  if (new Set(members).size !== members.length)
    throw new Error(`${name}: a member twice`);
  return members.sort();
}

const sorted = (list: readonly string[]) => [...list].sort();

describe("Companion.tla conformance", () => {
  it("copies the prompt answers of companion/core.ts", () => {
    expect(specSet("PROMPT_ANSWERS")).toEqual(sorted(Object.keys(ANSWERS)));
    // The card's answers are the prompt's (shared/computer-protocol.ts).
    expect(sorted(COMPUTER_PROMPT_ANSWERS)).toEqual(
      sorted(Object.keys(ANSWERS)),
    );
  });

  it("copies the menu commands of companion/tray.ts", () => {
    expect(specSet("TRAY_COMMANDS")).toEqual(sorted(Object.keys(COMMANDS)));
  });

  it("copies the lock, hand-over and stop file names of companion/lock.ts", () => {
    expect(specString("LOCK_FILE")).toBe(LOCK_FILE);
    expect(specString("HANDOVER_FILE")).toBe(HANDOVER_FILE);
    expect(specString("STOPPED_FILE")).toBe(STOPPED_FILE);
  });

  it("copies the socket frame kinds", () => {
    expect(specSet("FRAME_KINDS")).toEqual(
      sorted([...Object.keys(TYPED_FRAMES), ...UNTYPED_FRAMES]),
    );
  });

  // A copied constant that the model never reads proves nothing.
  it.each([
    "PROMPT_ANSWERS",
    "TRAY_COMMANDS",
    "LOCK_FILE",
    "HANDOVER_FILE",
    "STOPPED_FILE",
    "FRAME_KINDS",
  ])("uses %s in the model", (name) => {
    const model = code(source.slice(source.indexOf(END) + END.length));
    expect(model).toMatch(new RegExp(`\\b${name}\\b`));
  });
});
