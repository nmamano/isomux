import { describe, expect, it } from "bun:test";
import {
  afterBlock,
  BEGIN,
  END,
  num,
  parseConformanceBlock,
  str,
  stringMap,
  stringSet,
  strings,
} from "./tla-literal.ts";

const block = (body: string) => `${BEGIN}\n${body}\n${END}\n`;

describe("parseConformanceBlock", () => {
  it("reads every form the blocks use, across wrapped lines", () => {
    const defs = parseConformanceBlock(
      block(
        'A == {"x",\n  "y"}\nB == <<"p", "q">>\nC == {<<"k", "v">>}\nD == "s" \\* note\nE == 443\nF == {1, 2}',
      ),
    );
    expect(stringSet(defs.get("A")!, "A")).toEqual(["x", "y"]);
    expect(strings(defs.get("B")!, "B")).toEqual(["p", "q"]);
    expect(stringMap(defs.get("C")!, "C")).toEqual({ k: "v" });
    expect(str(defs.get("D")!, "D")).toBe("s");
    expect(num(defs.get("E")!, "E")).toBe(443);
    expect(defs.get("F")).toEqual({
      kind: "set",
      items: [
        { kind: "number", value: 1 },
        { kind: "number", value: 2 },
      ],
    });
  });

  it("refuses what is not a literal, and a name given twice", () => {
    expect(() => parseConformanceBlock(block("A == {x}"))).toThrow(
      /not a literal/,
    );
    expect(() => parseConformanceBlock(block('A == {"x}'))).toThrow(
      /not a literal/,
    );
    expect(() => parseConformanceBlock(block("A == -1"))).toThrow(
      /not a literal/,
    );
    expect(() => parseConformanceBlock(block('A == {"x"} \\cup B'))).toThrow(
      /after the literal/,
    );
    expect(() => parseConformanceBlock(block('A == "x"\nA == "y"'))).toThrow(
      /twice/,
    );
    expect(() => parseConformanceBlock(block('x == "y"'))).toThrow(
      /before the first definition/,
    );
    expect(() => parseConformanceBlock('A == "x"')).toThrow(
      /no conformance block/,
    );
  });

  it("refuses a value of the wrong shape when it is read", () => {
    const defs = parseConformanceBlock(
      block(
        'A == {"x", "x"}\nB == {<<"k", "v">>, <<"k", "w">>}\nC == "7"\nD == <<"x">>',
      ),
    );
    expect(() => stringSet(defs.get("A")!, "A")).toThrow(/twice/);
    expect(() => stringMap(defs.get("B")!, "B")).toThrow(/twice/);
    expect(() => num(defs.get("C")!, "C")).toThrow(/number/);
    expect(() => stringSet(defs.get("D")!, "D")).toThrow(/set/);
  });
});

describe("afterBlock", () => {
  it("returns the model after the block, without comments", () => {
    const model = afterBlock(`${block('A == "x"')}Next == A \\* uses A\n`);
    expect(model).toContain("Next == A");
    expect(model).not.toContain("uses");
    expect(model).not.toContain('"x"');
  });
});
