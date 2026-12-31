// The backup's clean of OpenCode databases against the pinned OpenCode (task
// f0bebb2b): where a real server keeps the sign-ins, and that it runs on a
// cleaned database. Then a removed member's sign-out, which cleans the
// database in place. Runs with ISOMUX_TEST_OPENCODE=1.
import { afterEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { moveOpenCodeSession } from "../backends/opencode/session-transfer.ts";
import { OpenCodeSupervisor } from "../backends/opencode/supervisor.ts";
import {
  cleanOpenCodeDatabase,
  isOpenCodeDatabase,
  OPENCODE_SIGN_IN_TABLES,
} from "../opencode-backup-clean.ts";
import {
  openCodeLiveConfig,
  openCodeLiveLaunchEnv,
} from "./opencode-live-config.ts";
import { plantedFiles, plantedKey } from "./opencode-sign-ins-db.ts";

const LIVE = process.env.ISOMUX_TEST_OPENCODE === "1";

// Every other table of the pinned OpenCode, read for sign-ins on 2.6.6, with
// the ones that only a profile from OpenCode 1 has. A table that is in
// neither list fails the test below: read what OpenCode writes there, then
// add it here or to OPENCODE_SIGN_IN_TABLES.
const TABLES_WITHOUT_SIGN_INS = [
  "artifact",
  "automation",
  "blob",
  "blob_ref",
  "blob_ref_v2",
  "blob_v2",
  "codemode_repl_blob",
  "codemode_repl_blob_ref",
  "codemode_repl_session",
  "event",
  "event_sequence",
  "instruction_blob",
  "instruction_entry",
  "instruction_state",
  "job",
  "kv",
  "message",
  "migration",
  "part",
  "permission",
  "project",
  "project_directory",
  "session",
  "session_asset",
  "session_inbox",
  "session_message",
  "session_part",
  "session_v2",
  "space",
  "todo",
  "workspace",
  "worktree",
];

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

function profile() {
  const root = mkdtempSync(join(tmpdir(), "opencode-sign-ins-live-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  // One provider with a key sign-in, so nothing is fetched.
  const catalog = join(root, "catalog.json");
  writeFileSync(
    catalog,
    JSON.stringify({
      gate: {
        id: "gate",
        name: "Gate",
        env: ["GATE_API_KEY"],
        npm: "@ai-sdk/openai-compatible",
        api: "http://127.0.0.1:9/v1",
        models: {
          "gate-model": {
            id: "gate-model",
            name: "Gate model",
            attachment: false,
            reasoning: false,
            temperature: true,
            tool_call: true,
            release_date: "2026-01-01",
            limit: { context: 1000, output: 1000 },
            cost: { input: 0, output: 0 },
          },
        },
      },
    }),
  );
  const profileDir = join(root, "opencode", "profiles", "p1");
  const data = join(profileDir, "data", "opencode");
  mkdirSync(data, { recursive: true });
  const supervisor = new OpenCodeSupervisor({
    profileDir,
    serverCwd: root,
    idleShutdownMs: 100,
    launchEnv: openCodeLiveLaunchEnv(profileDir),
    modelsCatalog: catalog,
    config: openCodeLiveConfig("gate/gate-model", {}),
  });
  cleanup.push(() => supervisor.shutdown());
  return { profileDir, data, supervisor };
}

async function withServer<T>(
  supervisor: OpenCodeSupervisor,
  use: (
    call: (method: string, path: string, body?: unknown) => Promise<Response>,
  ) => Promise<T>,
): Promise<T> {
  const lease = await supervisor.acquire();
  try {
    return await use((method, path, body) =>
      fetch(`${lease.baseUrl}${path}`, {
        method,
        headers: {
          authorization: lease.authHeader,
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  } finally {
    lease.release();
  }
}
type Call = Parameters<Parameters<typeof withServer>[1]>[0];

const signIns = async (call: Call) =>
  ((await (await call("GET", "/api/credential")).json()) as { data: unknown[] })
    .data.length;
const sessions = async (call: Call) =>
  (
    (await (await call("GET", "/api/session")).json()) as {
      data: { id: string }[];
    }
  ).data.map((session) => session.id);

// A server with two sign-ins and one conversation, stopped. The two ways in:
// the import of an older profile's file, and a sign-in.
async function signInAndTalk(
  made: Pick<ReturnType<typeof profile>, "data" | "supervisor">,
): Promise<string> {
  writeFileSync(
    join(made.data, "auth.json"),
    JSON.stringify({ imported: { type: "api", key: plantedKey("import") } }),
  );
  const id = await withServer(made.supervisor, async (call) => {
    const deadline = Date.now() + 20_000;
    let status = 0;
    while (status !== 204 && Date.now() < deadline) {
      // 404 until the server has read the catalog.
      status = (
        await call("POST", "/api/integration/gate/connect/key", {
          key: plantedKey("connect"),
        })
      ).status;
      if (status !== 204) await Bun.sleep(100);
    }
    expect([status, await signIns(call)]).toEqual([204, 2]);
    const session = await call("POST", "/api/session", {});
    return ((await session.json()) as { data: { id: string } }).data.id;
  });
  await made.supervisor.shutdown();
  return id;
}

(LIVE ? describe : describe.skip)("the pinned OpenCode", () => {
  it("keeps its sign-ins only where the clean removes them, and runs on the cleaned database with its conversations", async () => {
    const first = profile();
    const id = await signInAndTalk(first);

    const databases = readdirSync(first.data).filter((name) =>
      isOpenCodeDatabase(`opencode/profiles/p1/data/opencode/${name}`),
    );
    expect(databases).toEqual(["opencode-v2.db"]);
    // No other file of the profile has one, so no other needs a clean.
    expect(
      plantedFiles(first.profileDir).filter(
        (rel) => !/^data\/opencode\/(?:auth\.json|opencode-v2\.db)/.test(rel),
      ),
    ).toEqual([]);

    const second = profile();
    await cleanOpenCodeDatabase(
      join(first.data, "opencode-v2.db"),
      join(second.data, "opencode-v2.db"),
    );
    for (const name of readdirSync(first.data))
      if (name.endsWith(".ready"))
        copyFileSync(join(first.data, name), join(second.data, name));
    expect(plantedFiles(second.profileDir)).toEqual([]);

    const db = new Database(join(second.data, "opencode-v2.db"), {
      readonly: true,
    });
    const tables = (
      db
        .query(
          "select name from sqlite_master where type = 'table' and name not like 'sqlite_%'",
        )
        .all() as { name: string }[]
    ).map((row) => row.name);
    db.close();
    expect(tables).toContain("credential");
    const known = [...OPENCODE_SIGN_IN_TABLES, ...TABLES_WITHOUT_SIGN_INS];
    expect(tables.filter((table) => !known.includes(table))).toEqual([]);

    expect(
      await withServer(second.supervisor, async (call) => [
        await sessions(call),
        await signIns(call),
      ]),
    ).toEqual([[id], 0]);
  }, 120_000);

  it("after a removed member's sign-out has no sign-in and still exports the conversation to the heir's profile", async () => {
    const removed = profile();
    const id = await signInAndTalk(removed);
    expect(plantedFiles(removed.profileDir).length).toBeGreaterThan(0);

    const child = Bun.spawn(
      [
        process.execPath,
        fileURLToPath(
          new URL("../opencode-sign-out-child.ts", import.meta.url),
        ),
        removed.profileDir,
      ],
      { stdin: "ignore", stdout: "ignore", stderr: "pipe" },
    );
    expect([
      await new Response(child.stderr).text(),
      await child.exited,
    ]).toEqual(["", 0]);
    expect(plantedFiles(removed.profileDir)).toEqual([]);

    const heir = profile();
    expect(
      await moveOpenCodeSession({
        sessionId: id,
        fromProfileDir: removed.profileDir,
        target: heir.supervisor,
        targetEnvironmentKey: "heir",
      }),
    ).toBe("moved");
    for (const supervisor of [heir.supervisor, removed.supervisor])
      expect(
        await withServer(supervisor, async (call) => [
          await sessions(call),
          await signIns(call),
        ]),
      ).toEqual([[id], 0]);
  }, 120_000);
});
