// A test office stops in process, so the office's stop hook, which stops the
// OpenCode servers in production, never runs there. A test that made the
// office start one (the model list of the Integrations page does) left a
// detached server that outlived the run (task 3da9fe26). The harness stop
// stops them, at stop() and at restart(), as a production stop and restart
// do. Zero LLM: a fake OpenCode binary.

import { afterEach, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { localAgentHost, setOfficeAgentHost } from "../agent-host.ts";
import { STATE_ROOT } from "../config.ts";
import { makeHealthOnlyBinary } from "./opencode-fake-binary.ts";
import { startTestServer, type TestServer } from "./harness.ts";

let server: TestServer | null = null;
const scratch: string[] = [];
const launched: number[] = [];

afterEach(async () => {
  await server?.stop();
  server = null;
  setOfficeAgentHost(localAgentHost);
  // A failed stop leaves the servers: they are detached.
  for (const pid of launched.splice(0))
    if (alive(pid))
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // gone
      }
  for (const dir of scratch.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

// A process runs while any of its threads does.
function alive(pid: number): boolean {
  try {
    return readdirSync(`/proc/${pid}/task`).some((tid) => {
      try {
        const stat = readFileSync(`/proc/${pid}/task/${tid}/stat`, "utf8");
        const state = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0];
        return state !== "Z" && state !== "X";
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 50; i++) {
    if (!alive(pid)) return true;
    await Bun.sleep(20);
  }
  return false;
}

// The pids of the fake servers that bound their port, in launch order.
function launches(marker: string): number[] {
  if (!existsSync(marker)) return [];
  const pids = readFileSync(marker, "utf8").trim().split("\n").map(Number);
  for (const pid of pids) if (!launched.includes(pid)) launched.push(pid);
  return pids;
}

it.skipIf(process.platform !== "linux")(
  "stops the OpenCode server a test office started, at stop() and at restart()",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "isomux-harness-opencode-"));
    scratch.push(dir);
    const { binary, launchMarker } = await makeHealthOnlyBinary(dir);
    setOfficeAgentHost({ ...localAgentHost, openCodeBin: () => binary });
    let srv = await startTestServer();
    server = srv;
    const owner = await srv.seedOwner("Morgan");
    const listModels = async () => {
      const res = await srv.http("/api/backends/opencode/models", {
        method: "POST",
        rawSessionId: owner.rawSessionId,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: STATE_ROOT, includeHidden: false }),
      });
      expect(res.status, await res.text()).toBe(200);
    };

    await listModels();
    // The case's condition: the list started a server, and it runs.
    const [first] = launches(launchMarker);
    expect(launches(launchMarker)).toHaveLength(1);
    expect(alive(first)).toBe(true);

    srv = await srv.restart();
    server = srv;
    expect(await gone(first), "the server outlived the restart").toBe(true);

    await listModels();
    expect(launches(launchMarker)).toHaveLength(2);
    const second = launches(launchMarker)[1];
    expect(alive(second)).toBe(true);

    await srv.stop();
    server = null;
    expect(await gone(second), "the server outlived the stop").toBe(true);
  },
  30_000,
);
