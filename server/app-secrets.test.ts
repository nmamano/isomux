// App secrets (task c7007f8b): which vault values an app gets, the file its
// unit reads them from, and the sync that keeps the files on the store. The
// store is real, in a temp root; the supervisor is the fake. The file format
// is checked against the container supervisor's parser here and against real
// systemd in app-supervisor.live.test.ts.
//
// Every live app's file also holds its proxy secret (task 4b3adf60), from the
// proxySecret dep; here a fake that names the registration.

import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  appSecretsDir,
  appSecretsPath,
  createAppSecrets,
  renderSecretsEnv,
  type AppSecretsDeps,
} from "./app-secrets.ts";
import {
  createSecretStore,
  type AppGrant,
  type SecretScope,
} from "./secret-store.ts";
import { createFakeAppSupervisor } from "./test-support/fake-app-supervisor.ts";
import {
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
} from "./policy/cedar.ts";
import { takePolicyEvents } from "./policy/policy-events.ts";
import type { AppRecord } from "../shared/types.ts";

const PARSER = fileURLToPath(
  new URL("../deploy/container/supervisor.py", import.meta.url),
);
// Every character that systemd's EnvironmentFile or a shell would treat
// specially, and that checkSecretValue allows.
const HOSTILE = `a b"c'd\\e$f#g\`h\${HOME}%i\\\\j\\"k ;l=m\\n`;
const OFFICE: SecretScope = { kind: "office" };
const ALICE_ID = "u-alice";
const ALICE: SecretScope = { kind: "user", userId: ALICE_ID };
const BOB: SecretScope = { kind: "user", userId: "u-bob" };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), "isomux-app-secrets-"));
  roots.push(root);
  return root;
}

// The container supervisor's reading of a file.
function parse(text: string): Record<string, string> {
  const path = join(tempRoot(), "app.env");
  writeFileSync(path, text);
  const result = spawnSync("python3", [PARSER, "parse-secrets-env", path], {
    encoding: "utf8",
  });
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout) as Record<string, string>;
}

function app(
  name: string,
  createdAt: number,
  userId: string | null = ALICE_ID,
): AppRecord {
  return {
    name,
    hostLabel: name,
    hostGen: 1,
    port: 40000 + createdAt,
    command: "true",
    cwd: "/",
    dataDir: "/",
    userId,
    username: null,
    createdBy: "test",
    createdAt,
  };
}
// The fake proxy secret of a registration, and what its file holds besides
// the vault values.
const proxyOf = (a: AppRecord) => `fake-proxy-${a.name}-${a.createdAt}`;
const fileOf = (a: AppRecord, vault: Record<string, string> = {}) =>
  renderSecretsEnv({ ...vault, ISOMUX_APP_PROXY_SECRET: proxyOf(a) });

const grantOf = (a: AppRecord): AppGrant => ({
  name: a.name,
  createdAt: a.createdAt,
});

function add(
  store: ReturnType<typeof createSecretStore>,
  scope: SecretScope,
  name: string,
  value: string,
  apps: AppRecord[],
  hosts: string[] = [],
) {
  const change = store.create(scope, {
    name,
    value,
    hosts,
    form: { kind: "authorization" },
    apps: apps.map(grantOf),
  });
  if (!change.ok) throw new Error(`create ${name}: ${JSON.stringify(change)}`);
}

// No boot here, so no frozen app-host domain: the apps have no URL.
function fakeSupervisor() {
  const fake = createFakeAppSupervisor();
  fake.appHostDomain = () => null;
  return fake;
}

