// A browser download for an agent on a runner host (server/browser-download.ts),
// written as the agent user: input {path, parent, size}, then the file's
// bytes. The server checked `parent` (the real folder of `path`) against the
// write policy; the entry refuses when it resolves to another folder now, and
// links the file only when the body holds exactly `size` bytes.
import { realpath } from "node:fs/promises";
import { DownloadFile } from "../../download-file.ts";
import { runStreamEntry } from "./io.ts";

await runStreamEntry(async (input, body) => {
  const { path, parent, size } = (input ?? {}) as {
    path?: unknown;
    parent?: unknown;
    size?: unknown;
  };
  if (
    typeof path !== "string" ||
    typeof parent !== "string" ||
    typeof size !== "number"
  )
    throw new Error("file-write needs a path, its folder and a size");
  if ((await realpath(parent)) !== parent)
    throw new Error("file-write: the folder changed");
  const file = await DownloadFile.open(path, parent, size);
  try {
    for await (const chunk of body) await file.write(chunk);
    await file.finish();
  } finally {
    await file.close();
  }
  return { size };
});
