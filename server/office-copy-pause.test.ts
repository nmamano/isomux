// The pause of a copied office (task 63490736), on a scratch state root:
// everything that would start work by itself is off before any state module
// loads. The real stores read the result where they take a folder; the
// schedules, the agents and the queues load from the process's own state root,
// so their files are typed fixtures here, and access-ends.test.ts starts an
// office on paused ones.

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Cronjob, CronjobRun } from "../shared/types.ts";
import { createAppRegistry } from "./app-registry.ts";
import { OFFICE_DATABASE, openOfficeDatabase } from "./audit-store.ts";
import {
  LOCKDOWN_APPS_FILE,
  LOCKDOWN_DISABLED_APPS_FILE,
  LOCKDOWN_WAITING_APPS_FILE,
} from "./lockdown.ts";
import { memberOsUserStateAt } from "./member-os-users.ts";
import { createMessageLog, type MessageNote } from "./messaging/message-log.ts";
import {
  COPY_SETUP_FILE,
  pauseCopiedOffice,
  type CopySetupFile,
} from "./office-copy-pause.ts";
import type { CopySetup } from "./office-copy-setup.ts";
import type { Room } from "./persistence/agents.ts";
import { createSecretStore, type SecretShape } from "./secret-store.ts";
import { said } from "./test-support/message-log-fixture.ts";
import { createWebhookRegistry } from "./webhooks/registry.ts";

const NOW = new Date("2026-12-29T10:00:00Z");
let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "office-copy-pause-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (rel: string, value: unknown) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(
    join(root, rel),
    typeof value === "string" ? value : JSON.stringify(value),
  );
};
const read = (rel: string) =>
  JSON.parse(readFileSync(join(root, rel), "utf8")) as unknown;

const shape = (name: string): SecretShape => ({
  name,
  hosts: ["api.example.com"],
  form: { kind: "authorization" },
  createdAt: 1,
  updatedAt: 2,
});
const SETUP: CopySetup = {
  version: 1,
  madeBy: "u-old",
  secrets: [
    { owner: { kind: "office" }, shapes: [shape("OFFICE_TOKEN")] },
    { owner: { kind: "user", userId: "u-anna" }, shapes: [shape("TOKEN")] },
  ],
  variables: [],
  mcpServers: [],
  providers: [],
  bots: [],
  mail: true,
  companySignIn: true,
  pagerWebhooks: [],
  apiTokens: [],
  browsers: [],
  computers: [],
  cut: [],
};
const pause = (onStep?: (step: string) => void) =>
  pauseCopiedOffice({ stateRoot: root, setup: SETUP, now: NOW, onStep });

const job = (id: string, enabled: boolean): Cronjob =>
  ({
    id,
    name: `Job ${id}`,
    enabled,
    schedule: { type: "interval", minutes: 5 },
    prompt: "report",
    cwd: "/home/x",
    agentType: "claude",
    createdAt: 1,
    nextFireAt: 5,
  }) as unknown as Cronjob;

// An office with one of each thing on and one off. The app records are made
// by the real registry, and then marked as its boot steps would.
function office() {
  put("cronjobs/cronjobs.json", [job("on", true), job("off", false)]);
  const agent = (id: string, limitResumeAt?: number) => ({
    id,
    name: id,
    lastSessionId: "s1",
    ...(limitResumeAt ? { limitResumeAt } : {}),
  });
  put("agents.json", [
    {
      id: "room1",
      name: "Room 1",
      prompt: null,
      agents: [agent("limited", 99), agent("idle")],
    },
    { id: "room2", name: "Room 2", prompt: null, agents: [agent("too", 98)] },
  ] as unknown as Room[]);
  const hooks = createWebhookRegistry({ dir: join(root, "webhooks") });
  const hook = (name: string, enabled: boolean) =>
    hooks.create({
      fields: {
        name,
        scheme: "github-hmac-sha256",
        signatureHeader: null,
        eventHeader: null,
        deliveryHeader: null,
        rules: [{ event: "push", args: {} }],
        enabled,
        target: { kind: "agent", agentId: "limited" },
      },
      userId: "u-anna",
      username: "Anna",
      createdBy: "Anna",
    });
  hook("on-hook", true);
  hook("off-hook", false);
  put("message-queues.json", { limited: { queue: [], dedupe: {} } });
  put("scheduled-messages.json", []);
  put("turns-in-flight.json", { limited: { since: 1 } });
  for (const file of [
    LOCKDOWN_APPS_FILE,
    LOCKDOWN_WAITING_APPS_FILE,
    LOCKDOWN_DISABLED_APPS_FILE,
  ])
    put(file, ["hello"]);
  put("member-os-users.json", {
    "u-iso": { name: "isomux-iso", uid: 1501, adopted: true },
    "u-half": { name: "isomux-half", uid: 1502, moving: true },
  });
  put("company-sign-in/settings.json", {
    enabled: true,
    onlyCompany: true,
    live: { issuer: "https://id.example.com", clientId: "c" },
    groups: { g: { allowed: null, owners: null } },
    hasRecords: true,
  });
}

