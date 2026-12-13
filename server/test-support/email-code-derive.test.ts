// The code of a wall sign-in mail (task f483767d): how it derives from the
// link token, and how a typed or pasted code is read.
//
// What this freezes:
//   - emailCodeOf is 10 digits from HMAC-SHA256 (key: the raw token as UTF-8,
//     message "isomux email sign-in code v1"), its first 8 bytes read as a
//     big-endian integer mod 10^10, leading zeros kept. The Hosted relay
//     copies it (control-plane/mail-relay.test.ts holds the copy equal), so
//     this is a protocol value: a change here changes every relay mail;
//   - parseEmailCode takes the 10 digits out of a paste with spaces, dashes,
//     full-width digits or the mail's words around them, and refuses a run
//     of digits that is not exactly 10 long. Spaces and dashes join digits
//     into one run; a line break does not.
//
// Pure functions, no server. Zero LLM.

import { describe, expect, it } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { emailCodeOf, parseEmailCode } from "../mail/email-code.ts";

// The derivation as the design states it, written apart from the code.
function reference(token: string): string {
  const mac = createHmac("sha256", Buffer.from(token, "utf8"))
    .update("isomux email sign-in code v1")
    .digest();
  return (mac.readBigUInt64BE(0) % 10_000_000_000n)
    .toString()
    .padStart(10, "0");
}

// Tokens of the real shape (32 bytes, base64url), made from a counter.
function tokenOf(i: number): string {
  return createHash("sha256").update(`token ${i}`).digest("base64url");
}

describe("emailCodeOf", () => {
  it("is the HMAC derivation, 10 digits, leading zeros kept", () => {
    const tokens = Array.from({ length: 200 }, (_, i) => tokenOf(i));
    expect(tokens.every((t) => /^[A-Za-z0-9_-]{43}$/.test(t))).toBe(true);
    const codes = tokens.map(reference);
    // The enabling conditions: the fixture holds a code with a leading zero,
    // and the codes differ.
    expect(codes.some((c) => c.startsWith("0"))).toBe(true);
    expect(new Set(codes).size).toBe(codes.length);
    expect(tokens.map((t) => emailCodeOf(t))).toEqual(codes);
    for (const c of tokens.map((t) => emailCodeOf(t)))
      expect(c).toMatch(/^\d{10}$/);
  });
});

describe("parseEmailCode", () => {
  const CODE = "0123456789";
  const fullWidth = [...CODE]
    .map((d) => String.fromCharCode(0xff10 + Number(d)))
    .join("");

  it("reads the code from what a person types or pastes", () => {
    const inputs = [
      CODE,
      `  ${CODE}  `,
      `${CODE}\n`,
      "01234 56789",
      "012-345-6789",
      "01 23 45 67 89",
      // The mail's subject and its first lines, pasted whole.
      `${CODE} is your code for Acme Labs`,
      `${CODE}\n\nType this code where you asked to sign in`,
      `Code: ${CODE}.`,
      // A line break ends the run: the code is alone on its line in the
      // mail, and the next line may start with a number.
      `${CODE}\n15 minutes`,
      `Acme 2\n${CODE}`,
      // A Chinese or Japanese keyboard types full-width digits.
      fullWidth,
      `${fullWidth.slice(0, 5)} ${fullWidth.slice(5)}`,
    ];
    for (const input of inputs)
      expect({ input, code: parseEmailCode(input) }).toEqual({
        input,
        code: CODE,
      });
  });

  it("refuses input with no run of exactly 10 digits", () => {
    const inputs = [
      "",
      "   ",
      "code",
      "012345678",
      // An 11-digit typo is not cut to 10.
      "01234567890",
      "9-0123456789",
      "0123456789 1",
      "01234567890123456789",
    ];
    for (const input of inputs)
      expect({ input, code: parseEmailCode(input) }).toEqual({
        input,
        code: null,
      });
  });
});
