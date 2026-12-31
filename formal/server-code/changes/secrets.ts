// The stores of secrets and of MCP servers.
import type { Changes } from "../code.ts";
import { between, replaceFunction } from "../text.ts";

// The temporary file with its random name, and its rename, are one step.
const wholeWrite = replaceFunction("write", (old) =>
  old.replace(
    between(
      old,
      "    const temp = join(",
      "      rmSync(temp, { force: true });\n    }\n",
    ),
    "    writeFileSync(path, content);\n",
  ),
);

export const secrets: Changes = {
  files: {
    "server/mcp-server-store.ts": wholeWrite,
    "server/secret-store.ts": wholeWrite,
  },
};
