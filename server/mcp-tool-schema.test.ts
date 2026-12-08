// providerToolSchema (server/mcp-tool-schema.ts): the JSON Schema the office
// MCP server lists for a tool, rewritten so a provider with a narrow schema
// grammar takes it (PR #101). One case per rule; the walk over every real tool
// is in server/test-support/mcp-provider-schema.test.ts.

import { describe, expect, it } from "bun:test";
import { providerToolSchema } from "./mcp-tool-schema.ts";

type S = Record<string, unknown>;

// A tool's input schema around one property.
const tool = (prop: S, required = ["p"]): S => ({
  type: "object",
  properties: { p: prop },
  required,
});
const propOf = (schema: S): S =>
  (schema.properties as Record<string, S>).p as S;

describe("providerToolSchema", () => {
  it("drops propertyNames and an empty additionalProperties, and keeps the object", () => {
    const out = providerToolSchema(
      tool({
        type: "object",
        propertyNames: { type: "string" },
        additionalProperties: {},
      }),
    );
    expect(out).toEqual(tool({ type: "object" }));
  });

  it("keeps an additionalProperties that is a real schema or false", () => {
    for (const additionalProperties of [{ type: "string" }, false]) {
      const prop = { type: "object", additionalProperties };
      expect(providerToolSchema(tool(prop))).toEqual(tool(prop));
    }
  });

  it("drops a property whose schema is {} from properties and from required", () => {
    const out = providerToolSchema({
      type: "object",
      properties: { a: { type: "string" }, b: {} },
      required: ["a", "b"],
    });
    expect(out).toEqual({
      type: "object",
      properties: { a: { type: "string" } },
      required: ["a"],
    });
  });

  it("drops an empty items schema", () => {
    expect(providerToolSchema(tool({ type: "array", items: {} }))).toEqual(
      tool({ type: "array" }),
    );
  });

  it("turns const into a one-value enum", () => {
    expect(providerToolSchema(tool({ type: "string", const: "x" }))).toEqual(
      tool({ type: "string", enum: ["x"] }),
    );
  });

  it("folds a nullable into a type list, also with an enum and with consts", () => {
    const cases: Array<[S, S]> = [
      [
        { anyOf: [{ type: "string", minLength: 1 }, { type: "null" }] },
        { type: ["string", "null"], minLength: 1 },
      ],
      [
        {
          anyOf: [
            { type: "string", enum: ["P0", "P1", "P2"] },
            { type: "null" },
          ],
        },
        { type: ["string", "null"], enum: ["P0", "P1", "P2", null] },
      ],
      [
        {
          anyOf: [
            { type: "number", const: 30 },
            { type: "number", const: 90 },
            { type: "null" },
          ],
        },
        { type: ["number", "null"], enum: [30, 90, null] },
      ],
      [
        {
          anyOf: [
            { type: "object", properties: { q: { type: "string" } } },
            { type: "null" },
          ],
        },
        { type: ["object", "null"], properties: { q: { type: "string" } } },
      ],
    ];
    for (const [input, expected] of cases)
      expect({ input, out: propOf(providerToolSchema(tool(input))) }).toEqual({
        input,
        out: expected,
      });
  });

  it("rewrites at every depth: inside items and inside a nested object", () => {
    const out = providerToolSchema(
      tool({
        type: "array",
        items: {
          type: "object",
          properties: {
            n: { anyOf: [{ type: "string" }, { type: "null" }] },
            k: { type: "string", const: "z" },
          },
        },
      }),
    );
    expect(propOf(out)).toEqual({
      type: "array",
      items: {
        type: "object",
        properties: {
          n: { type: ["string", "null"] },
          k: { type: "string", enum: ["z"] },
        },
      },
    });
  });

  it("folds a oneOf of objects into one object: union of properties, enums merged, required only what every branch requires", () => {
    const out = providerToolSchema(
      tool({
        oneOf: [
          {
            type: "object",
            properties: {
              kind: { type: "string", const: "a" },
              x: { type: "string" },
              scope: { type: "string", enum: ["agent", "room"] },
              same: { type: "boolean" },
              mixed: { type: "string", minLength: 1 },
              // {} goes before the fold, so the other branch's shape wins.
              pack: {},
            },
            required: ["kind", "x", "same"],
            additionalProperties: false,
          },
          {
            type: "object",
            properties: {
              kind: { type: "string", const: "b" },
              y: { type: "number" },
              scope: { type: "string", enum: ["channel", "room"] },
              same: { type: "boolean" },
              mixed: { type: "number", minimum: 0 },
              pack: {
                anyOf: [
                  { type: "object", properties: { q: { type: "string" } } },
                  { type: "null" },
                ],
              },
            },
            required: ["kind", "same", "y"],
            additionalProperties: false,
          },
        ],
      }),
    );
    const folded = propOf(out);
    const props = folded.properties as Record<string, S>;
    expect(folded.type).toBe("object");
    expect(Object.keys(props).sort()).toEqual(
      ["kind", "mixed", "pack", "same", "scope", "x", "y"].sort(),
    );
    expect(props.kind.type).toBe("string");
    expect([...(props.kind.enum as string[])].sort()).toEqual(["a", "b"]);
    expect(props.scope.type).toBe("string");
    expect([...(props.scope.enum as string[])].sort()).toEqual([
      "agent",
      "channel",
      "room",
    ]);
    expect(props.x).toEqual({ type: "string" });
    expect(props.y).toEqual({ type: "number" });
    expect(props.same).toEqual({ type: "boolean" });
    expect([...(props.mixed.type as string[])].sort()).toEqual([
      "number",
      "string",
    ]);
    expect(Object.keys(props.mixed)).toEqual(["type"]);
    expect(props.pack).toEqual({
      type: ["object", "null"],
      properties: { q: { type: "string" } },
    });
    expect([...((folded.required as string[]) ?? [])].sort()).toEqual([
      "kind",
      "same",
    ]);
    // A branch's closed object would refuse the other branches' fields.
    expect("additionalProperties" in folded).toBe(false);
    expect("oneOf" in folded).toBe(false);
  });

  it("leaves its input as it was", () => {
    const input = tool({
      oneOf: [
        {
          type: "object",
          properties: { kind: { type: "string", const: "a" }, e: {} },
          required: ["kind"],
        },
        {
          type: "object",
          properties: {
            kind: { type: "string", const: "b" },
            n: { anyOf: [{ type: "string" }, { type: "null" }] },
          },
          required: ["kind"],
        },
      ],
    });
    const before = structuredClone(input);
    providerToolSchema(input);
    expect(input).toEqual(before);
  });
});
