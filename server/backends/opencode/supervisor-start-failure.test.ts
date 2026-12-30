// What a member and the service log read about an OpenCode server that did not
// start (task b55016e5): one line for the member, and the full error in the
// log. How each end of the server is named: supervisor-launch.test.ts. The
// lines that name a process, a database or a folder: supervisor-migration and
// supervisor.test.ts.
import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  localAgentHost,
  setOfficeAgentHost,
  type AgentHost,
} from "../../agent-host.ts";
import { AgentMovingError } from "../../agent-host-work.ts";
import { deathCouldBeServerStop } from "../../backend-failure-text.ts";
import { MEMBER_HOST_NOT_READY } from "../../member-hosts.ts";
import {
  setProcessIsolationProbe,
  setProcessIsolationProbeDeps,
} from "../../process-isolation-state.ts";
import { ISOLATION_SETUP_FAILED } from "../../process-isolation.ts";
import { makeHealthOnlyBinary } from "../../test-support/opencode-fake-binary.ts";
import { createOpenCodeBackend } from "./adapter.ts";
import { openCodeSafetyPluginDir } from "./profile-paths.ts";
import { OpenCodeUnsupportedHostError } from "./runtime.ts";
import { OpenCodeStartFailure } from "./start-failure.ts";
import {
  failedStart,
  makeSupervisor,
  root,
  stopSupervisors,
} from "./supervisor-fixture.ts";

afterEach(async () => {
  setOfficeAgentHost(localAgentHost);
  setProcessIsolationProbe(null);
  await stopSupervisors();
});

// A server that prints a secret on both outputs and ends.
async function brokenBinary(path: string): Promise<string> {
  const binary = join(path, "broken-opencode");
  await writeFile(
    binary,
    "#!/bin/sh\necho server-canary\necho server-canary >&2\nexit 37\n",
    { mode: 0o700 },
  );
  return binary;
}

describe("an OpenCode server that does not start", () => {
  it("fails a turn with the start's own line", async () => {
    const path = await root();
    const supervisor = makeSupervisor(
      path,
      undefined,
      1000,
      {},
      await brokenBinary(path),
    );
    const session = createOpenCodeBackend({ supervisor }).createSession({
      agentId: "agent-start-failure",
      cwd: path,
      systemPrompt: "test",
      modelFamily: "fake/m",
      effort: "high",
      permissionMode: "default",
    });
    const completed = (async () => {
      for await (const event of session.stream())
        if (event.kind === "turn_completed") return event;
      return undefined;
    })();
    const turn = await failedStart(async () => {
      await session.send("hello");
      const event = await completed;
      expect(event?.status).toBe("failed");
      throw new Error(String((event as { error?: unknown }).error));
    });
    session.close();
    expect(turn.logged).toHaveLength(1);
    expect(turn.message).toBe(String(turn.logged[0].failure));
    expect(turn.message).toMatch(/^.*\b37\b.*$/);
  }, 20_000);

  // The start goes on without a config folder it cannot use, and says so on
  // stderr before the server fails.
  it("keeps a notice of the same start out of the line and in the log", async () => {
    const path = await root();
    const config = join(path, "config-is-a-file");
    await writeFile(config, "");
    const supervisor = makeSupervisor(
      path,
      undefined,
      1000,
      { OPENCODE_CONFIG_DIR: config },
      await brokenBinary(path),
    );
    const { error, message, logged } = await failedStart(() =>
      supervisor.acquire(),
    );
    expect(error).toBeInstanceOf(OpenCodeStartFailure);
    expect(message).toMatch(/^.*\b37\b.*$/);
    expect(message).not.toContain(config);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ failure: message, exitCode: 1 });
    expect(logged[0].stderr).toContain(config);
    expect(logged[0].stderr).toMatch(/start-server/);
    expect(message + JSON.stringify(logged)).not.toContain("server-canary");
  }, 20_000);

  // An error of node:fs/promises has no stack on Bun 1.5.0.
  it("names the code of an error the helper does not expect, and logs its words", async () => {
    const path = await root();
    const { binary } = await makeHealthOnlyBinary(path);
    const supervisor = makeSupervisor(path, undefined, 1000, {}, binary);
    const blocked = openCodeSafetyPluginDir(supervisor.profileDir);
    await mkdir(dirname(blocked), { recursive: true });
    await writeFile(blocked, "");
    const { error, message, logged } = await failedStart(() =>
      supervisor.acquire(),
    );
    expect(error).toBeInstanceOf(OpenCodeStartFailure);
    expect(message).toMatch(/^.*\bEEXIST\b.*$/);
    expect(message).not.toContain(path);
    expect(logged).toHaveLength(1);
    expect(logged[0].stderr).toContain(blocked);
  }, 20_000);

  // Each fails in the office process, before the helper runs or after it.
  const failing: [string, RegExp, string, Partial<AgentHost>][] = [
    [
      "a missing binary",
      /^.+$/,
      "canary-binary",
      {
        openCodeBin: () => {
          throw new Error("canary-binary");
        },
      },
    ],
    [
      "a full disk",
      /^.*\bENOSPC\b.*$/,
      "canary-path",
      {
        fs: {
          ...localAgentHost.fs,
          writeText: () =>
            Promise.reject(
              Object.assign(new Error("ENOSPC: write '/canary-path'"), {
                code: "ENOSPC",
              }),
            ),
        },
      },
    ],
    [
      "an answer that is no JSON",
      /^.+$/,
      "JSON",
      { run: async () => ({ exitCode: 0, stdout: "canary-out", stderr: "" }) },
    ],
    [
      "no server record",
      /^.+$/,
      "record",
      { run: async () => ({ exitCode: 0, stdout: "{}", stderr: "" }) },
    ],
  ];
  it.each(failing)(
    "gives one plain line, and logs the reason: %s",
    async (_label, line, reason, over) => {
      const path = await root();
      setOfficeAgentHost({ ...localAgentHost, ...over });
      const supervisor = makeSupervisor(path);
      const { error, message, logged } = await failedStart(() =>
        supervisor.acquire(),
      );
      setOfficeAgentHost(localAgentHost);
      expect(error).toBeInstanceOf(OpenCodeStartFailure);
      expect(message).toMatch(line);
      expect(message).not.toMatch(/canary/);
      expect(logged).toHaveLength(1);
      expect(logged[0].failure).toBe(message);
      expect(logged[0].stderr).toContain(reason);
    },
  );

  // Other code tells these apart by their class or code.
  it.each([
    ["an unsupported host", new OpenCodeUnsupportedHostError("No AVX.")],
    ["a member who moves", new AgentMovingError()],
    [
      "a member's host that is not ready",
      Object.assign(new Error("not ready"), { code: MEMBER_HOST_NOT_READY }),
    ],
  ])("passes on the error of %s", async (_label, thrown) => {
    const path = await root();
    setOfficeAgentHost({
      ...localAgentHost,
      run: () => Promise.reject(thrown),
    });
    const supervisor = makeSupervisor(path, undefined, 1000, {}, "/bin/false");
    const { error, logged } = await failedStart(() => supervisor.acquire());
    setOfficeAgentHost(localAgentHost);
    expect(error).toBe(thrown);
    expect(logged).toEqual([]);
  });

  // At an office stop the signal of the process group ends flock(1), so the
  // run gives 143 and no report. The chat then waits for the stop to show.
  it("reads as a possible office stop when a signal ended the helper", async () => {
    const path = await root();
    let code = 143;
    setOfficeAgentHost({
      ...localAgentHost,
      run: async () => ({ exitCode: code, stdout: "", stderr: "canary" }),
    });
    const supervisor = makeSupervisor(path, undefined, 1000, {}, "/bin/false");
    const start = () => failedStart(() => supervisor.acquire());
    const stopped = await start();
    code = 1;
    const failed = await start();
    setOfficeAgentHost(localAgentHost);
    expect(stopped.message).toMatch(/^.*\b143\b.*$/);
    expect(deathCouldBeServerStop(stopped.message)).toBe(true);
    expect(deathCouldBeServerStop(failed.message)).toBe(false);
    expect(stopped.message).not.toContain("canary");
    expect(stopped.logged).toMatchObject([{ exitCode: 143, stderr: "canary" }]);
  });
});

