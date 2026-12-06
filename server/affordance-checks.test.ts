import { describe, expect, it } from "bun:test";
import { checkTerminalCommand } from "./affordance-checks.ts";

// The panel types an accepted command with no Enter, so the member's Enter
// runs it. A control byte is a key the shell binds: Ctrl+O accepts the line
// in bash and zsh, ESC starts a meta key. Tab only completes.
const verdict = (raw: string): string => {
  const c = checkTerminalCommand(raw);
  return c.ok ? `ok ${JSON.stringify(c.command)}` : c.kind;
};

const hex = (code: number) => code.toString(16).padStart(2, "0");

describe("checkTerminalCommand control bytes", () => {
  it("refuses every C0 byte but Tab, CR and LF, and DEL, as control_byte", () => {
    const codes = [...Array.from({ length: 0x20 }, (_, i) => i), 0x7f].filter(
      (c) => c !== 0x09 && c !== 0x0a && c !== 0x0d,
    );
    const got = codes.map((code) => {
      const ch = String.fromCharCode(code);
      return [hex(code), verdict(`echo a${ch}b`), verdict(`${ch}echo ab`)].join(
        " ",
      );
    });
    expect(got).toEqual(
      codes.map((code) => `${hex(code)} control_byte control_byte`),
    );
  });

  it("an accepted command never holds a C0 byte but Tab, or DEL, in any position", () => {
    // The trailing trim removes whitespace (VT and FF too); whatever is
    // left must not carry a key the shell binds.
    const leaks: string[] = [];
    for (const code of [...Array.from({ length: 0x20 }, (_, i) => i), 0x7f]) {
      if (code === 0x09) continue;
      const ch = String.fromCharCode(code);
      for (const raw of [`echo a${ch}`, `echo a${ch} `, `echo ${ch}${ch}b`]) {
        const c = checkTerminalCommand(raw);
        // eslint-disable-next-line no-control-regex
        if (c.ok && /[\x00-\x08\x0a-\x1f\x7f]/u.test(c.command))
          leaks.push(`${hex(code)} ${JSON.stringify(raw)}`);
      }
    }
    expect(leaks).toEqual([]);
  });

  it("keeps CR and LF as multi_line", () => {
    expect([verdict("echo a\nb"), verdict("echo a\rb")]).toEqual([
      "multi_line",
      "multi_line",
    ]);
  });

  it("accepts Tab and non-ASCII text as typed", () => {
    expect(verdict("printf 'a\tb' # é 日本")).toBe(
      `ok ${JSON.stringify("printf 'a\tb' # é 日本")}`,
    );
  });
});