function setup(over: Partial<AppSecretsDeps> = {}) {
  const root = tempRoot();
  const store = createSecretStore(root);
  const supervisor = fakeSupervisor();
  const apps: AppRecord[] = [];
  const logs: string[] = [];
  const dir = appSecretsDir(root);
  const appSecrets = createAppSecrets({
    store,
    apps: () => apps,
    supervisor,
    dir,
    proxySecret: proxyOf,
    log: (line) => logs.push(line),
    ...over,
  });
  const install = (a: AppRecord) => {
    apps.push(a);
    supervisor.install(a);
    return a;
  };
  const file = (name: string) => {
    const path = appSecretsPath(dir, name);
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  };
  const restarts = () =>
    supervisor.calls.filter((c) => c.startsWith("restart:")).sort();
  return {
    root,
    store,
    supervisor,
    apps,
    logs,
    dir,
    appSecrets,
    install,
    file,
    restarts,
  };
}

describe("the secrets file", () => {
  it("reads back byte for byte through the container supervisor's parser", () => {
    const env = {
      HOSTILE,
      PLAIN: "fake-plain-value-0001",
      QUOTES: `'"'"'`,
      EDGE: `\\`,
    };
    expect(parse(renderSecretsEnv(env))).toEqual(env);
  });

  it("is the same bytes for the same values in any order", () => {
    expect(
      renderSecretsEnv({ B_KEY: "fake-b-0001", A_KEY: "fake-a-0001" }),
    ).toBe(renderSecretsEnv({ A_KEY: "fake-a-0001", B_KEY: "fake-b-0001" }));
  });
});

// After test 1, a file is compared with renderSecretsEnv of what it should
// hold: the renderer is deterministic, and each parse spawns python3.
describe("what an app's file holds", () => {
  it("gives an app the office secrets and its owner's secrets granted to this registration, and nothing else", async () => {
    const t = setup({
      oauthOwned: (scope) => (scope.kind === "office" ? ["OAUTH_OWNED"] : []),
    });
    const bot = t.install(app("bot", 1));
    const ownerless = t.install(app("ownerless", 3, null));
    const old = app("bot", 0);
    const other = app("web", 2);
    add(t.store, OFFICE, "OFFICE_KEY", "fake-office-0001", [bot, ownerless]);
    add(t.store, OFFICE, "OAUTH_OWNED", "fake-oauth-0001", [bot]);
    add(t.store, ALICE, "ALICE_KEY", HOSTILE, [bot]);
    add(t.store, ALICE, "OLD_GRANT", "fake-old-0001", [old]);
    add(t.store, ALICE, "WEB_KEY", "fake-web-0001", [other]);
    add(t.store, ALICE, "HOST_ONLY", "fake-host-0001", [], ["api.example.com"]);
    // Bob's secret granted to Alice's app, as a hand edit would do.
    add(t.store, BOB, "BOB_KEY", "fake-bob-0001", [bot, ownerless]);
    add(t.store, ALICE, "ALICE_TO_OWNERLESS", "fake-alice-0002", [ownerless]);
    await t.appSecrets.sync();
    expect(t.file("bot")).toBe(
      fileOf(bot, { ALICE_KEY: HOSTILE, OFFICE_KEY: "fake-office-0001" }),
    );
    // An app with no owner: office secrets only.
    expect(t.file("ownerless")).toBe(
      fileOf(ownerless, { OFFICE_KEY: "fake-office-0001" }),
    );
  });

  // Slice 13 of task 00d83732: Cedar decides each value (secret.appRead),
  // and a failure of the policy core leaves the value out; the file is
  // still written. MUTANT: envFor that keeps a value unless the answer is
  // false (dies on the file).
  it("leaves out every value when the policy core fails, and still writes the file", async () => {
    const t = setup();
    const bot = t.install(app("bot", 1));
    add(t.store, OFFICE, "OFFICE_KEY", "fake-office-0001", [bot]);
    add(t.store, ALICE, "ALICE_KEY", "fake-alice-0001", [bot]);
    // Enabling condition: with the shipped rules both values reach the app.
    await t.appSecrets.sync();
    expect(t.file("bot")).toBe(
      fileOf(bot, {
        ALICE_KEY: "fake-alice-0001",
        OFFICE_KEY: "fake-office-0001",
      }),
    );
    const text = shippedPolicyText();
    const at = text.indexOf('@id("secret-facts-invalid")');
    const unless = text.indexOf("unless {", at);
    expect([at > 0, unless > at]).toEqual([true, true]);
    setCedarPoliciesForTest(
      `${text.slice(0, unless)}unless { false &&${text.slice(unless + "unless {".length)}`,
    );
    try {
      await t.appSecrets.sync();
      expect(t.file("bot")).toBe(fileOf(bot));
    } finally {
      restoreShippedCedarPolicies();
      takePolicyEvents();
    }
  });

  it("drops both values of a name that two scopes give one app, and logs no value", async () => {
    const t = setup();
    const bot = t.install(app("bot", 1));
    // Each create is legal alone; together they clash, as a hand edit could
    // leave them. The store refuses the second, so write the office file
    // after the member file through another store with no member file.
    add(t.store, ALICE, "SAME", "fake-member-same-0001", [bot]);
    add(t.store, ALICE, "OTHER", "fake-member-other-0001", [bot]);
    const office = tempRoot();
    const officeStore = createSecretStore(office);
    add(officeStore, OFFICE, "SAME", "fake-office-same-0001", [bot]);
    writeFileSync(
      join(t.root, "secrets", "office.json"),
      readFileSync(join(office, "secrets", "office.json")),
      { mode: 0o600 },
    );
    await t.appSecrets.sync();
    expect(t.file("bot")).toBe(
      fileOf(bot, { OTHER: "fake-member-other-0001" }),
    );
    const logged = t.logs.join("\n");
    expect(logged).toContain("SAME");
    expect(logged).not.toContain("fake-member-same-0001");
    expect(logged).not.toContain("fake-office-same-0001");
  });
});