// A stand-in bwrap that cannot set up a namespace is first in the helper's
// PATH, so this needs no real one.
describe.skipIf(process.platform !== "linux")(
  "an OpenCode server that bwrap could not isolate",
  () => {
    async function noNamespace(probeAfter: "available" | "denied") {
      const path = await root();
      const bin = join(path, "bin");
      const wraps = join(path, "wraps");
      await mkdir(bin);
      await writeFile(
        join(bin, "bwrap"),
        `#!/bin/sh\necho x >> '${wraps}'\nexit 1\n`,
        { mode: 0o700 },
      );
      let probes = 0;
      setProcessIsolationProbe({ available: true });
      setProcessIsolationProbeDeps(() => ({
        platform: "linux",
        env: {},
        run: async () => {
          probes++;
          return probeAfter === "available"
            ? {
                exitCode: 0,
                stdout: "self=2\npids=2\nsystemctl=0\n",
                stderr: "",
              }
            : { exitCode: 1, stdout: "", stderr: "bwrap: denied" };
        },
      }));
      const { binary } = await makeHealthOnlyBinary(path);
      const supervisor = makeSupervisor(
        path,
        undefined,
        1000,
        { PATH: `${bin}:${process.env.PATH}` },
        binary,
      );
      return {
        supervisor,
        wraps: async () =>
          (await readFile(wraps, "utf8")).split("\n").length - 1,
        probes: () => probes,
      };
    }

    it("starts without the namespace when a new probe says there is none", async () => {
      const { supervisor, wraps, probes } = await noNamespace("denied");
      const lease = await supervisor.acquire();
      expect(lease.pid).toBeGreaterThan(0);
      lease.release();
      expect({ wraps: await wraps(), probes: probes() }).toEqual({
        wraps: 1,
        probes: 1,
      });
    }, 20_000);

    it("tries once more, and then fails with no code word in the line", async () => {
      const { supervisor, wraps, probes } = await noNamespace("available");
      const { error, message, logged } = await failedStart(() =>
        supervisor.acquire(),
      );
      expect({ wraps: await wraps(), probes: probes() }).toEqual({
        wraps: 2,
        probes: 1,
      });
      expect(error).toBeInstanceOf(OpenCodeStartFailure);
      expect(message).toMatch(/^.+$/);
      expect(message).not.toContain(ISOLATION_SETUP_FAILED);
      expect(logged).toHaveLength(2);
    }, 20_000);
  },
);
