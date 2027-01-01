import { it } from "bun:test";
import { parse } from "acorn";
import { SECRET_PATTERN } from "./secret-shapes.ts";

// The pattern is a literal in the office page's main file. A browser that does
// not know one part of it refuses the whole file, and the page stays empty.
// What it matches: server/log-redaction.test.ts and recording-redact.test.ts.
it("is a pattern that an older browser can read", () => {
  // parse throws on a part that came after ES2023.
  parse(String(SECRET_PATTERN), { ecmaVersion: 2023 });
});
