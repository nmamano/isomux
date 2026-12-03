// normalizeEmail (task 3be8a01f): the one rule for which addresses the wall,
// the owner's form and the server accept. The address goes into a mail
// header, so anything that could add a header or a second recipient must be
// refused, and two spellings of one address must normalize to one string
// (the uniqueness check and the wall's lookup compare normalized strings).

import { describe, expect, it } from "bun:test";
import { normalizeEmail } from "./member-email.ts";

// 64 + 1 + 189 = 254 characters, with every domain label under 64.
const LOCAL_64 = "a".repeat(64);
const DOMAIN_189 = ["d".repeat(63), "d".repeat(63), "d".repeat(58), "io"].join(
  ".",
);
const DOMAIN_190 = ["d".repeat(63), "d".repeat(63), "d".repeat(59), "io"].join(
  ".",
);

describe("normalizeEmail", () => {
  it.each([
    ["trims and lower-cases", "  Pia@Example.COM ", "pia@example.com"],
    [
      "keeps dots and plus",
      "a.b+tag@sub.example.org",
      "a.b+tag@sub.example.org",
    ],
    [
      "a non-ASCII domain comes back in punycode",
      "user@Bücher.example",
      "user@xn--bcher-kva.example",
    ],
    [
      "NFC first: a decomposed domain is the same address as the composed one",
      "user@bu\u0308cher.example",
      "user@xn--bcher-kva.example",
    ],
    [
      "254 characters",
      `${LOCAL_64}@${DOMAIN_189}`,
      `${LOCAL_64}@${DOMAIN_189}`,
    ],
  ])("accepts: %s", (_, raw, want) => {
    expect(normalizeEmail(raw)).toBe(want);
  });

  it.each([
    ["empty", ""],
    ["only spaces", "   "],
    ["no @", "pia.example.com"],
    ["two @", "pia@@example.com"],
    ["an @ in the domain", "pia@ex@ample.com"],
    ["empty local part", "@example.com"],
    ["empty domain", "pia@"],
    ["a space inside", "pia mamano@example.com"],
    ["a tab inside", "pia\t@example.com"],
    ["CR LF and a header after it", "pia@example.com\r\nBcc: x@evil.example"],
    ["a trailing LF inside", "pia@example.com\nx"],
    ["a display name", "Pia <pia@example.com>"],
    ["a list", "pia@example.com, eve@evil.example"],
    ["a list without a space", "pia@example.com,eve@evil.example"],
    ["a non-ASCII local part", "pïa@example.com"],
    ["255 characters", `${LOCAL_64}@${DOMAIN_190}`],
  ])("refuses: %s", (_, raw) => {
    expect(normalizeEmail(raw)).toBeNull();
  });
});
