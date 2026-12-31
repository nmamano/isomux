// A copy of an office, whole (task 63490736): a real office that runs with
// every kind of credential in it, a real backup of it, the new office's pull
// over its public routes, and the new office's swap boot. The new office is a
// scratch home with a state root of the same name.
//
// The properties:
// - nothing secret reaches the new office, and the names of it do;
// - the old office stays open: it is never locked and nothing in it changes;
// - what would run in both offices is off in the new one;
// - what a person had in the new office stays there;
// - one pairing serves one backup, over retries and a restart;
// - a crash at any step of the swap, then a resume, gives the same office.

import { afterEach, beforeEach, expect, it } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { appRegistry } from "../app-registry.ts";
import { OFFICE_DATABASE, openOfficeDatabase } from "../audit-store.ts";
import { STATE_ROOT } from "../config.ts";
import { createMcpServerSources } from "../mcp-servers.ts";
import { COPY_SETUP_FILE, type CopySetupFile } from "../office-copy-pause.ts";
import type { MessageLogQuery } from "../messaging/message-log.ts";
import * as managers from "../office-managers.ts";
import {
  MOVE_IN_DIR,
  MOVE_IN_STATE_FILE,
  parseMoveCode,
  pinnedCopySource,
  type MoveBoxInfo,
} from "../office-move.ts";
import { runMoveInSwapAtBoot } from "../office-move-swap.ts";
import { openCodeProfilePaths } from "../backends/opencode/profile-paths.ts";
import { profileKeyForOwner } from "../opencode-profile-keys.ts";
import {
  activatePersonalProvider,
  personalProviderHome,
} from "../provider-homes.ts";
import { createSecretStore } from "../secret-store.ts";
import { memberOsUserStateAt } from "../member-os-users.ts";
import { getUserByName } from "../users.ts";
import type { MoveInReport } from "../../shared/office-move.ts";
import {
  apiToken,
  schedule,
  stopTheApp,
  telegramGroup,
  theApp,
  webhook,
} from "./access-makers.ts";
import { grantMemberAppRoom } from "./app-host-test-kit.ts";
import {
  startTestServer,
  type SeededIdentity,
  type TestServer,
} from "./harness.ts";
import { later } from "./company-sign-in-fixture.ts";
import { resetEmailFixture } from "./email-sign-in-fixture.ts";
import { move } from "./office-move-calls.ts";
import {
  cleanupMoveInHarness,
  finishAs,
  moveInBed,
  newOffice,
  OWNER,
  waitPhase,
  writeUsers,
  type NewOffice,
} from "./office-move-in-harness.ts";
import {
  closedSignInsDb,
  contentOf,
  conversation,
  openSignInsDb,
  PLANTED,
  plantedFiles,
} from "./opencode-sign-ins-db.ts";

const OPENCODE_DB = "opencode/profiles/profile-1/data/opencode/opencode-v2.db";
const PROVIDER_STATE = "provider-account-state.json";
const SWAP_NOW = new Date("2026-12-29T10:00:00Z");

let savedDir: string | undefined;
const undo: (() => unknown)[] = [];
beforeEach(() => {
  moveInBed.dir = mkdtempSync(join(tmpdir(), "office-copy-"));
  savedDir = process.env.ISOMUX_BACKUP_DIR;
  process.env.ISOMUX_BACKUP_DIR = join(moveInBed.dir, "old-backups");
});
afterEach(async () => {
  for (const one of undo.splice(0).reverse()) await one();
  await stopTheApp();
  await cleanupMoveInHarness();
  if (savedDir === undefined) delete process.env.ISOMUX_BACKUP_DIR;
  else process.env.ISOMUX_BACKUP_DIR = savedDir;
  await resetEmailFixture();
});

const copies = () =>
  readdirSync(process.env.ISOMUX_BACKUP_DIR!).filter((n) =>
    n.startsWith("isomux-"),
  );