describe("sync", () => {
  it("writes every live app's file 0600 in a 0700 directory, and removes every other file there", async () => {
    const t = setup();
    const bot = t.install(app("bot", 1));
    // No vault secret: its file holds only its proxy secret.
    const idle = t.install(app("idle", 2));
    add(t.store, ALICE, "ALICE_KEY", HOSTILE, [bot]);
    mkdirSync(t.dir, { recursive: true });
    // A deleted app's file, and a stale file of a live app.
    writeFileSync(appSecretsPath(t.dir, "gone"), 'GONE="fake-gone-0001"\n');
    writeFileSync(appSecretsPath(t.dir, "idle"), 'IDLE="fake-idle-0001"\n');
    await t.appSecrets.sync();
    expect(t.file("bot")).toBe(fileOf(bot, { ALICE_KEY: HOSTILE }));
    expect(t.file("idle")).toBe(fileOf(idle));
    for (const name of ["bot", "idle"])
      expect(statSync(appSecretsPath(t.dir, name)).mode & 0o777).toBe(0o600);
    expect(statSync(t.dir).mode & 0o777).toBe(0o700);
    expect(t.file("gone")).toBeNull();
  });

  it("restarts a running or starting app whose file changed, and no other app", async () => {
    const t = setup();
    const running = t.install(app("running", 1));
    const starting = t.install(app("starting", 2));
    const stopped = t.install(app("stopped", 3));
    const failed = t.install(app("failed", 4));
    const untouched = t.install(app("untouched", 5));
    t.supervisor.setRuntime("starting", { state: "starting", restartCount: 0 });
    t.supervisor.setRuntime("stopped", { state: "stopped", restartCount: 0 });
    t.supervisor.setRuntime("failed", { state: "failed", restartCount: 0 });
    add(t.store, ALICE, "UNTOUCHED_KEY", "fake-untouched-0001", [untouched]);
    await t.appSecrets.sync();
    t.supervisor.calls.length = 0;

    add(t.store, ALICE, "NEW_KEY", "fake-new-0001", [
      running,
      starting,
      stopped,
      failed,
    ]);
    await t.appSecrets.sync();
    expect(t.restarts()).toEqual(["restart:running", "restart:starting"]);
    // The stopped app reads the file at its next start.
    expect(t.file("stopped")).toBe(
      fileOf(stopped, { NEW_KEY: "fake-new-0001" }),
    );

    // Same bytes: no restart. A note is not in the file. (A rotation and a
    // removal restart the app: routes-app-secrets.test.ts.)
    t.supervisor.calls.length = 0;
    t.store.update(ALICE, "NEW_KEY", { note: "Only a note." });
    await t.appSecrets.sync();
    expect(t.restarts()).toEqual([]);
  });

  it("at boot only, regenerates a unit that does not read its file, and no other unit", async () => {
    const t = setup();
    t.install(app("old", 1));
    t.install(app("new", 2));
    t.supervisor.unitsInjectingSecrets.delete("old");
    t.supervisor.calls.length = 0;
    // A change does not look at units: in a container that is a
    // subprocess per app.
    await t.appSecrets.sync();
    expect(
      t.supervisor.calls.filter((c) => c.startsWith("regenerate")),
    ).toEqual([]);
    await t.appSecrets.sync({ boot: true });
    expect(
      t.supervisor.calls.filter((c) => c.startsWith("regenerate")),
    ).toEqual(["regenerateFiles:old"]);
  });

  // Task a77cc175: a member's unit written with the office user's bun folder
  // in its PATH.
  it("at boot only, regenerates once a unit whose PATH misses the runtime, and no current unit", async () => {
    const t = setup();
    t.install(app("stale", 1));
    t.install(app("both", 2));
    t.install(app("current", 3));
    await t.appSecrets.sync({ boot: true });
    t.supervisor.unitsMissingRuntimePath.add("stale");
    t.supervisor.unitsMissingRuntimePath.add("both");
    t.supervisor.unitsInjectingSecrets.delete("both");
    t.supervisor.calls.length = 0;
    await t.appSecrets.sync();
    expect(
      t.supervisor.calls.filter((c) => c.startsWith("regenerate")),
    ).toEqual([]);
    await t.appSecrets.sync({ boot: true });
    expect(
      t.supervisor.calls.filter((c) => c.startsWith("regenerate")).sort(),
    ).toEqual(["regenerateFiles:both", "regenerateFiles:stale"]);
  });

  // Task a77cc175: the wrong PATH makes the app exit 127, so it is failed
  // when the fix lands; nothing else would start it again.
  it("restarts a failed app once after its PATH rewrite at boot, and no running, stopped or other failed app", async () => {
    const t = setup();
    for (const [i, name] of [
      "failed",
      "running",
      "stopped",
      "failedCurrent",
      "failedSecrets",
    ].entries())
      t.install(app(name, i + 1));
    for (const name of ["failed", "failedCurrent", "failedSecrets"])
      t.supervisor.setRuntime(name, { state: "failed", restartCount: 0 });
    t.supervisor.setRuntime("stopped", { state: "stopped", restartCount: 0 });
    await t.appSecrets.sync({ boot: true });
    for (const name of ["failed", "running", "stopped"])
      t.supervisor.unitsMissingRuntimePath.add(name);
    // Only the secrets line missing: its rule stays (no restart).
    t.supervisor.unitsInjectingSecrets.delete("failedSecrets");
    t.supervisor.calls.length = 0;
    await t.appSecrets.sync();
    expect(t.restarts()).toEqual([]);
    await t.appSecrets.sync({ boot: true });
    expect(
      t.supervisor.calls.filter((c) => c.startsWith("regenerate")).sort(),
    ).toEqual([
      "regenerateFiles:failed",
      "regenerateFiles:failedSecrets",
      "regenerateFiles:running",
      "regenerateFiles:stopped",
    ]);
    expect(t.restarts()).toEqual(["restart:failed"]);
  });

  // Task 74638432: after the update that brings stated limits, every old app is
  // stale at once, and a reload takes about half a second.
  it("rewrites every unit with old limits at boot under one reload, and restarts none for it", async () => {
    const reloaded: (readonly string[])[] = [];
    const fake = fakeSupervisor();
    const t = setup({
      supervisor: {
        ...fake,
        regenerateFiles: (a) => {
          if (a.name === "broken") throw new Error(`boom ${HOSTILE}`);
          fake.regenerateFiles(a);
        },
        reloadUnits: (names) => {
          reloaded.push(names);
          return fake.reloadUnits(names);
        },
      },
    });
    for (const [i, name] of [
      "broken",
      "old",
      "older",
      "path",
      "fine",
    ].entries()) {
      const a = app(name, i + 1);
      t.apps.push(a);
      fake.install(a);
    }
    await t.appSecrets.sync({ boot: true });
    // Nothing stale: nothing written, and no reload.
    expect(reloaded).toEqual([]);
    for (const name of ["broken", "old", "older"])
      fake.unitsWithOldLimits.add(name);
    // A failed app that gets its PATH in the same pass starts on the unit
    // systemd has read again.
    fake.unitsMissingRuntimePath.add("path");
    fake.setRuntime("path", { state: "failed", restartCount: 0 });
    fake.calls.length = 0;
    await t.appSecrets.sync();
    expect(fake.calls).toEqual([]);
    await t.appSecrets.sync({ boot: true });
    expect(fake.calls.filter((c) => !c.startsWith("states:"))).toEqual([
      "regenerateFiles:old",
      "regenerateFiles:older",
      "regenerateFiles:path",
      "reloadUnits",
      "restart:path",
    ]);
    expect(reloaded).toEqual([["old", "older", "path"]]);
    const logged = t.logs.join("\n");
    expect(logged).toContain("broken");
    expect(logged).not.toContain("boom");
  });

  it("prunes grants of apps that are gone", async () => {
    const t = setup();
    const bot = t.install(app("bot", 1));
    add(t.store, ALICE, "ALICE_KEY", "fake-alice-0001", [bot, app("gone", 2)]);
    await t.appSecrets.sync();
    expect(t.store.readForProxy(ALICE)[0].apps).toEqual([grantOf(bot)]);
  });

  it("a failure for one app is logged without a value, and the other apps go on", async () => {
    const fake = fakeSupervisor();
    const t = setup({
      supervisor: {
        unitInjectsSecrets: (name) => fake.unitInjectsSecrets(name),
        unitPathHasRuntime: (name) => fake.unitPathHasRuntime(name),
        unitLimitsCurrent: (a) => fake.unitLimitsCurrent(a),
        regenerateFiles: (a) => fake.regenerateFiles(a),
        reloadUnits: (names) => fake.reloadUnits(names),
        states: (names) => fake.states(names),
        restart: (name) => {
          if (name === "broken") throw new Error(`boom ${HOSTILE}`);
          fake.restart(name);
        },
      },
    });
    const broken = app("broken", 1);
    const fine = app("fine", 2);
    for (const a of [broken, fine]) {
      t.apps.push(a);
      fake.install(a);
    }
    add(t.store, ALICE, "KEY", HOSTILE, [broken, fine]);
    await t.appSecrets.sync();
    expect(fake.calls).toContain("restart:fine");
    expect(t.file("fine")).toBe(fileOf(fine, { KEY: HOSTILE }));
    const logged = t.logs.join("\n");
    expect(logged).toContain("broken");
    expect(logged).not.toContain(HOSTILE);
    expect(logged).not.toContain("boom");
  });
});