/** Five apps: on, on from before the mark, off, one that a member's move took
 *  down while it ran, and an archived one. All but "old" are public, in their
 *  sandbox. */
const PUBLIC = { public: true, isolated: true } as const;
function apps() {
  const dir = join(root, "apps");
  const file = join(dir, "apps.json");
  const registry = createAppRegistry({ dir, probePort: () => true });
  for (const name of ["on", "old", "off", "taken", "shelved"])
    registry.register({
      name,
      command: "bun run start",
      cwd: root,
      userId: "u-anna",
      username: "Anna",
      createdBy: "Anna",
    });
  const state = read("apps/apps.json") as { apps: Record<string, unknown>[] };
  for (const record of state.apps) {
    if (record.name === "old") delete record.shouldRun;
    if (record.name === "off") record.shouldRun = false;
    if (record.name === "taken") record.ranBeforeMove = true;
    if (record.name === "shelved") record.archived = true;
    if (record.name !== "old") Object.assign(record, PUBLIC);
  }
  writeFileSync(file, JSON.stringify(state));
  return () => createAppRegistry({ dir, probePort: () => true }).list();
}

it("turns every schedule, app, webhook and company sign-in off, and drops the work that waits", () => {
  office();
  const list = apps();
  // The condition: the store reads the marks that start an app at boot.
  expect(list().filter((a) => a.shouldRun || a.ranBeforeMove)).toHaveLength(3);

  const paused = pause();

  expect(
    (read("cronjobs/cronjobs.json") as Cronjob[]).map((j) => [j.id, j.enabled]),
  ).toEqual([
    ["on", false],
    ["off", false],
  ]);
  expect(
    list()
      .map((a) => [a.name, a.shouldRun, a.ranBeforeMove])
      .sort(),
  ).toEqual([
    ["off", false, undefined],
    ["old", false, undefined],
    ["on", false, undefined],
    ["shelved", false, undefined],
    ["taken", false, undefined],
  ]);
  const hooks = createWebhookRegistry({ dir: join(root, "webhooks") }).list();
  expect(hooks.map((h) => [h.name, h.enabled]).sort()).toEqual([
    ["off-hook", false],
    ["on-hook", false],
  ]);
  const rooms = read("agents.json") as Room[];
  expect(rooms.flatMap((r) => r.agents.map((a) => a.id))).toEqual([
    "limited",
    "idle",
    "too",
  ]);
  expect(readFileSync(join(root, "agents.json"), "utf8")).not.toContain(
    "limitResumeAt",
  );
  expect(
    [
      "message-queues.json",
      "scheduled-messages.json",
      "turns-in-flight.json",
      LOCKDOWN_APPS_FILE,
      LOCKDOWN_WAITING_APPS_FILE,
      LOCKDOWN_DISABLED_APPS_FILE,
    ].filter((f) => existsSync(join(root, f))),
  ).toEqual([]);
  // The provider and the groups stay for the owner who turns it on again.
  expect(read("company-sign-in/settings.json")).toEqual({
    enabled: false,
    onlyCompany: false,
    live: { issuer: "https://id.example.com", clientId: "c" },
    groups: { g: { allowed: null, owners: null } },
    hasRecords: true,
  });

  // What was on, and nothing that was off: the rows of the page.
  expect(paused.schedules).toEqual([{ id: "on", name: "Job on" }]);
  expect(paused.webhooks.map((h) => h.name)).toEqual(["on-hook"]);
  expect(paused.apps.map((a) => a.name)).toContain("on");
  expect(paused.apps.map((a) => a.name)).not.toContain("off");
  expect(paused.setAside).toEqual([]);
  expect(read(COPY_SETUP_FILE)).toEqual({
    version: 1,
    copiedAt: NOW.getTime(),
    setup: SETUP,
    paused,
    closed: [],
  } satisfies CopySetupFile);
  expect(statSync(join(root, COPY_SETUP_FILE)).mode & 0o777).toBe(0o600);
});

