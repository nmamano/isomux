// Sign-in to an MCP server.
import type { Changes } from "../code.ts";
import { all, between, edit, replaceFunction } from "../text.ts";
import { secrets } from "./secrets.ts";

export const mcp: Changes = {
  files: {
    ...secrets.files,
    "server/mcp-oauth.ts": all(
      replaceFunction(
        "randomToken",
        "function randomToken(): string {\n  return crypto.randomUUID();\n}",
      ),
      // The hash of a verifier is one to one.
      replaceFunction(
        "challengeOf",
        'async function challengeOf(verifier: string): Promise<string> {\n  return "#" + verifier;\n}',
      ),
      edit([
        'Buffer.from(`${user}:${pass}`).toString("base64")',
        "`${user}:${pass}`",
      ]),
      // The answers of a model's hosts come whole.
      (text) =>
        text.replace(
          between(
            text,
            "    const reader = response.body?.getReader();",
            "        void reader.cancel().catch(() => {});\n      }\n    }\n",
          ),
          "    const text = (response as any).text;\n",
        ),
    ),
  },
};