describe("the proxy secret", () => {
  it("restarts each running app once, on the first sync that gives it the secret", async () => {
    const t = setup();
    // An app with no vault secret had no file before the proxy secret.
    const running = t.install(app("running", 1));
    await t.appSecrets.sync({ boot: true });
    expect(t.file("running")).toBe(fileOf(running));
    expect(t.restarts()).toEqual(["restart:running"]);
    t.supervisor.calls.length = 0;
    await t.appSecrets.sync({ boot: true });
    expect(t.restarts()).toEqual([]);
  });

  it("changes with a new registration of the name, and restarts the app", async () => {
    const t = setup();
    const first = t.install(app("bot", 1));
    await t.appSecrets.sync();
    expect(t.file("bot")).toBe(fileOf(first));
    t.supervisor.calls.length = 0;
    // Delete and register again: same name, new creation time.
    t.apps.splice(0);
    const second = t.install(app("bot", 2));
    await t.appSecrets.sync();
    expect(t.file("bot")).toBe(fileOf(second));
    expect(t.restarts()).toEqual(["restart:bot"]);
  });

  it("keeps an app's file and does not restart it when its secret cannot be computed; the other apps go on", async () => {
    const t = setup({
      proxySecret: (a) => {
        if (a.name === "broken") throw new Error(`boom ${HOSTILE}`);
        return proxyOf(a);
      },
    });
    const broken = t.install(app("broken", 1));
    const fine = t.install(app("fine", 2));
    mkdirSync(t.dir, { recursive: true });
    const before = renderSecretsEnv({
      ISOMUX_APP_PROXY_SECRET: "fake-earlier-proxy-0001",
    });
    writeFileSync(appSecretsPath(t.dir, "broken"), before);
    add(t.store, ALICE, "KEY", "fake-key-0001", [broken, fine]);
    await t.appSecrets.sync();
    expect(t.file("broken")).toBe(before);
    expect(t.file("fine")).toBe(fileOf(fine, { KEY: "fake-key-0001" }));
    expect(t.restarts()).toEqual(["restart:fine"]);
    const logged = t.logs.join("\n");
    expect(logged).toContain("broken");
    expect(logged).not.toContain("boom");
    expect(logged).not.toContain("fake-key-0001");
  });
});

