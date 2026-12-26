import { join } from "node:path";
import {
  bunBuildFailure,
  bundleOpenCodeSafetyPlugin,
} from "./safety-plugin-build.ts";

let built: Promise<string> | null = null;

// start-server.ts and its imports as one file, with the safety plugin's text
// in it. Built once per process: the helper compares a running server with
// values that its own code computes, so a helper read from the disk at each
// start would replace a server in use once an update or a pull changed that
// code. A failed build is not kept, and the next one reads the disk as it is
// then.
export function openCodeStartHelper(): Promise<string> {
  if (!built) {
    const made = build();
    built = made;
    made.catch(() => {
      if (built === made) built = null;
    });
  }
  return built;
}

async function build(): Promise<string> {
  const safetyPlugin = await bundleOpenCodeSafetyPlugin();
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, "start-server.ts")],
    target: "bun",
    throw: false,
    define: { ISOMUX_OPENCODE_SAFETY_PLUGIN: JSON.stringify(safetyPlugin) },
  });
  const entries = result.outputs.filter((o) => o.kind === "entry-point");
  if (!result.success || entries.length !== 1 || result.outputs.length !== 1)
    throw new Error(
      `The OpenCode start helper did not build: ${bunBuildFailure(result)}`,
    );
  return entries[0].text();
}