// Only an office owner makes an app public (apps.publish), but its own member
// starts it. The list names those that ran and were public, for that owner.
it("every app of the copy is private and still in its sandbox, and the list says which of those that ran were public", () => {
  const list = apps();
  const marks = () =>
    Object.fromEntries(
      list().map((a) => [
        a.name,
        [a.public === true ? "public" : "private", a.isolated === true],
      ]),
    );
  // The condition: the store reads the marks.
  expect(marks()).toEqual({
    on: ["public", true],
    old: ["private", false],
    off: ["public", true],
    taken: ["public", true],
    shelved: ["public", true],
  });
  const paused = pause();
  expect(marks()).toEqual({
    on: ["private", true],
    old: ["private", false],
    off: ["private", true],
    taken: ["private", true],
    shelved: ["private", true],
  });
  const wanted = [
    ["on", true],
    ["old", false],
    ["taken", true],
  ];
  const named = (apps: CopySetupFile["paused"]["apps"]) =>
    apps.map((a) => [a.name, a.public === true]);
  expect(named(paused.apps)).toEqual(wanted);
  // The page reads the file, also when nothing says public any more.
  expect(named((read(COPY_SETUP_FILE) as CopySetupFile).paused.apps)).toEqual(
    wanted,
  );
});

// The boot goes on with a run that a restart cut (cronjob-restart.ts), and
// the old office still does that work.
it("no schedule run that was at work goes on in the copy", () => {
  office();
  const row = (id: string, over: Partial<CronjobRun>) => ({
    id,
    cronjobId: "0a1b2c3d",
    status: "running",
    rootSessionId: `s-${id}`,
    turn: "first",
    ...over,
  });
  const rows = [
    row("done", { status: "completed" }),
    row("cut", { cutAt: 5 }),
    row("command", { commandSnapshot: "./check.sh" }),
    row("again", { turn: "continued" }),
  ];
  put("cronjobs/0a1b2c3d/runs.json", rows);
  // Another job's file that does not parse stays, and holds nothing back.
  put("cronjobs/0a1b2c3e/runs.json", "{broken");
  put("cronjobs/0a1b2c3f/runs.json", [row("other", {})]);

  const paused = pause();
  const runs = () => read("cronjobs/0a1b2c3d/runs.json") as CronjobRun[];
  // The boot goes on only with a row that says what its turn is.
  const after = runs();
  expect(after.map((r) => [r.id, r.status, r.turn])).toEqual([
    ["done", "completed", "first"],
    ["cut", "running", undefined],
    ["command", "running", undefined],
    ["again", "running", undefined],
  ]);
  const [other] = read("cronjobs/0a1b2c3f/runs.json") as CronjobRun[];
  expect([other.id, other.turn]).toEqual(["other", undefined]);
  expect(readFileSync(join(root, "cronjobs/0a1b2c3e/runs.json"), "utf8")).toBe(
    "{broken",
  );
  expect(paused.setAside).toEqual([]);

  pause();
  expect(runs()).toEqual(after);
});

it("a message that waited in the old office is refused in the message log of the copy, never delivered", () => {
  const logOf = (db: Database, run: string) =>
    createMessageLog({
      db: () => db,
      run,
      queueWait: () => ({ reason: "busy" }),
    });
  const chat = {
    userId: "u-anna",
    source: "whatsapp",
    routeId: "r1",
    chat: "Family",
    agentId: "limited",
    agentName: "limited",
  };
  const note = (id: string, over: Partial<MessageNote> = {}): MessageNote => ({
    place: "r1",
    key: id,
    messageId: id,
    at: Number(id),
    role: "message",
    ...over,
  });
  office();
  const db = openOfficeDatabase(join(root, OFFICE_DATABASE));
  const old = logOf(db, "old");
  old.settle([old.handOver(chat, [note("1")])], { to: "delivered" });
  old.refused(chat, [note("2")], "queue_full");
  // One delivery in the agent's queue, with a line that only goes along, and
  // one that Isomux still gathers.
  old.handOver(chat, [
    note("3", { role: "context", reason: "no_mention" }),
    note("4"),
  ]);
  old.waiting(chat, [note("5")]);
  db.close();

  pause();

  const copy = openOfficeDatabase(join(root, OFFICE_DATABASE));
  try {
    const log = logOf(copy, "new");
    // The first start: no queue, and no limit on the agent.
    log.settleAtBoot({ queued: new Set(), agent: () => "live" });
    expect(said(log, "u-anna")).toEqual([
      "1: delivered",
      "2: refused queue_full",
      "3: skipped no_mention",
      "4: refused restart",
      "5: refused restart",
    ]);
  } finally {
    copy.close();
  }
});

