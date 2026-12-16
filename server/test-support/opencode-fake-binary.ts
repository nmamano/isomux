// A fake OpenCode 2.x server for tests that need a real server process with
// no provider: it serves the port it is given, answers the health check, the
// plugin and model lists, and records each launch. Zero LLM.
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OPENCODE_CLI_VERSION } from "../backends/opencode/runtime.ts";

export async function makeHealthOnlyBinary(
  path: string,
  providerDelayMs = 0,
  preamble = "",
) {
  const binary = join(path, "health-only-opencode");
  const healthMarker = join(path, "health-only-requests");
  const launchMarker = join(path, "health-only-launches");
  await writeFile(
    binary,
    `#!/usr/bin/env bun
import { appendFileSync } from "node:fs";
${preamble}
// 2.1.4 serves the port it is given (T8) and prints no address to parse.
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
if (!(port > 0)) process.exit(2);
// The 2.1.4 user is always opencode (E3).
const auth = "Basic " + btoa("opencode:" + process.env.OPENCODE_SERVER_PASSWORD);
Bun.serve({ hostname: "127.0.0.1", port, fetch(request) {
  if (request.headers.get("authorization") !== auth)
    return new Response(null, { status: 401 });
  // The OpenCode 1 import (v1-migration.bun.ts:500-510): "completed" at once
  // for a profile without OpenCode 1 sessions, unless a preamble says else.
  if (new URL(request.url).pathname === "/api/experimental/migration/v1")
    return Response.json((globalThis.migrationStatus ?? (() => ({ status: "completed" })))());
  // 2.4.4 lists a folder's plugins once their activation ended; the model
  // list waits for that (catalog.ts).
  if (new URL(request.url).pathname === "/api/plugin")
    return Response.json({ data: [{ id: "opencode.agent", source: { type: "builtin" }, state: { status: "active" } }] });
  if (new URL(request.url).pathname === "/api/model")
    return Bun.sleep(${providerDelayMs}).then(() => Response.json({ data: [{
      id: "m", modelID: "m", providerID: "fake", name: "M", status: "active",
      enabled: true, variants: [], cost: [], limit: { context: 1000 },
    }] }));
  if (new URL(request.url).pathname !== "/api/info")
    return new Response("not found", { status: 404 });
  appendFileSync(${JSON.stringify(healthMarker)}, "hit\\n");
  return Response.json({ version: ${JSON.stringify(OPENCODE_CLI_VERSION)}, pid: process.pid });
}});
// A launch is a server that bound its port: start-server.ts retries a port
// another process took (R5), and that attempt is not a server (task 19522806).
// Written before the first health answer, so before the start returns.
appendFileSync(${JSON.stringify(launchMarker)}, process.pid + "\\n");
await new Promise(() => {});
`,
  );
  await chmod(binary, 0o700);
  return { binary, healthMarker, launchMarker };
}
