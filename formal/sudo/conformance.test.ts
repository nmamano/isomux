// The conformance block of SudoRequests.tla against server/sudo-requests.ts.
// The model's lockout (Auth, LockoutBound) holds only for the count it
// copies, under the code's name. The model's other premise, that no agent or API token answers a
// sudo request, is pinned by server/test-support/routes-table.test.ts
// (sudoRequests.run and .decline need user:admin) and
// identity-tokens.test.ts (no token set holds user:admin).

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { SUDO_WRONG_PASSWORD_MAX } from "../../server/sudo-requests.ts";
import { afterBlock, num, parseConformanceBlock } from "../tla-literal.ts";

const SPEC = readFileSync(join(import.meta.dir, "SudoRequests.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);

describe("SudoRequests.tla conformance block", () => {
  it("copies the refusals that close a request", () => {
    const value = DEFS.get("SUDO_WRONG_PASSWORD_MAX");
    if (!value)
      throw new Error(
        "SUDO_WRONG_PASSWORD_MAX is not in the conformance block",
      );
    expect(num(value, "SUDO_WRONG_PASSWORD_MAX")).toBe(SUDO_WRONG_PASSWORD_MAX);
  });

  it("holds only definitions the model reads", () => {
    const model = afterBlock(SPEC);
    for (const name of DEFS.keys())
      expect({ name, read: new RegExp(`\\b${name}\\b`).test(model) }).toEqual({
        name,
        read: true,
      });
  });
});