it("pauses an office whose database comes from before the message log, and keeps what is in it", () => {
  office();
  const db = new Database(join(root, OFFICE_DATABASE), { create: true });
  db.run("CREATE TABLE tasks (id TEXT PRIMARY KEY, record TEXT NOT NULL)");
  db.run("INSERT INTO tasks VALUES ('t1', '{}')");
  db.close();
  expect(pause().schedules).toHaveLength(1);
  const copy = openOfficeDatabase(join(root, OFFICE_DATABASE));
  try {
    expect(copy.query("SELECT id FROM tasks").all()).toEqual([{ id: "t1" }]);
  } finally {
    copy.close();
  }
});

it("keeps every member with their own OS user off the office user, with nothing left of the old box's user", () => {
  office();
  pause();
  const state = memberOsUserStateAt(root);
  for (const id of ["u-iso", "u-half"])
    expect([id, state(id)]).toEqual([
      id,
      expect.objectContaining({
        kind: "isolated",
        movedIn: { home: "", copied: true },
      }),
    ]);
  expect(state("u-anna")).toEqual({ kind: "none" });
});

it("writes each missing secret with no value, and a secret that the new office has stays as it is", () => {
  const store = createSecretStore(root);
  const anna = { kind: "user", userId: "u-anna" } as const;
  const typed = store.create(anna, {
    ...shape("TOKEN"),
    value: "typed-in-the-new-office",
  });
  expect(typed.ok).toBe(true);
  pause();
  expect(store.readSecretValues(anna, "TOKEN")?.value).toBe(
    "typed-in-the-new-office",
  );
  expect(store.list({ kind: "office" }).map((s) => s.name)).toEqual([
    "OFFICE_TOKEN",
  ]);
  expect(store.readSecretValues({ kind: "office" }, "OFFICE_TOKEN")).toBeNull();
});

// The condition of each row: the loader would read the file, or a boot step
// would act on it.
it.each([
  ["cronjobs/cronjobs.json"],
  ["apps/apps.json"],
  ["webhooks/webhooks.json"],
  ["agents.json"],
  ["company-sign-in/settings.json"],
])(
  "sets %s aside when it does not parse, names it, and pauses the rest",
  (file) => {
    office();
    apps();
    put(file, '[{"enabled": true');
    const paused = pause();
    expect(paused.setAside.map((s) => s.file)).toEqual([file]);
    const [{ aside }] = paused.setAside;
    expect(existsSync(join(root, file))).toBe(false);
    expect(readFileSync(join(root, aside), "utf8")).toBe('[{"enabled": true');
    expect(
      ["cronjobs/cronjobs.json", "apps/apps.json", "webhooks/webhooks.json"]
        .filter((f) => f !== file)
        .filter((f) =>
          /"(enabled|shouldRun)":\s*true/.test(
            readFileSync(join(root, f), "utf8"),
          ),
        ),
    ).toEqual([]);
  },
);

it("a member record that does not parse stays: nobody then runs as the office user", () => {
  office();
  put("member-os-users.json", "{broken");
  pause();
  expect(memberOsUserStateAt(root)("u-iso").kind).toBe("broken");
});

it("runs again after a crash at any step with the same result, and names what was on", () => {
  const whole = () => {
    const out: Record<string, string> = {};
    const walk = (at: string) => {
      for (const d of readdirSync(join(root, at), { withFileTypes: true })) {
        const rel = at ? `${at}/${d.name}` : d.name;
        if (d.isDirectory()) walk(rel);
        else out[rel] = readFileSync(join(root, rel), "utf8");
      }
    };
    walk("");
    return out;
  };
  office();
  apps();
  const before = whole();
  const again = () => {
    rmSync(root, { recursive: true, force: true });
    for (const [rel, text] of Object.entries(before)) put(rel, text);
  };
  const steps: string[] = [];
  const paused = pause((step) => steps.push(step));
  const want = whole();
  expect(steps.length).toBeGreaterThan(5);
  for (let k = 0; k < steps.length; k++) {
    again();
    let i = 0;
    expect(() =>
      pause(() => {
        if (i++ === k) throw new Error("crash");
      }),
    ).toThrow("crash");
    expect([steps[k], pause()]).toEqual([steps[k], paused]);
    expect([steps[k], whole()]).toEqual([steps[k], want]);
  }
  expect(pause()).toEqual(paused);
});

it("does nothing to an office that has none of these files, and still writes the names", () => {
  const paused = pause();
  expect(paused).toEqual({
    schedules: [],
    apps: [],
    webhooks: [],
    setAside: [],
  });
  expect((read(COPY_SETUP_FILE) as CopySetupFile).setup).toEqual(SETUP);
});
