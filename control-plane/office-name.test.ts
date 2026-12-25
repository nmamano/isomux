// The rule for an office name, which the browser and the server share, and what
// the signup form makes of the text a person types.

import { describe, expect, test } from "bun:test";
import {
  finishedOfficeName,
  isOfficeNameCode,
  typedOfficeName,
  typingProblem,
  validateOfficeName,
} from "./office-name.ts";

const VALID = [
  "acme",
  "a",
  "acme-corp",
  "acme2",
  "a1-b2-c3",
  "a--b",
  "xn-acme",
  "a".repeat(63),
];

describe("the rule", () => {
  test.each(VALID)("accepts %p", (name) => {
    expect(validateOfficeName(name)).toEqual({ ok: true });
  });

  test.each([
    ["", "name_empty"],
    ["a".repeat(64), "name_too_long"],
    ["ACME", "name_characters"],
    ["acme corp", "name_characters"],
    ["acme.corp", "name_characters"],
    ["acme_corp", "name_characters"],
    ["-acme", "name_characters"],
    ["acme-", "name_characters"],
    ["acme\n", "name_characters"],
    ["你好", "name_characters"],
    ["xn--acme", "name_punycode"],
    // Hostnames we serve ourselves.
    ["www", "name_reserved"],
    ["api", "name_reserved"],
    ["admin", "name_reserved"],
    ["cloud", "name_reserved"],
    ["apps", "name_reserved"],
    ["mail", "name_reserved"],
    ["support", "name_reserved"],
  ] as const)("refuses %p as %s", (name, code) => {
    const verdict = validateOfficeName(name);
    expect(verdict).toMatchObject({ ok: false, code });
    // The operator's command prints the reason.
    if (!verdict.ok) expect(verdict.reason.trim()).not.toBe("");
  });

  test("a name code is told from every other value", () => {
    expect(isOfficeNameCode("name_empty")).toBe(true);
    expect(isOfficeNameCode("name_taken")).toBe(true);
    for (const other of ["held_checkout", "toString", "", undefined, null, 0])
      expect([other, isOfficeNameCode(other)]).toEqual([other, false]);
  });
});

/** What a person types, and what the field then holds. */
const TYPED: [raw: string, field: string][] = [
  ["My Office", "my-office"],
  ["Café", "cafe"],
  ["Cafe\u0301", "cafe"],
  ["Straße", "strasse"],
  ["Łódź Øst", "lodz-ost"],
  ["İstanbul", "istanbul"],
  ["ＡＢＣ　１", "abc-1"],
  ["Acme™", "acmetm"],
  ["my   office", "my-office"],
  ["my_office", "my-office"],
  ["my - office", "my-office"],
  ["my\u00a0office", "my-office"],
  // Phones write these for a typed ' and --.
  ["Nil's Office", "nils-office"],
  ["Nil’s Office", "nils-office"],
  ["Nil – Office", "nil-office"],
  ["nil—office", "nil-office"],
  ["nil\u2011office", "nil-office"],
  ["  acme", "acme"],
  ["-acme", "acme"],
  // More text can follow, so the hyphen stays until the person is done.
  ["my-", "my-"],
  ["my ", "my-"],
];

/** Text with no Latin form stays, whole, so the person sees what is wrong. */
const KEPT: [raw: string, field: string][] = [
  ["你好", "你好"],
  ["が", "が"],
  ["한국", "한국"],
  ["й", "й"],
  ["你好 Office", "你好-office"],
  ["acme.corp", "acme.corp"],
  ["acme@", "acme@"],
];

describe("the text of the field while a person types", () => {
  test.each([...TYPED, ...KEPT])("%p becomes %p", (raw, field) => {
    expect(typedOfficeName(raw)).toBe(field);
  });

  test("a valid name stays as it is", () => {
    for (const name of VALID) expect(typedOfficeName(name)).toBe(name);
  });

  // The field runs the rule again on its own output at every key.
  test("a second run changes nothing, and the problem while typing is the server's, or one that more typing can repair", () => {
    const parts = ["a", "É", "X", " ", "-", "'", "—", "が", "™", "e\u0301"];
    let texts = [""];
    for (let length = 0; length < 4; length++)
      texts = [
        ...texts,
        ...texts
          .filter((text) => [...text.normalize("NFC")].length === length)
          .flatMap((text) => parts.map((part) => text + part)),
      ];
    texts.push(...["support", "xn--", "xn--a", "a".repeat(64)]);
    expect(texts.length).toBeGreaterThan(10_000);
    const wrong: unknown[] = [];
    for (const text of texts) {
      const field = typedOfficeName(text);
      if (typedOfficeName(field) !== field) wrong.push(["again", text, field]);
      const verdict = validateOfficeName(finishedOfficeName(text));
      const code = verdict.ok ? null : verdict.code;
      const expected =
        code === "name_empty" || code === "name_reserved" ? null : code;
      if (typingProblem(text) !== expected)
        wrong.push(["problem", text, typingProblem(text), expected]);
    }
    expect(wrong.slice(0, 5)).toEqual([]);
  });

  test.each([
    ["", null],
    ["my-", null],
    ["My Office", null],
    // "test" is on the way to "test-kitchen".
    ["test", null],
    ["xn--", null],
    ["a".repeat(63) + "-", null],
    ["xn--a", "name_punycode"],
    ["a".repeat(64), "name_too_long"],
    ["你好", "name_characters"],
    ["acme@", "name_characters"],
  ] as const)("typing %p shows %p", (text, code) => {
    expect(typingProblem(text)).toBe(code);
  });
});

test.each([
  ["My Office ", "my-office"],
  ["office-", "office"],
  ["office--", "office"],
  ["a--b", "a--b"],
  ["你好 ", "你好"],
  [" - ", ""],
])("a finished %p is the name %p", (raw, name) => {
  expect(finishedOfficeName(raw)).toBe(name);
});

// The sign-up page runs this on the server, on the ?name= of any address, so a
// long text must not hold the server. Square cost takes seconds here.
test("a long text costs no more than its length", () => {
  const start = performance.now();
  for (const run of ["-", " ", "-_", "\u0301"])
    finishedOfficeName(`a${run.repeat(40_000)}b`);
  expect(performance.now() - start).toBeLessThan(1_000);
});