// Slice 3b of task b94dfd25: the file of an isolated member's app goes
// through her host (fileFor); the store is the only source of its text.
describe("the file of an app on a member's own host", () => {
  function hostFile() {
    const host = { text: null as string | null, writes: 0, reads: 0 };
    return {
      host,
      file: {
        read: () => {
          host.reads++;
          return host.text;
        },
        write: (text: string) => {
          host.writes++;
          host.text = text;
        },
      },
    };
  }

  // MUTANT: the pass writes the office's folder for her app too (dies on
  // the office file).
  it("is written through her host and never in the office's folder", async () => {
    const h = hostFile();
    const t = setup({ fileFor: (a) => (a.name === "hers" ? h.file : null) });
    const hers = t.install(app("hers", 1));
    add(t.store, OFFICE, "OFFICE_KEY", "fake-office-0002", [hers]);
    await t.appSecrets.sync();
    expect([h.host.text, t.file("hers")]).toEqual([
      fileOf(hers, { OFFICE_KEY: "fake-office-0002" }),
      null,
    ]);
  });

  // MUTANT: an unchanged compare that keeps the file's text (dies on the
  // text).
  it("gets the store's text again when its file was changed, and is left alone when it matches", async () => {
    const h = hostFile();
    const t = setup({ fileFor: () => h.file });
    const hers = t.install(app("hers", 1));
    add(t.store, OFFICE, "OFFICE_KEY", "fake-office-0003", [hers]);
    await t.appSecrets.sync();
    const want = fileOf(hers, { OFFICE_KEY: "fake-office-0003" });
    h.host.text = 'OFFICE_KEY="planted"\n';
    await t.appSecrets.sync();
    const writes = h.host.writes;
    await t.appSecrets.sync();
    expect([h.host.text, h.host.writes - writes]).toEqual([want, 0]);
  });

  it("skips her app while her host is not ready, and writes the others", async () => {
    const t = setup({
      fileFor: (a) => {
        if (a.name === "hers") throw new Error("not ready");
        return null;
      },
    });
    const hers = t.install(app("hers", 1));
    const office = t.install(app("office", 2, null));
    add(t.store, OFFICE, "OFFICE_KEY", "fake-office-0004", [hers, office]);
    await t.appSecrets.sync();
    expect([
      t.file("office"),
      t.logs.some((l) => l.includes('"hers"')),
    ]).toEqual([fileOf(office, { OFFICE_KEY: "fake-office-0004" }), true]);
  });
});