interface Person {
  rawSessionId: string;
  userId: string;
}
const person = (seeded: SeededIdentity): Person => ({
  rawSessionId: seeded.rawSessionId,
  userId: getUserByName(seeded.username)!.id,
});

interface Old {
  srv: TestServer;
  owner: Person;
  anna: Person;
  box: MoveBoxInfo;
  log: string[];
  /** Answers a request in place of the office, or null. */
  fault: ((path: string) => Response | null) | null;
  fetch(url: string, init: RequestInit): Promise<Response>;
  mint(body?: unknown): Promise<string>;
}

async function call(
  srv: TestServer,
  method: string,
  path: string,
  opts: { cookie?: string; bearer?: string; body?: unknown } = {},
) {
  const res = await srv.http(path, {
    method,
    ...(opts.cookie ? { rawSessionId: opts.cookie } : {}),
    headers: {
      ...(opts.bearer ? { Authorization: `Bearer ${opts.bearer}` } : {}),
      ...(opts.body !== undefined
        ? { "Content-Type": "application/json" }
        : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const body = (await res.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  return {
    status: res.status,
    body,
    code: (body?.error as { code?: string } | undefined)?.code ?? null,
  };
}

async function oldOffice(): Promise<Old> {
  const srv = await startTestServer({
    startServer: { rescue: { requestStop: () => {}, move: move() } },
  });
  const o: Old = {
    srv,
    owner: person(await srv.seedOwner("Morgan")),
    anna: person(await srv.seedMember("Anna")),
    // Known after the probe below.
    box: { release: null, commit: null, homePath: "", stateRoot: "" },
    log: [],
    fault: null,
    async mint(body = { copy: true }) {
      const r = await call(o.srv, "POST", "/api/office/move/code", {
        cookie: o.owner.rawSessionId,
        body,
      });
      expect(r.status).toBe(200);
      return String(r.body!.code);
    },
    async fetch(url, init) {
      const u = new URL(url);
      o.log.push(`${init.method ?? "GET"} ${u.pathname}`);
      const wrong = o.fault?.(u.pathname);
      if (wrong) return wrong;
      return fetch(`${o.srv.baseUrl}${u.pathname}${u.search}`, init);
    },
  };
  undo.push(() => o.srv.stop());
  // Only the holder of a good code hears of this box.
  const probe = await redeem(o, await o.mint(), {
    release: null,
    commit: null,
    homePath: "/nowhere",
  });
  o.box = probe.body!.ours as MoveBoxInfo;
  return o;
}

const redeem = (o: Old, code: string, newBox: unknown) =>
  call(o.srv, "POST", "/api/move/redeem", {
    body: { token: parseMoveCode(code)!.token, newBox },
  });

/** Every kind of thing that a copy leaves out or turns off, made as the
 *  office makes it, each with the planted marker in its value. */
async function fill(o: Old) {
  const as = { srv: o.srv, sessions: { Anna: o.anna.rawSessionId } };
  const ok = async (
    who: { rawSessionId: string },
    method: string,
    path: string,
    body: unknown,
  ) => {
    const r = await call(o.srv, method, path, {
      cookie: who.rawSessionId,
      body,
    });
    expect([path, r.status, r.code]).toEqual([path, r.status, null]);
    expect(r.status).toBeLessThan(300);
  };
  const secret = (name: string) => ({
    name,
    value: `${PLANTED}-${name}-1234`,
    hosts: ["mcp.example.com"],
    form: { kind: "authorization" },
  });
  await ok(o.anna, "POST", "/api/users/Anna/secrets", secret("ANNA_TOKEN"));
  await ok(o.owner, "POST", "/api/office/secrets", secret("OFFICE_TOKEN"));
  await ok(o.anna, "PUT", "/api/users/Anna/env/ANNA_VAR", {
    value: `${PLANTED}-var`,
  });
  await ok(o.owner, "PUT", "/api/office/env/OFFICE_VAR", {
    value: `${PLANTED}-var`,
  });
  const added = createMcpServerSources().servers.create(
    { kind: "user", userId: o.anna.userId },
    {
      name: "tracker",
      url: `https://mcp.example.com/${PLANTED}/sse?key=${PLANTED}`,
      secret: "ANNA_TOKEN",
      note: "the issues",
    },
  );
  expect(added).toMatchObject({ ok: true });
  closedSignInsDb(join(STATE_ROOT, OPENCODE_DB));
  // The same in the profile that Anna's agents use.
  closedSignInsDb(
    join(
      openCodeProfilePaths(profileKeyForOwner(o.anna.userId)).dataHome,
      "opencode/opencode-v2.db",
    ),
  );
  managers.pagerSettings.update(o.anna.userId, {
    webhookUrl: `https://discord.com/api/webhooks/${"1".repeat(18)}/${PLANTED}`,
    repeatMinutes: null,
  });
  await apiToken(as);
  grantMemberAppRoom(o.srv, "Anna");
  const agent = await o.srv.agentManager.spawn(
    "Helper",
    o.srv.workDir,
    "default",
    undefined,
    undefined,
    o.srv.agentManager.getRooms()[0].id,
    undefined,
    undefined,
    undefined,
    undefined,
    "claude",
    undefined,
    o.anna.userId,
  );
  if (!agent) throw new Error("no agent");
  const job = schedule(as, o.anna.userId);
  await webhook(as, agent.id);
  const group = telegramGroup(as, o.anna.userId, agent.id);
  undo.push(group.restore);
  const bot = join(STATE_ROOT, "telegram", o.anna.userId, "bot.json");
  writeFileSync(
    bot,
    readFileSync(bot, "utf8").replace(/AAH[\w-]+/, `AAH${PLANTED}`),
  );
  await theApp(as);
  expect(
    managers.scheduledMessageManager.schedule({
      senderAgentId: agent.id,
      receiverAgentId: agent.id,
      text: "later",
      deliverAt: Date.now() + 60 * 60_000,
    }).ok,
  ).toBe(true);
  // Claude's own program writes these at a sign-in. The office's is outside
  // the state root (~/.claude by default), so no backup ever had it.
  const officeClaude = process.env.CLAUDE_CONFIG_DIR!;
  for (const dir of [
    officeClaude,
    personalProviderHome(o.anna.userId, "claude"),
  ]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, ".credentials.json"),
      JSON.stringify({
        claudeAiOauth: {
          accessToken: `${PLANTED}-access`,
          refreshToken: `${PLANTED}-refresh`,
          expiresAt: Date.now() + 60 * 60_000,
          scopes: ["user:inference"],
          subscriptionType: "max",
        },
      }),
    );
  }
  undo.push(() =>
    rmSync(join(officeClaude, ".credentials.json"), { force: true }),
  );
  activatePersonalProvider(o.anna.userId, "claude");
  // Members with their own OS user: Root makes the user, so the record is
  // written here, as the enable writes it.
  writeFileSync(
    join(STATE_ROOT, "member-os-users.json"),
    JSON.stringify({ "u-iso": { name: "isomux-iso", uid: 65_123 } }),
  );
  // The condition of "nothing secret arrives": each store holds the marker.
  const tops = new Set(plantedFiles(STATE_ROOT).map((p) => p.split("/")[0]));
  expect(
    [
      "secrets",
      "user-env",
      "office-env",
      "mcp-servers",
      "opencode",
      "telegram",
      "pager-settings.json",
      "provider-homes",
    ].filter((top) => !tops.has(top)),
  ).toEqual([]);
  return { agent, job };
}

/** The new office: what a person made in it before the copy. */
function freshOffice(o: Old, over: Parameters<typeof newOffice>[1] = {}) {
  const n = newOffice(o, {
    rootName: basename(STATE_ROOT),
    limits: { batchBytes: 1024 * 1024 },
    timing: { requestMs: 10_000, idleMs: 5_000, manifestWaitMs: 20_000 },
    ...over,
  });
  const put = (rel: string, text: string) => {
    mkdirSync(dirname(join(n.home, rel)), { recursive: true });
    writeFileSync(join(n.home, rel), text);
  };
  const root = basename(n.root);
  writeUsers(n.root, [{ id: OWNER.id, name: "Morgan", role: "owner" }]);
  put(`${root}/office-id`, "aaaaaaaaaaaa");
  put(`${root}/sessions.json`, '{"fresh":"sessions"}');
  put(`${root}/codex-home/auth.json`, "fresh codex sign-in");
  put(".claude/.credentials.json", "fresh claude sign-in");
  // The owner's own sign-in, and the mark that puts it in use.
  put(
    `${root}/provider-homes/${OWNER.id}/codex/auth.json`,
    "fresh personal sign-in",
  );
  put(
    `${root}/${PROVIDER_STATE}`,
    JSON.stringify({ [OWNER.id]: { codex: true } }),
  );
  put("notes/a.txt", "fresh notes");
  expect(
    createSecretStore(n.root).create(
      { kind: "user", userId: OWNER.id },
      {
        name: "FRESH_TOKEN",
        value: "typed-in-the-new-office",
        hosts: ["api.example.com"],
        form: { kind: "authorization" },
      },
    ).ok,
  ).toBe(true);
  // A database of the same profile that a server has open: a -wal beside it.
  const db = openSignInsDb(join(n.root, OPENCODE_DB));
  undo.push(() => db.close());
  return n;
}

async function staged(o: Old, n: NewOffice): Promise<void> {
  const a = await n.moveIn.start({ code: await o.mint(), by: OWNER });
  expect(a).toMatchObject({ ok: true, status: 202 });
  const s = await waitPhase(
    n.moveIn,
    // "confirm" is a move's: a copy that stops there fails at once.
    ["staged", "incomplete", "failed", "confirm"],
    25_000,
  );
  expect({
    phase: s.phase,
    error: (s as { error?: unknown }).error,
  }).toEqual({ phase: "staged", error: undefined });
}

const swap = (n: NewOffice, onStep?: (step: string) => void) =>
  runMoveInSwapAtBoot({
    home: n.home,
    stateRoot: n.root,
    now: () => SWAP_NOW,
    onStep,
  });
const jsonOf = (n: NewOffice, rel: string) =>
  JSON.parse(readFileSync(join(n.root, rel), "utf8")) as unknown;

/** Path -> content of a tree (a folder: null). */
function snap(root: string, at = ""): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const d of readdirSync(join(root, at), { withFileTypes: true })) {
    const rel = at ? `${at}/${d.name}` : d.name;
    if (d.isDirectory()) {
      out.set(rel, null);
      for (const [k, v] of snap(root, rel)) out.set(k, v);
    } else
      out.set(
        rel,
        d.isFile() ? readFileSync(join(root, rel)).toString("base64") : "x",
      );
  }
  return out;
}

it("copies a full office while it stays open: its work comes, its secrets do not, and what would run twice is off", async () => {
  const o = await oldOffice();
  const { agent, job } = await fill(o);
  // A message that waits for the agent here.
  managers.messageLog.handOver(
    {
      userId: o.anna.userId,
      source: "whatsapp",
      routeId: "r1",
      chat: "Family",
      agentId: agent.id,
      agentName: agent.name,
    },
    [{ place: "r1", key: "m1", messageId: "m1", at: 1, role: "message" }],
  );
  // One backup folder for both, as on a network disk.
  const n = freshOffice(o, {
    box: { backupDir: process.env.ISOMUX_BACKUP_DIR! },
  });

  // Every phase the owner sees: a copy, and never a locked old office.
  const seen = new Set<string>();
  const look = () => {
    const s = n.moveIn.status();
    if ("oldOfficeLocked" in s)
      seen.add(`${s.phase} ${String(s.kind)} ${s.oldOfficeLocked}`);
  };
  const watch = setInterval(look, 1);
  undo.push(() => clearInterval(watch));
  await staged(o, n);
  look();
  expect(plantedFiles(join(n.home, MOVE_IN_DIR))).toEqual([]);
  expect((await finishAs(n)).ok).toBe(true);
  clearInterval(watch);
  expect([...seen].filter((s) => !s.endsWith(" copy false"))).toEqual([]);
  expect([...seen].some((s) => s.startsWith("staged "))).toBe(true);
  expect(o.log.filter((l) => /lock|preflight/.test(l))).toEqual([]);
  expect(o.log.filter((l) => l.endsWith("/api/move/done"))).toHaveLength(1);

  // The old office: the pairing is over, and it goes on as before.
  const mine = await call(o.srv, "GET", "/api/office/move", {
    cookie: o.owner.rawSessionId,
  });
  expect([mine.status, mine.body?.state]).toEqual([200, "none"]);
  expect(
    (await call(o.srv, "GET", "/api/tasks", { cookie: o.anna.rawSessionId }))
      .status,
  ).toBe(200);
  expect(
    managers.cronjobManager.listCronjobs().find((j) => j.id === job.id)
      ?.enabled,
  ).toBe(true);
  expect(appRegistry.get("hello")?.shouldRun).not.toBe(false);

  expect(copies()).toHaveLength(1);
  expect(swap(n).kind).toBe("swapped");
  expect(copies()).toHaveLength(1);

  // No secret, in any file of the new state root.
  expect(plantedFiles(n.root)).toEqual([]);
  // The work came: the agents, and the OpenCode conversation in its
  // database, with no side file of the fresh one beside it.
  expect(readFileSync(join(n.root, "agents.json"), "utf8")).toContain(agent.id);
  expect(
    readdirSync(dirname(join(n.root, OPENCODE_DB))).filter((f) =>
      /-(?:wal|shm|journal)$/.test(f),
    ),
  ).toEqual([]);
  expect(contentOf(join(n.root, OPENCODE_DB))).toEqual(conversation("hello"));

  // Off.
  expect(
    (jsonOf(n, "cronjobs/cronjobs.json") as { id: string; enabled: boolean }[])
      .filter((j) => j.id === job.id)
      .map((j) => j.enabled),
  ).toEqual([false]);
  expect(
    (
      jsonOf(n, "webhooks/webhooks.json") as {
        webhooks: { enabled: boolean }[];
      }
    ).webhooks.map((h) => h.enabled),
  ).toEqual([false]);
  expect(
    (
      jsonOf(n, "apps/apps.json") as { apps: { shouldRun?: boolean }[] }
    ).apps.map((a) => a.shouldRun),
  ).toEqual([false]);
  expect(existsSync(join(n.root, "scheduled-messages.json"))).toBe(false);
  // The message goes to the agent in the old office only.
  const query = {
    scopes: [{ kind: "member", userId: o.anna.userId }],
    limit: 10,
  } satisfies MessageLogQuery;
  expect(managers.messageLog.list(query).items.map((r) => r.result)).toEqual([
    "waiting",
  ]);
  const database = openOfficeDatabase(join(n.root, OFFICE_DATABASE));
  undo.push(() => database.close());
  expect(
    database.query("SELECT message_id, result, reason FROM message_log").all(),
  ).toEqual([{ message_id: "m1", result: "refused", reason: "restart" }]);
  // Their agents wait: never the office user, and no uid of the old box.
  expect(memberOsUserStateAt(n.root)("u-iso")).toMatchObject({
    kind: "isolated",
    movedIn: { home: "", copied: true },
  });

  // What was typed in the new office stays, in and beside the state root.
  const secrets = createSecretStore(n.root);
  const of = (userId: string) => ({ kind: "user", userId }) as const;
  expect(secrets.readSecretValues(of(OWNER.id), "FRESH_TOKEN")?.value).toBe(
    "typed-in-the-new-office",
  );
  const text = (p: string) => readFileSync(join(n.home, p), "utf8");
  const root = basename(n.root);
  expect([
    text(`${root}/office-id`).trim(),
    text(`${root}/sessions.json`),
    text(`${root}/codex-home/auth.json`),
    text(".claude/.credentials.json"),
    text(`${root}/provider-homes/${OWNER.id}/codex/auth.json`),
    text("notes/a.txt"),
  ]).toEqual([
    "aaaaaaaaaaaa",
    '{"fresh":"sessions"}',
    "fresh codex sign-in",
    "fresh claude sign-in",
    "fresh personal sign-in",
    "fresh notes",
  ]);
  // Each member's sign-ins stay in use: the new office's and the old one's.
  expect(jsonOf(n, PROVIDER_STATE)).toEqual({
    [OWNER.id]: { codex: true },
    [o.anna.userId]: { claude: true },
  });
  for (const gone of ["api-tokens.json", "RESTORED-FROM-BACKUP"])
    expect([gone, existsSync(join(n.root, gone))]).toEqual([gone, false]);

  // The owner who finished has an account beside the old office's Morgan.
  const users = jsonOf(n, "users.json") as Record<string, { name: string }>;
  expect(users[o.owner.userId].name).toBe("Morgan");
  expect(users[OWNER.id].name).not.toBe("Morgan");

  // The names of what is missing, by the store that takes each one back.
  const shapes = (scope: Parameters<typeof secrets.list>[0]) =>
    secrets.list(scope).map((s) => [s.name, s.hosts]);
  expect(shapes(of(o.anna.userId))).toEqual([
    ["ANNA_TOKEN", ["mcp.example.com"]],
  ]);
  expect(shapes({ kind: "office" })).toEqual([
    ["OFFICE_TOKEN", ["mcp.example.com"]],
  ]);
  expect(secrets.readSecretValues(of(o.anna.userId), "ANNA_TOKEN")).toBeNull();
  const { setup, paused, closed } = jsonOf(n, COPY_SETUP_FILE) as CopySetupFile;
  const annas = { kind: "user", userId: o.anna.userId } as const;
  expect(setup.madeBy).toBe(o.owner.userId);
  expect(setup.variables).toContainEqual({ owner: annas, names: ["ANNA_VAR"] });
  expect(setup.variables).toContainEqual({
    owner: { kind: "office" },
    names: ["OFFICE_VAR"],
  });
  expect(setup.mcpServers).toEqual([
    {
      owner: annas,
      servers: [
        {
          name: "tracker",
          origin: "https://mcp.example.com",
          secret: "ANNA_TOKEN",
          note: "the issues",
        },
      ],
    },
  ]);
  expect(setup.bots).toEqual([
    {
      userId: o.anna.userId,
      app: "telegram",
      name: expect.stringContaining("office_bot") as string,
      routes: [{ place: "Family", agentId: agent.id }],
    },
  ]);
  for (const owner of [{ kind: "office" } as const, annas])
    expect([
      owner,
      setup.providers.find((p) => Bun.deepEquals(p.owner, owner))?.ids,
    ]).toEqual([
      owner,
      owner === annas
        ? ["claude", "opencode"]
        : expect.arrayContaining(["claude"]),
    ]);
  expect(setup.pagerWebhooks).toEqual([o.anna.userId]);
  expect(setup.apiTokens).toEqual([{ userId: o.anna.userId, names: ["CI"] }]);
  expect(paused.schedules).toEqual([{ id: job.id, name: "Report" }]);
  expect(paused.apps.map((a) => a.name)).toEqual(["hello"]);
  expect(paused.webhooks).toHaveLength(1);
  expect([paused.setAside, closed]).toEqual([[], []]);
  const moved = jsonOf(n, MOVE_IN_STATE_FILE) as {
    phase: string;
    report: MoveInReport;
  };
  expect(moved.phase).toBe("moved");
  expect(moved.report.copy?.paused).toEqual(paused);
}, 60_000);

it("a copy pairing never locks or checks the old office, and its done ends the pairing only", async () => {
  const o = await oldOffice();
  const paired = await redeem(o, await o.mint(), o.box);
  expect([paired.status, paired.body?.kind]).toEqual([200, "copy"]);
  const bearer = String(paired.body!.session);
  const state = async () =>
    (
      await call(o.srv, "GET", "/api/office/move", {
        cookie: o.owner.rawSessionId,
      })
    ).body;
  expect(await state()).toMatchObject({ state: "paired", kind: "copy" });
  for (const path of ["/api/move/preflight", "/api/move/lock"]) {
    const r = await call(o.srv, "POST", path, {
      bearer,
      body: { preflightId: "any" },
    });
    expect([path, r.status, r.code]).toEqual([path, 409, "copy_only"]);
  }
  expect(await state()).toMatchObject({ state: "paired", kind: "copy" });

  const started = await call(o.srv, "POST", "/api/move/manifest", { bearer });
  expect(started.status).toBe(202);
  const id = String(started.body!.id);
  let job = started;
  for (let i = 0; i < 2_000 && job.body?.state !== "ready"; i++) {
    await Bun.sleep(10);
    job = await call(o.srv, "GET", `/api/move/manifest/${id}`, { bearer });
    expect(job.body?.state).not.toBe("failed");
  }
  expect(job.body?.state).toBe("ready");
  // The new office reads the whole copy before it says done.
  const data = await o.srv.http(`/api/move/manifest/${id}/data`, {
    headers: { Authorization: `Bearer ${bearer}` },
  });
  expect(data.status).toBe(200);
  await data.arrayBuffer();
  const done = await call(o.srv, "POST", "/api/move/done", {
    bearer,
    body: { manifestId: id, newOrigin: "https://new.example.com" },
  });
  expect(done.status).toBe(200);
  expect((await state())?.state).toBe("none");
  expect(
    (await call(o.srv, "GET", "/api/move/status", { bearer })).status,
  ).toBe(401);
  // A code with no `copy` still gives a move.
  const plain = await redeem(o, await o.mint({}), o.box);
  expect(plain.body?.kind ?? "move").toBe("move");
  expect(await state()).toMatchObject({ state: "paired", kind: "move" });
}, 30_000);

it("one pairing serves one backup: a retry after a restart and more than 10 minutes takes the same copy, and the end of the pairing lets it go", async () => {
  const o = await oldOffice();
  const n = freshOffice(o);
  o.fault = (path) =>
    path === "/api/move/batch" ? new Response("broken", { status: 500 }) : null;
  const a = await n.moveIn.start({ code: await o.mint(), by: OWNER });
  expect(a.ok).toBe(true);
  const failed = await waitPhase(
    n.moveIn,
    ["staged", "failed", "confirm"],
    25_000,
  );
  expect(failed).toMatchObject({
    phase: "failed",
    retryable: true,
    oldOfficeLocked: false,
  });
  const [only, ...more] = copies();
  expect(more).toEqual([]);
  expect(pinnedCopySource(STATE_ROOT, new Date())?.name).toBe(only);

  o.srv = await o.srv.restart();
  later(30);
  o.fault = null;
  expect((await n.moveIn.retryPull({ by: OWNER })).ok).toBe(true);
  const s = await waitPhase(n.moveIn, ["staged", "failed"], 25_000);
  expect(s.phase).toBe("staged");
  expect(copies()).toEqual([only]);
  expect((await finishAs(n)).ok).toBe(true);
  expect(pinnedCopySource(STATE_ROOT, new Date())).toBeNull();
}, 60_000);

it("a pairing whose backup is gone stops the pull, and the next try makes a new backup", async () => {
  const o = await oldOffice();
  const n = freshOffice(o);
  // A copy's name is its day, so the id tells two of them apart.
  let gone = "";
  o.fault = (path) => {
    if (path === "/api/move/batch" && !gone) {
      const { name, id } = pinnedCopySource(STATE_ROOT, new Date())!;
      gone = id;
      rmSync(join(process.env.ISOMUX_BACKUP_DIR!, name), { recursive: true });
    }
    return null;
  };
  const a = await n.moveIn.start({ code: await o.mint(), by: OWNER });
  expect(a.ok).toBe(true);
  const ends = ["staged", "incomplete", "failed", "confirm"] as const;
  const failed = await waitPhase(n.moveIn, [...ends], 25_000);
  expect(failed).toMatchObject({
    phase: "failed",
    error: { code: "copy_gone" },
    retryable: true,
  });
  expect(copies()).toEqual([]);

  expect((await n.moveIn.retryPull({ by: OWNER })).ok).toBe(true);
  expect((await waitPhase(n.moveIn, [...ends], 25_000)).phase).toBe("staged");
  const [made, ...more] = copies();
  expect(more).toEqual([]);
  const now = pinnedCopySource(STATE_ROOT, new Date());
  expect(now?.name).toBe(made);
  expect(gone).not.toBe("");
  expect(now?.id).not.toBe(gone);
}, 60_000);

it.each([
  ["the old office's", "old"],
  ["the new office's", "fresh"],
])(
  "%s damaged list of members' provider sign-ins counts as empty",
  async (_name, side) => {
    const o = await oldOffice();
    activatePersonalProvider(o.anna.userId, "claude");
    if (side === "old") writeFileSync(join(STATE_ROOT, PROVIDER_STATE), "{bro");
    const n = freshOffice(o);
    if (side === "fresh") writeFileSync(join(n.root, PROVIDER_STATE), "{bro");
    await staged(o, n);
    expect((await finishAs(n)).ok).toBe(true);
    expect(swap(n).kind).toBe("swapped");
    expect(jsonOf(n, PROVIDER_STATE)).toEqual(
      side === "old"
        ? { [OWNER.id]: { codex: true } }
        : { [o.anna.userId]: { claude: true } },
    );
  },
  60_000,
);

it("a crash before any step of the swap, then a resume, gives the office of a swap with no crash", async () => {
  const o = await oldOffice();
  await fill(o);
  const n = freshOffice(o);
  await staged(o, n);
  expect((await finishAs(n)).ok).toBe(true);
  const saved = join(moveInBed.dir, "saved");
  cpSync(n.home, saved, { recursive: true, verbatimSymlinks: true });
  const again = () => {
    rmSync(n.home, { recursive: true, force: true });
    cpSync(saved, n.home, { recursive: true, verbatimSymlinks: true });
  };
  const steps: string[] = [];
  expect(swap(n, (step) => steps.push(step)).kind).toBe("swapped");
  const want = snap(n.root);
  const setAt = steps.findLastIndex((s) => s.startsWith("in "));
  expect(setAt).toBeGreaterThan(0);
  const wrong: string[] = [];
  for (let k = 0; k < steps.length; k++) {
    again();
    let i = 0;
    expect(() =>
      swap(n, () => {
        if (i++ === k) throw new Error("crash");
      }),
    ).toThrow("crash");
    const kind = swap(n).kind;
    const got = snap(n.root);
    const differs = [...new Set([...want.keys(), ...got.keys()])].filter(
      (p) => want.get(p) !== got.get(p),
    );
    if (kind !== "swapped" || differs.length > 0)
      wrong.push(`${k} ${steps[k]}: ${kind} ${differs.join(", ")}`);
  }
  expect(wrong).toEqual([]);
}, 60_000);
