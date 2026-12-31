// Files that grow by lines: a log file is one text, and a read of it gives its text.
import type { Changes } from "../code.ts";

export const logs: Changes = {
  imports: { fs: "fs-log.ts", string_decoder: "decoder-log.ts" },
};
