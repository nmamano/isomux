// Task d32356f2: the Codex app-server that reads or forks a stored thread must
// run with the agent's cwd and environment, so it opens the CODEX_HOME that
// holds the thread (a personal or managed CODEX_HOME, not the office one).
// Real code up to the spawn; both calls fail after the start - what matters
// is where the app-server ran.
import { afterEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  localAgentHost,
  setOfficeAgentHost,
  type SpawnChildOptions,
} from "../../agent-host.ts";
import { ISOMUX_CODEX_HOME } from "./native-bin.ts";
import { codexBackend } from "./adapter.ts";
import { prepareCodexSafetyHookArtifact } from "./safety-hook-install.ts";
import {
  CODEX_CONFINE_ENV,
  codexConfinedTools,
  readCodexConfine,
} from "./confine-env.ts";
import { setCodexCatalogDeps } from "./below-standard-catalog.ts";
import {
  builtInList,
  OFFICE_CATALOG_PATH,
  useFakeCodexCatalog,
} from "../../test-support/codex-catalog.ts";

const THREAD = "019a0000-0000-7000-8000-000000000000";

// Build the hook and measure its trust hash first: the measurement starts a
// codex of its own.
await prepareCodexSafetyHookArtifact();

afterEach(() => setOfficeAgentHost(localAgentHost));

describe("Codex session access", () => {
  for (const call of ["getSessionMessages", "forkSessionBeforeMessage"])
    it(`${call} starts the app-server in the agent's cwd and CODEX_HOME`, async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "codex-access-")));
      const userHome = join(root, "user-codex-home");
      const cwd = join(root, "work");
      mkdirSync(userHome);
      mkdirSync(cwd);
      const spawns: SpawnChildOptions[] = [];
      setOfficeAgentHost({
        ...localAgentHost,
        // The recorded options are the oracle, so the child need not be
        // codex: it exits at once and the call fails after the start.
        spawnChild: (_argv, options = {}) => {
          spawns.push(options);
          return localAgentHost.spawnChild(["/bin/true"], options);
        },
      });
      const access = {
        cwd,
        env: { ...process.env, CODEX_HOME: userHome },
        modelFamily: "gpt-5",
        permissionMode: "default",
      };
      const run =
        call === "getSessionMessages"
          ? codexBackend.getSessionMessages(THREAD, cwd, access)
          : codexBackend.forkSessionBeforeMessage(THREAD, null, access);
      await run.catch(() => {});

      expect(spawns.map((s) => [s.cwd, s.env?.CODEX_HOME])).toEqual([
        [cwd, userHome],
      ]);
      // The safety preflight ran against the same CODEX_HOME.
      expect(existsSync(join(userHome, "hooks.json"))).toBe(true);
      expect(ISOMUX_CODEX_HOME).not.toBe(userHome);
    }, 30_000);
});

// Folder and web (task 25015e41): the app-server runs in the agent's folder,
// and its environment carries the confinement its safety hook reads. No
// other stop carries one.
describe("the Codex app-server at each stop", () => {
  useFakeCodexCatalog();
  // The model catalogs an argv names (task 3a33f602).
  const catalogsOf = (argv: string[]) =>
    argv
      .filter(
        (arg, i) => argv[i - 1] === "-c" && /^model_catalog_json=/.test(arg),
      )
      .map(
        (arg) =>
          (Bun.TOML.parse(arg) as { model_catalog_json: string })
            .model_catalog_json,
      );
  const cases = ["chat", "folder", "web", "office", "standard"] as const;
  for (const access of cases)
    it(`${access}: the app-server's folder and confinement`, async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "codex-stop-")));
      const cwd = join(root, "work");
      mkdirSync(cwd);
      rmSync(OFFICE_CATALOG_PATH, { force: true });
      const spawns: SpawnChildOptions[] = [];
      // Each spawn's catalogs, with the models the file holds at the spawn.
      const catalogs: { path: string; models: string[] }[][] = [];
      setOfficeAgentHost({
        ...localAgentHost,
        spawnChild: (argv, options = {}) => {
          spawns.push(options);
          catalogs.push(
            catalogsOf(argv).map((path) => ({
              path,
              models: (
                JSON.parse(readFileSync(path, "utf8")) as {
                  models: { slug: string }[];
                }
              ).models.map((m) => m.slug),
            })),
          );
          return localAgentHost.spawnChild(["/bin/true"], options);
        },
      });
      const officeTools = ["list_tasks"];
      const session = codexBackend.createSession({
        agentId: `codex-stop-${process.pid}-${access}`,
        cwd,
        systemPrompt: "",
        modelFamily: "gpt-5.5",
        effort: "",
        permissionMode: "default",
        env: { ...process.env, CODEX_HOME: join(root, "codex-home") },
        ...(access === "standard" ? {} : { access, officeTools }),
      });
      try {
        // The spawn comes before the first event; a refused session sends
        // its first event with no spawn.
        let ended = false;
        const events = session.stream()[Symbol.asyncIterator]();
        void events.next().finally(() => {
          ended = true;
        });
        const deadline = Date.now() + 20_000;
        while (spawns.length === 0 && !ended && Date.now() < deadline)
          await Bun.sleep(20);
      } finally {
        session.close();
        rmSync(root, { recursive: true, force: true });
      }
      expect(spawns.length).toBeGreaterThan(0);
      const env = spawns[0].env ?? {};
      if (access === "folder" || access === "web") {
        expect(spawns[0].cwd).toBe(cwd);
        expect(readCodexConfine(env)).toEqual({
          access,
          folder: cwd,
          tools: codexConfinedTools(officeTools),
        });
      } else {
        expect(env[CODEX_CONFINE_ENV]).toBeUndefined();
      }
      // Below Standard Codex's own model list never decides a model's tools;
      // at Standard it does.
      expect(catalogs[0]).toEqual(
        access === "standard"
          ? []
          : [
              {
                path: OFFICE_CATALOG_PATH,
                models: expect.arrayContaining(["gpt-5.5", "gpt-6-luna"]),
              },
            ],
      );
    }, 30_000);

  it("below Standard no app-server starts while the model catalog cannot be made", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "codex-stop-")));
    const cwd = join(root, "work");
    mkdirSync(cwd);
    let spawns = 0;
    setOfficeAgentHost({
      ...localAgentHost,
      spawnChild: (_argv, options = {}) => {
        spawns++;
        return localAgentHost.spawnChild(["/bin/true"], options);
      },
    });
    rmSync(OFFICE_CATALOG_PATH, { force: true });
    setCodexCatalogDeps({
      readBuiltIn: async () => {
        throw new Error("codex did not run");
      },
    });
    const session = codexBackend.createSession({
      agentId: `codex-stop-${process.pid}-no-catalog`,
      cwd,
      systemPrompt: "",
      modelFamily: "gpt-5.5",
      effort: "",
      permissionMode: "default",
      env: { ...process.env, CODEX_HOME: join(root, "codex-home") },
      access: "folder",
    });
    try {
      // The refusal reaches the member: the start ends with an error, and a
      // message is not taken.
      const failed = await session.send("hi").then(
        () => null,
        (e: unknown) => e,
      );
      expect(failed).toBeInstanceOf(Error);
      expect(spawns).toBe(0);
    } finally {
      session.close();
      setCodexCatalogDeps({ readBuiltIn: async () => builtInList() });
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
