// The office, the makers and the runner of the two tests of server/access-ends.ts
// (access-ends.test.ts: what comes to the whole office or ends a member;
// access-ends-rights.test.ts: what cuts a right, pauses a member or ends one
// thing).
//
// One office per trigger holds every kind of access at once, each made through
// the office's own routes. Each one works; then one event comes, and each is
// tried again. ACCESS_ENDS says what must be true, and nothing here says it a
// second time: a kind without a maker fails the type check, and a box that is
// wrong shows as its row. A member's event comes to every member but the owner
// Morgan, who gets what passes on. A new one of each kind that is gone must
// work, so a refusal is never that of a try that no longer fits the office.
// Zero LLM.

import { afterEach, beforeAll, expect, spyOn } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  ACCESS_ENDS,
  type AccessEvent,
  type AccessKind,
  type Fate,
} from "../access-ends.ts";
import * as isolationHost from "../app-isolation-host.ts";
import { appRegistry } from "../app-registry.ts";
import {
  openCodeDatabasePath,
  openCodeProfilePaths,
} from "../backends/opencode/profile-paths.ts";
import {
  readClaudeCloudEntry,
  saveClaudeCloudEntry,
} from "../claude-cloud-entries.ts";
import { companyCheckTurn } from "../company-sign-in/check.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import { STATE_ROOT } from "../config.ts";
import { readBots, writeBots } from "../discord/store.ts";
import { setWatchPollMsForTests } from "../file-editor.ts";
import * as googleApi from "../gmail/google.ts";
import { getAgentTokenRaw, getRunTokenRaw } from "../identity/tokens.ts";
import { moveScope, type MoveScope } from "../office-move-scope.ts";
import * as managers from "../office-managers.ts";
import { profileKeyForOwner } from "../opencode-profile-keys.ts";
import {
  readProviderApiKey,
  saveProviderApiKey,
} from "../provider-api-keys.ts";
import { personalProviderHome } from "../provider-homes.ts";
import { createSecretStore } from "../secret-store.ts";
import { _testResetStrangerLimits } from "../stranger-limits.ts";
import { readManagedUserEnv } from "../user-env.ts";
import { listUsers } from "../users.ts";
import { webhookRegistry } from "../webhooks/registry.ts";
import { readLink, writeLink } from "../whatsapp/store.ts";
import type { AgentInfo } from "../../shared/types.ts";
import {
  COMPUTER,
  EXTENSION,
  apiToken,
  appSession,
  asAgent,
  asAnna,
  holdTimers,
  nextSlot,
  ok,
  pairing,
  pairingCode,
  schedule,
  scheduleTimer,
  stopTheApp,
  telegramGroup,
  webhook,
  type Credential,
} from "./access-makers.ts";
import {
  NAVIGATION_HEADERS,
  TEST_APP_RESPONSE_HEADERS,
  anySandbox,
  raw,
} from "./app-host-test-kit.ts";
import {
  Browser,
  account,
  adminLink,
  adminSession,
  anotherSession,
  api,
  connect,
  connectedOffice,
  goLive,
  idOf,
  later,
  newProvider,
  officePath,
  resetCompanyFixture,
  until,
  warmUp,
} from "./company-sign-in-fixture.ts";
import {
  ORIGIN,
  acceptForm,
  capture,
  confirmedMember,
  fx,
  mailsTo,
  pendingOf,
  postCode,
  putMail,
  setEmail,
  tokenOf,
  wallAndWait,
} from "./email-sign-in-fixture.ts";
import { FakeBackend } from "./fake-backend.ts";
import { FakeGoogle } from "./gmail-fake-api.ts";
import type { TestServer } from "./harness.ts";
import { move, type moveCode } from "./office-move-calls.ts";
import {
  closedSignInsDb,
  contentOf,
  conversation,
} from "./opencode-sign-ins-db.ts";
import { unnamedState } from "./state-census.ts";
import { browserDevice } from "./web-push-receiver.ts";

// A turn with this text does not end by itself.
const GOES_ON = "it-goes-on";
const undo: (() => void)[] = [];
// Runs when the test ends, the newest first.
export const atTheEnd = (one: () => void) => void undo.push(one);
// Call it once in a test file.
export function accessEndsHooks(): void {
  beforeAll(warmUp, 30_000);
  afterEach(async () => {
    for (const one of undo.splice(0).reverse()) one();
    await stopTheApp();
    await resetCompanyFixture();
  });
}

// ---- The office ----

// Anna has an agent in room A, and sees room B too. Carla signs in with a company
// account, and so does Anna when the trigger says so. Each member with an address
// is made with it. After an event `srv` and `sessions` are the new ones.
async function everyOffice(trigger: Trigger) {
  const { moveBy, anna: role = "owner", company } = trigger;
  const dir = mkdtempSync(join(tmpdir(), "access-ends-"));
  undo.push(() => rmSync(dir, { recursive: true, force: true }));
  const socketPath = join(dir, "admin.sock");
  const sent = { push: 0, page: 0 };
  const turns: string[] = [];
  undo.push(holdTimers());
  // Each boot makes its own: none may reach Google.
  const google = new FakeGoogle(() => Date.now());
  google.box.labels.push({ id: "Label_1", name: "Bills" });
  const { createGoogleApi } = googleApi;
  const spy = spyOn(googleApi, "createGoogleApi").mockImplementation((deps) =>
    createGoogleApi({ ...deps, fetch: google.fetch }),
  );
  undo.push(() => spy.mockRestore());
  const made = await connectedOffice(
    company ? ["Anna", "Carla"] : ["Carla"],
    newProvider(),
    {
      switchOn: true,
      server: {
        fakeBackend: new FakeBackend({
          session: {
            onSend: (text, _a, s) => {
              turns.push(text);
              if (!text.includes(GOES_ON)) s.completeTurn({ text: "ok" });
            },
          },
        }),
        startServer: {
          adminSocket: { socketPath, readPeerUid: () => 0 },
          rescue: { requestStop: () => {}, move: move() },
          pagerFetch: async () => {
            sent.page += 1;
            return new Response(null, { status: 204 });
          },
          webPushFetch: async () => {
            sent.push += 1;
            return new Response(null, { status: 201 });
          },
        },
      },
    },
  );
  const { srv } = made;
  if (!company)
    made.sessions.Anna = (await srv.seedMember("Anna")).rawSessionId;
  const roomA = srv.agentManager.getRooms()[0].id;
  const roomB = srv.agentManager.createRoom("Beta");
  const anna = idOf("Anna");
  const morgan = idOf("Morgan");
  const o = {
    ...made,
    trigger,
    sent,
    turns,
    google,
    anna,
    roomA,
    roomB,
    agent: null as unknown as AgentInfo,
    // Morgan's, in room A and in room B.
    other: await spawnFor(srv, "Other", morgan, roomA),
    far: await spawnFor(srv, "Far", morgan, roomB),
    // A task of room A.
    task: "",
    socketPath,
    tick: scheduleTimer(),
    members: 0,
    moveBy,
    // Sign-ins of Anna's that wait for a use.
    signedIn: [] as string[],
    bot: null as ReturnType<typeof telegramGroup> | null,
  };
  const rooms = { allowedRooms: [roomA, roomB] };
  if (role === "owner") await promote(o, "Anna");
  else await byOwner(o, "PUT", "/api/users/Anna/access", rooms);
  await trigger.admit?.(o, "Carla");
  o.agent = await spawnFor(srv, "Helper", anna, roomA);
  const task = await byOwner(o, "POST", "/api/tasks", {
    title: "a task of room A",
    roomId: roomA,
  });
  o.task = String(task.id);
  if (company) {
    startOfficeCompanyChecks();
    await companyCheckTurn();
  }
  return o;
}
export type Office = Awaited<ReturnType<typeof everyOffice>>;

type WithOwner = Pick<Office, "srv" | "owner">;
export const byOwner = (
  o: WithOwner,
  method: string,
  path: string,
  body?: unknown,
) => ok(api(o.srv, path, { method, session: o.owner.rawSessionId, body }));
// An owner has no list of rooms.
export const promote = async (o: WithOwner, name: string) =>
  void (await byOwner(o, "PATCH", `/api/users/${name}`, {
    role: "owner",
    allowedRooms: [],
  }));

// Another sign-in of Anna's. With a company account she has no other way in.
async function annaSignsIn(o: Office): Promise<string> {
  if (!o.trigger.company) return anotherSession("Anna");
  return o.signedIn.pop() ?? companySession(o, "Anna");
}
export async function companySession(o: Office, name: string) {
  const browser = new Browser(o.srv);
  const { person } = o.p;
  o.p.person = o.people[name];
  await browser.signIn(o.p);
  o.p.person = person;
  expect(browser.user()).toBe(name);
  return browser.session;
}
// For a time in which the provider lets nobody in.
export async function signInAhead(o: Office): Promise<void> {
  while (o.signedIn.length < 8)
    o.signedIn.push(await companySession(o, "Anna"));
}

export async function spawnFor(
  srv: TestServer,
  name: string,
  userId: string,
  roomId = srv.agentManager.getRooms()[0].id,
): Promise<AgentInfo> {
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    // A schedule that it makes has at most its rights.
    "bypassPermissions",
    undefined,
    undefined,
    roomId,
    undefined,
    undefined,
    undefined,
    undefined,
    "claude",
    undefined,
    userId,
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

// The office booted again. Its owner comes back by a link from the host.
export async function comesBack(
  o: Office,
  next: Parameters<TestServer["restart"]>[0] = {},
): Promise<void> {
  // The boot puts the real check of a sandbox back. That refuses these apps, and
  // the boot waits for them to stop.
  const appSupervisor = next.appSupervisor ?? o.srv.appSupervisor;
  anySandbox({ workDir: o.srv.workDir, appSupervisor });
  const kept = spyOn(isolationHost, "setIsolationHost").mockImplementation(
    () => {},
  );
  try {
    o.srv = fx.server = await o.srv.restart(next);
  } finally {
    kept.mockRestore();
  }
  capture();
  o.tick = scheduleTimer();
  o.owner = {
    ...o.owner,
    rawSessionId: await adminSession(o.srv, "Morgan"),
  };
  o.sessions.Anna = await adminSession(o.srv, "Anna");
}

// ---- The makers ----

interface Thing extends Credential {
  // How it is tried while the office is locked: by its request, before the
  // office stops, or at rest, after it. Without: it needs a running office.
  locked?: "request" | "at rest";
  // What an owner does before it works again: Fate `needs`, or what passed on
  // and is off.
  again?(): Promise<void>;
  // When it is gone, that step brings it back no more.
  andThenNot?: true;
  // For what can pass on: whose it is now, and a use of it with the credential
  // that the office has for it now.
  owner?(): string | null | undefined;
  current?(): Promise<unknown>;
  // An app that no live agent made.
  noLiveAgent?: true;
  // The member's agent made it (Fate `madeBy`).
  byAgent?: true;
  // Uses that need a right which an event can cut (Fate "narrows"). `at`: the
  // events where it is that right; without it, all of them: room A.
  beyond?: Beyond[];
  // Its own button, or that of what it came from.
  end?(): Promise<unknown>;
}
interface Beyond {
  what: string;
  at?: AccessEvent;
  // One try spends it, also one that was refused.
  once?: true;
  use(): Promise<unknown>;
}
interface Maker {
  name: string;
  // One use spends it; "any try": also one that was refused.
  once?: true | "any try";
  // Its use moves the clock, so it is made first and tried last: a code that
  // ran out would pass for one that the event ended.
  clock?: true;
  // Only an owner can make one.
  byOwner?: true;
  // The files that a member's connection leaves. No boot may follow: it would
  // call the real service.
  noBoot?: true;
  // Why no test here can press its button.
  noButton?: string;
  make(o: Office): Promise<Thing>;
}

const answered = (status: number) => (status === 200 ? "open" : status);
// A credential that a request carries.
const request = (use: () => Promise<number>): Thing => ({
  locked: "request",
  use: async () => answered(await use()),
});
const bearer = (o: Office, path: string, token: string | null): Thing => {
  expect(token).toBeTruthy();
  return request(async () => {
    const res = await o.srv.http(path, {
      headers: { Authorization: `Bearer ${token}` },
    });
    await res.arrayBuffer();
    return res.status;
  });
};
// A sign-in with it, in a new browser. Its page alone says less: it opens for a
// link that the sign-in refuses.
const link = (o: Office, token: string): Thing => ({
  locked: "request",
  use: async () => {
    const b = new Browser(o.srv);
    const res = b.keep(await acceptForm(o.srv, token));
    await res.arrayBuffer();
    return b.user() ? "open" : res.status;
  },
  end: () => endLink(o, token),
});
const linkOf = async (r: Promise<Record<string, unknown>>) =>
  officePath(String((await r).url))!.slice("/i/".length);
// Work of the office, that shows in a count: in under 0.1 s, when it comes. A try
// that must work waits longer for a busy machine. One that must be refused is
// looked at after WAIT_MS.refused, and those that follow each other wait together.
const WAIT_MS = { works: 1_000, refused: 300 };
let must: keyof typeof WAIT_MS = "works";
class LookLater {
  constructor(readonly look: () => unknown) {}
}
const work = (count: () => number, once: () => Promise<unknown>): Thing => ({
  use: async () => {
    // A page goes to each channel, and the making of a thing waits for one.
    await managers.webPushDelivery.flush();
    const before = count();
    const said = await once();
    const look = () => (count() > before ? "open" : (said ?? "nothing came"));
    if (must === "refused") return new LookLater(look);
    const end = performance.now() + WAIT_MS.works;
    while (count() === before && performance.now() < end) await Bun.sleep(5);
    return look();
  },
});
const lines = (o: Office, text: string) => () =>
  o.turns.filter((t) => t.includes(text)).length;
let nextLine = 0;
const aLine = () => `line-${++nextLine}-of-it`;
// A member of their own with a confirmed address. They have the rights that the
// event cuts.
const someone = async (o: Office) => {
  const name = `Member${++o.members}`;
  const email = `${name.toLowerCase()}@example.com`;
  const made = await confirmedMember(o.srv, o.owner, name, email);
  o.sessions[name] = made.session;
  await o.trigger.admit?.(o, name);
  return { name, email, ...made };
};
// This office at each call: the move's helpers keep the server they get.
const now = (o: Office) =>
  new Proxy({} as TestServer, { get: (_t, key) => Reflect.get(o.srv, key) });
const device = (it: Credential): Thing => ({ ...it, locked: "request" });
// Who manages this agent now.
const managerOf = (o: Office, agentId: string) => () =>
  o.srv.agentManager.getAgent(agentId)?.manager;
const patch = (o: Office, path: string, body: unknown) =>
  byOwner(o, "PATCH", path, body);
// Anna's own button.
const button = (
  o: Office,
  path: string,
  method = "DELETE",
  body: unknown = undefined,
) => ok(asAnna(o, method, path, body));
const endSession = (o: Office, session: string) =>
  byOwner(o, "DELETE", `/api/sessions/${session.slice(0, 8)}`);
const endLink = (o: Office, token: string) =>
  byOwner(o, "DELETE", `/api/invites/${token.slice(0, 8)}`);
const endEmail = (o: Office, name: string) =>
  byOwner(o, "DELETE", `/api/users/${name}/email`);

// A GET with a bearer.
async function get(o: Office, token: string | null, path: string) {
  const res = await o.srv.http(path, {
    headers: { Authorization: `Bearer ${token}` },
  });
  await res.arrayBuffer();
  return answered(res.status);
}
const ofRoomA = (o: Office) => ({
  task: `/api/tasks/${o.task}`,
  agent: `/api/agents/${o.other.id}/instructions`,
  // Only an owner reads it.
  owners: `/api/rooms/${o.roomA}/github-link`,
});
// A member's own page of the office, in a session of its own.
async function openPage(o: Office) {
  const session = await annaSignsIn(o);
  const { raw, messages: all } = await o.srv.connectWs(session);
  const messages = all as { type: string }[];
  await until(() => messages.some((m) => m.type === "session_context"));
  const context = messages.find((m) => m.type === "session_context");
  return {
    raw,
    messages,
    session,
    connectionId: (context as unknown as { context: { connectionId: string } })
      .context.connectionId,
  };
}

// An app of Anna's of its own: by an agent that lives, by one that was killed
// before, or in the browser.
type AppBy = "a live agent" | "a killed agent" | "the browser";
const APPS_BY: AppBy[] = ["a live agent", "a killed agent", "the browser"];
async function anApp(o: Office, by: AppBy): Promise<string> {
  const name = `app-${++o.members}`;
  const body = {
    name,
    command: "bun run serve.ts",
    memoryMb: 256,
    cpus: 0.5,
    cwd: o.srv.workDir,
  };
  if (by === "the browser") await ok(asAnna(o, "POST", "/api/apps", body));
  else {
    const { id } =
      by === "a live agent"
        ? o.agent
        : await spawnFor(o.srv, `Maker ${name}`, o.anna);
    await ok(asAgent(o, getAgentTokenRaw(id)!, "POST", "/api/apps", body));
    if (by === "a killed agent") await o.srv.agentManager.kill(id);
  }
  return name;
}
const appState = (o: Office, name: string) => {
  const { state } = o.srv.appSupervisor.states([name]).get(name)!;
  return state === "running" ? "open" : state;
};
const startApp = async (o: Office, name: string) =>
  void (await byOwner(o, "POST", `/api/apps/${name}/start`, {}));
const ofApp = (o: Office, name: string, by: AppBy) => ({
  ...(by === "a live agent"
    ? ({ byAgent: true } as const)
    : ({ noLiveAgent: true } as const)),
  owner: () => appRegistry.get(name)?.username,
  end: () => button(o, `/api/apps/${name}`),
});

async function aSecret(o: Office): Promise<string> {
  const name = `TOKEN_${++o.members}`;
  await ok(
    asAnna(o, "POST", "/api/users/Anna/secrets", {
      name,
      value: "the-value-of-it-1234",
      hosts: ["api.example.com"],
      form: { kind: "authorization" },
    }),
  );
  return name;
}

async function aSchedule(o: Office, madeBy?: string): Promise<Thing> {
  const text = aLine();
  const { id } = schedule(o, o.anna, text, madeBy);
  const runs = () => managers.cronjobManager.getRunsForCronjob(id);
  const job = () =>
    managers.cronjobManager.listCronjobs().find((one) => one.id === id);
  return {
    ...(madeBy ? { byAgent: true } : {}),
    end: () => button(o, `/api/cronjobs/${id}`),
    ...work(lines(o, text), async () => {
      // The slot before it can have come with that of another schedule.
      await until(() => runs().every((run) => run.status !== "running"));
      if (!job()) return "no schedule";
      nextSlot(id, o.tick);
    }),
    owner: () => job()?.username,
    again: async () => {
      // A schedule has at most the access of the agent that made it.
      if (madeBy)
        await byOwner(o, "PUT", `/api/agents/${madeBy}/access`, {
          access: "standard",
        });
      await patch(o, `/api/cronjobs/${id}`, ON);
    },
  };
}
const ON = { enabled: true };
async function aWebhook(o: Office, token?: string): Promise<Thing> {
  const { id, call } = await webhook(o, o.agent.id, token);
  const delivery = async (secret?: string) => {
    const status = await call(secret);
    return status === 202 ? "open" : status;
  };
  return {
    locked: "request",
    ...(token ? { byAgent: true } : {}),
    end: () => button(o, `/api/webhooks/${id}`),
    use: () => delivery(),
    current: () => delivery(webhookRegistry.readSecret(id)!),
    owner: () => webhookRegistry.get(id)?.username,
    again: async () => void (await patch(o, `/api/webhooks/${id}`, ON)),
  };
}

// Anna's pages go to a Discord address; an agent of Morgan's pages her.
const setPageAddress = (o: Office) =>
  void managers.pagerSettings.update(o.anna, {
    webhookUrl: `https://discord.com/api/webhooks/${"1".repeat(18)}/token`,
    repeatMinutes: null,
  });
const noPageAddress = (o: Office) =>
  button(o, "/api/users/Anna/pager-settings", "PATCH", { webhookUrl: null });
const pages = (o: Office, agentId: string) =>
  asAgent(
    o,
    getAgentTokenRaw(agentId)!,
    "POST",
    `/api/agents/${agentId}/asks`,
    { text: "Now?", page: true, member: "Anna" },
  );
async function page(o: Office, agentId: string): Promise<number> {
  // Past the space between two sends.
  later(0.1);
  return (await pages(o, agentId)).status;
}
// A page of an agent that lives until the try: its end goes out too.
async function endOfPage(o: Office, count: () => number, roomId: string) {
  const name = `Pager ${++o.members}`;
  const { id } = await spawnFor(o.srv, name, idOf("Morgan"), roomId);
  const before = count();
  expect(await page(o, id)).toBeLessThan(300);
  await until(() => count() > before);
  return work(count, async () => {
    later(0.1);
    await o.srv.agentManager.kill(id);
  }).use;
}
const newPage = (o: Office, count: () => number, by: "other" | "far") =>
  work(count, async () => {
    const status = await page(o, o[by].id);
    return status < 300 ? undefined : status;
  }).use;
// The two kinds of page that reach Anna through one of her channels.
const cutsARoom = (o: Office) =>
  o.trigger.event === "role-cut" || o.trigger.event === "rooms-cut";
const pagesOf = (
  channel: string,
  count: (o: Office) => () => number,
  ready: (o: Office) => Promise<unknown>,
  end: (o: Office) => Promise<unknown>,
): Maker[] => [
  {
    name: `a new page to ${channel}`,
    clock: true,
    make: async (o) => {
      await ready(o);
      return {
        use: newPage(o, count(o), "far"),
        beyond: [{ what: "of room A", use: newPage(o, count(o), "other") }],
        end: () => end(o),
      };
    },
  },
  {
    name: `the end of a page that ${channel} has, when its agent goes`,
    once: "any try",
    clock: true,
    make: async (o) => {
      await ready(o);
      return {
        use: await endOfPage(o, count(o), o.roomB),
        beyond: cutsARoom(o)
          ? [{ what: "of room A", use: await endOfPage(o, count(o), o.roomA) }]
          : [],
        end: () => end(o),
      };
    },
  },
];
async function aPushDevice(o: Office): Promise<void> {
  await managers.webPushStore.upsert(o.anna, (await browserDevice(1)).input);
}
async function noPushDevices(o: Office): Promise<void> {
  for (const { id } of managers.webPushStore.list(o.anna))
    await button(o, `/api/users/Anna/push-devices/${id}`);
}
// A message from Morgan, which goes to each phone of Anna's.
const aMessage = (o: Office, preview: string) =>
  void managers.webPushDelivery.onDirectMessage({
    recipientId: o.anna,
    senderId: idOf("Morgan"),
    title: "Morgan",
    preview,
    mayGet: () => true,
  });

// Anna's Telegram bot, and the rule that brings its group to an agent. The two
// kinds share it: she has one bot.
function theBot(o: Office): NonNullable<Office["bot"]> {
  if (o.bot && managers.telegramSupervisor.botId(o.anna) !== null) return o.bot;
  const bot = telegramGroup(o, o.anna, o.agent.id);
  undo.push(bot.restore);
  return (o.bot = bot);
}

// A value that the office keeps for a member in a file of its own.
const kept = (
  name: string,
  save: (o: Office) => void,
  there: (o: Office) => boolean,
  end?: (o: Office) => Promise<unknown>,
): Maker => ({
  name,
  make: async (o) => {
    save(o);
    return {
      use: async () => (there(o) ? "open" : "not there"),
      ...(end ? { end: () => end(o) } : {}),
    };
  },
});
const endEngine = (o: Office, what: string) =>
  button(o, `/api/users/Anna/provider-accounts/${what}/remove`, "POST", {});
const apiKey = (engine: "claude" | "codex"): Maker =>
  kept(
    `a member's own API key for ${engine}`,
    (o) => saveProviderApiKey(engine, { userId: o.anna }, "sk-test-key"),
    (o) => readProviderApiKey(engine, { userId: o.anna }) === "sk-test-key",
    (o) => endEngine(o, `${engine}/api-key`),
  );
// The file that an engine's own program writes at a sign-in.
const signInFile = (name: string, file: (o: Office) => string): Maker => ({
  name,
  noButton: "The engine's own program signs out.",
  make: async (o) => {
    const path = file(o);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "the sign-in");
    return {
      use: async () =>
        existsSync(path) && readFileSync(path, "utf8") === "the sign-in"
          ? "open"
          : "no sign-in",
    };
  },
});

// Each kind's ways to be made, or why it has none here.
const MAKERS: Record<AccessKind, Maker[] | string> = {
  session: [
    {
      name: "a browser",
      make: async (o) => {
        const session = await annaSignsIn(o);
        const see = async (path: string) =>
          answered((await api(o.srv, path, { session })).status);
        const secret = await aSecret(o);
        const { task, owners } = ofRoomA(o);
        return {
          ...request(
            async () => (await api(o.srv, "/api/sessions", { session })).status,
          ),
          beyond: [
            { what: "a task of room A", use: () => see(task) },
            { what: "an owner's page", at: "role-cut", use: () => see(owners) },
            {
              what: "the value of a secret of their own",
              at: "pack-cut",
              use: () => see(`/api/users/Anna/secrets/${secret}/value`),
            },
          ],
          end: () => endSession(o, session),
        };
      },
    },
  ],
  "app-session": [
    {
      name: "a browser at an app",
      make: async (o) => {
        const session = await annaSignsIn(o);
        // Anna in this browser; the rest is the office as it is at each call.
        const here = Object.create(o, {
          sessions: { value: { ...o.sessions, Anna: session } },
        }) as Office;
        return {
          ...device(await appSession(here)),
          end: () => endSession(o, session),
        };
      },
    },
  ],
  "live-socket": [
    {
      name: "an open page",
      make: async (o) => {
        const { raw, messages, session } = await openPage(o);
        return {
          locked: "request",
          beyond: [
            {
              what: "news of room A",
              use: async () => {
                const title = `news-${++o.members}`;
                const heard = () =>
                  messages.filter(
                    (m) =>
                      m.type === "task_upserted" &&
                      JSON.stringify(m).includes(title),
                  ).length;
                return work(heard, () =>
                  byOwner(o, "POST", "/api/tasks", { title, roomId: o.roomA }),
                ).use();
              },
            },
          ],
          end: () => endSession(o, session),
          use: async () => {
            // A close that the office sent is on its way.
            await Bun.sleep(20);
            return raw.readyState === WebSocket.OPEN ? "open" : "closed";
          },
        };
      },
    },
  ],
  phone: [
    {
      name: "the iPhone app of a session",
      make: async (o) => {
        const secret = randomBytes(32).toString("base64url");
        const session = await annaSignsIn(o);
        await ok(
          api(o.srv, "/api/me/push-phone", {
            method: "POST",
            session,
            body: {
              secretHash: createHash("sha256")
                .update(secret)
                .digest("base64url"),
            },
          }),
        );
        // What waits for it, or the refusal. A pause answers with an empty list.
        const news = async () => {
          const res = await o.srv.http("/phone-news", {
            method: "POST",
            headers: { Authorization: `Bearer ${secret}` },
            body: JSON.stringify({ have: [] }),
          });
          return { status: res.status, text: await res.text() };
        };
        const has = async (what: string) => {
          const { status, text } = await news();
          if (status !== 200) return status;
          return text.includes(what) ? "open" : "an empty list";
        };
        const ask = await ok(pages(o, o.other.id));
        return {
          locked: "request",
          use: async () => {
            const text = aLine();
            aMessage(o, text);
            await Bun.sleep(5);
            return has(text);
          },
          beyond: [
            {
              what: "a page of room A that waits",
              once: true,
              use: () => has(String(ask.id)),
            },
            {
              what: "a new page of room A",
              use: async () => {
                const { status, body } = await pages(o, o.other.id);
                if (status >= 300) return status;
                await Bun.sleep(5);
                return has((body as { id: string }).id);
              },
            },
          ],
          end: () => endSession(o, session),
        };
      },
    },
  ],
  terminal: [
    {
      name: "the terminal of an agent, on an open page",
      make: async (o) => {
        const { raw, session } = await openPage(o);
        const { agentManager } = o.srv;
        // A frame that the office refuses gets no answer, and does nothing.
        const spy = spyOn(agentManager, "terminalStatus");
        undo.push(() => spy.mockRestore());
        const { id } = o.agent;
        const asks = () => spy.mock.calls.filter(([to]) => to === id).length;
        return {
          ...work(asks, async () => {
            if (raw.readyState !== WebSocket.OPEN) return;
            const type = "terminal_status_request";
            raw.send(JSON.stringify({ type, agentId: id }));
          }),
          end: () => endSession(o, session),
        };
      },
    },
  ],
  "editor-watch": [
    {
      name: "an open file of an agent, on an open page",
      make: async (o) => {
        const { messages, session, connectionId } = await openPage(o);
        setWatchPollMsForTests(20);
        undo.push(() => setWatchPollMsForTests());
        const file = join(o.srv.workDir, `watched-${++o.members}.txt`);
        writeFileSync(file, "one");
        const res = await o.srv.http(
          `/api/agents/${o.agent.id}/file?path=${encodeURIComponent(file)}`,
          {
            rawSessionId: session,
            headers: { "X-Isomux-Connection-Id": connectionId },
          },
        );
        await res.arrayBuffer();
        expect(res.status).toBe(200);
        const changes = () =>
          messages.filter((m) => m.type === "editor_external_change").length;
        return {
          ...work(changes, async () => writeFileSync(file, `${aLine()}\n`)),
          end: () => endSession(o, session),
        };
      },
    },
  ],
  "sign-in-link": [
    {
      name: "a link that an owner made",
      once: true,
      make: async (o) => {
        const { id } = await someone(o);
        const made = ok(
          api(o.srv, "/api/invites", {
            method: "POST",
            session: o.owner.rawSessionId,
            body: { userId: id },
          }),
        );
        return link(o, await linkOf(made));
      },
    },
    {
      name: "a link from the host",
      once: true,
      make: async (o) => link(o, await adminLink((await someone(o)).name)),
    },
  ],
  "link-for-another": [
    {
      name: "a link that Anna made for Morgan",
      once: true,
      byOwner: true,
      make: async (o) =>
        link(
          o,
          await linkOf(
            ok(asAnna(o, "POST", "/api/invites", { userId: idOf("Morgan") })),
          ),
        ),
    },
  ],
  "device-link": [
    {
      name: "a link for one more device",
      once: true,
      make: async (o) =>
        link(o, await linkOf(ok(asAnna(o, "POST", "/api/invites/self")))),
    },
  ],
  "confirm-link": [
    {
      name: "the link in the mail to a new address",
      once: true,
      make: async (o) => {
        const name = `Member${++o.members}`;
        o.sessions[name] = (await o.srv.seedMember(name)).rawSessionId;
        const email = `${name.toLowerCase()}@example.com`;
        await o.trigger.admit?.(o, name);
        await setEmail(o.srv, o.owner, name, email);
        return link(o, tokenOf(mailsTo(email, "confirm")[0]));
      },
    },
  ],
  "email-code": [
    {
      name: "the code in a sign-in mail",
      once: true,
      make: async (o) => {
        const { name, email } = await someone(o);
        const pending = pendingOf(await wallAndWait(o.srv, email));
        const code = mailsTo(email, "signIn")[0].vars.code!;
        return {
          locked: "request",
          use: async () => {
            const res = await postCode(o.srv, code, pending);
            await res.arrayBuffer();
            const b = new Browser(o.srv);
            b.keep(res);
            return b.user() ? "open" : res.status;
          },
          end: () => endEmail(o, name),
        };
      },
    },
  ],
  "sign-in-email": [
    {
      name: "a member's address",
      clock: true,
      make: async (o) => {
        const { name, email } = await someone(o);
        const mails = () => mailsTo(email, "signIn").length;
        return {
          locked: "request",
          use: async () => {
            const before = mails();
            // An address gets one mail a minute.
            later(1.1);
            const res = await wallAndWait(o.srv, email);
            return mails() > before ? "open" : [res.status, "no mail"];
          },
          again: () => putMail(o.srv, o.owner),
          end: () => endEmail(o, name),
        };
      },
    },
  ],
  "company-account": [
    {
      name: "Carla's account",
      make: async (o) => {
        const { rawSessionId } = o.owner;
        if (!(await account(o.srv, rawSessionId, "Carla")).connected)
          await connect(o.srv, await anotherSession("Carla"), "Carla", o.p);
        return {
          locked: "request",
          use: async () => {
            const b = new Browser(o.srv);
            const res = await b.get("/auth/company?next=%2F");
            if (res.status !== 303) return res.status;
            await b.get(b.back(o.p, res.headers.get("location")));
            return b.user() === "Carla" ? "open" : "not signed in";
          },
          // The secret, a test sign-in, and the switch.
          again: () => goLive(o.srv, o.owner, o.p),
          end: () => byOwner(o, "DELETE", "/api/users/Carla/company-account"),
        };
      },
    },
  ],
  "setup-key": "an office with an owner has none: setup-key.test.ts",
  "api-token": [
    {
      name: "a member's token",
      make: async (o) => {
        const it = await apiToken(o);
        const { task, owners } = ofRoomA(o);
        return {
          ...device(it),
          beyond: [
            { what: "a task of room A", use: () => get(o, it.token, task) },
            {
              what: "an owner's page",
              at: "role-cut",
              use: () => get(o, it.token, owners),
            },
          ],
          end: () => button(o, `/api/me/api-tokens/${it.id}`),
        };
      },
    },
  ],
  "agent-token": [
    {
      name: "the token of an agent",
      make: async (o) => {
        const { id } = o.agent;
        const token = getAgentTokenRaw(id);
        const { task, owners } = ofRoomA(o);
        return {
          ...bearer(o, "/api/tasks", token),
          beyond: [
            { what: "a task of room A", use: () => get(o, token, task) },
            {
              // The trigger made it a privileged one.
              what: "an owner's page",
              at: "role-cut",
              use: () => get(o, token, owners),
            },
          ],
          current: () => get(o, getAgentTokenRaw(id), "/api/tasks"),
          owner: managerOf(o, id),
          end: () => button(o, `/api/agents/${id}`),
        };
      },
    },
  ],
  "run-token": [
    {
      name: "the token of a run that goes on",
      make: async (o) => {
        const job = schedule(o, o.anna, `${aLine()} ${GOES_ON}`);
        const { id } = managers.cronjobManager.runCronjobNow(job.id, "Anna")!;
        await until(() => getRunTokenRaw(job.id, id) !== null);
        const token = getRunTokenRaw(job.id, id);
        return {
          ...bearer(o, "/api/tasks", token),
          beyond: [
            {
              what: "an agent of room A",
              use: () => get(o, token, ofRoomA(o).agent),
            },
          ],
          end: () => button(o, `/api/cronjobs/${job.id}`),
        };
      },
    },
  ],
  "app-token": APPS_BY.map((by) => ({
    name: `the token of an app by ${by}`,
    make: async (o) => {
      const name = await anApp(o, by);
      const token = o.srv.appSupervisor.tokenFiles.get(name) ?? null;
      const { agent } = ofRoomA(o);
      return {
        ...bearer(o, "/api/app/asks", token),
        ...ofApp(o, name, by),
        // Only its agent brings it into a room.
        ...(by === "a live agent"
          ? {
              beyond: [
                { what: "an agent of room A", use: () => get(o, token, agent) },
              ],
            }
          : {}),
      };
    },
  })),
  app: APPS_BY.map((by) => ({
    name: `an app by ${by}`,
    make: async (o) => {
      const name = await anApp(o, by);
      return {
        locked: "at rest",
        ...ofApp(o, name, by),
        use: async () => appState(o, name),
        again: () => startApp(o, name),
      };
    },
  })),
  "public-app": APPS_BY.map((by) => ({
    name: `a public app by ${by}`,
    make: async (o) => {
      const name = await anApp(o, by);
      appRegistry.update(name, { public: true, isolated: true });
      const { port, hostLabel } = appRegistry.get(name)!;
      const app = Bun.serve({
        port,
        hostname: "127.0.0.1",
        fetch: () =>
          new Response("the app", { headers: TEST_APP_RESPONSE_HEADERS }),
      });
      undo.push(() => void app.stop(true));
      return {
        locked: "at rest",
        ...ofApp(o, name, by),
        // The process above runs also when the office turned the app off.
        use: async () => {
          const state = appState(o, name);
          if (state !== "open") return state;
          anySandbox(o.srv);
          _testResetStrangerLimits();
          const { status, body } = await raw(o.srv.port, {
            host: `${hostLabel}.${new URL(ORIGIN).host}`,
            headers: NAVIGATION_HEADERS,
          });
          return body === "the app" ? "open" : status;
        },
        again: async () => {
          if (appRegistry.get(name)) await startApp(o, name);
        },
        andThenNot: true,
      };
    },
  })),
  pairing: [
    {
      name: "a paired browser",
      make: async (o) => ({
        ...device(await pairing(o, EXTENSION)),
        end: () => button(o, "/api/me/browser"),
      }),
    },
    {
      name: "a paired computer",
      make: async (o) => ({
        ...device(await pairing(o, COMPUTER)),
        end: async () => {
          const { computers } = await button(o, "/api/me/computer", "GET");
          for (const { id } of computers as { id: string }[])
            await button(o, `/api/me/computer/computers/${id}`);
        },
      }),
    },
  ],
  "pairing-code": [
    {
      name: "the pairing code of a browser",
      once: true,
      make: async (o) => device(await pairingCode(o, EXTENSION)),
    },
    {
      name: "the pairing code of a computer",
      once: true,
      make: async (o) => device(await pairingCode(o, COMPUTER)),
    },
  ],
  // An office has one move at a time.
  "move-code": [
    {
      name: "a move code, or the new office that paired with it",
      byOwner: true,
      make: async (o) => ({
        ...device(await o.moveBy(now(o), o.sessions.Anna)),
        end: () => button(o, "/api/office/move"),
      }),
    },
  ],
  schedule: [
    {
      name: "a schedule of a member's",
      clock: true,
      make: (o) => aSchedule(o),
    },
    {
      name: "a schedule that their agent made",
      clock: true,
      make: (o) => aSchedule(o, o.agent.id),
    },
  ],
  "scheduled-message": [
    {
      name: "a message for later",
      once: true,
      clock: true,
      make: async (o) => {
        const text = aLine();
        const deliverAt = Date.now() + ((o.trigger.lasts ?? 0) + 10) * 60_000;
        const r = managers.scheduledMessageManager.schedule({
          senderAgentId: o.agent.id,
          receiverAgentId: o.other.id,
          text,
          deliverAt,
        });
        if (!r.ok) throw new Error("the message was not taken");
        const waiting = `/api/agents/${o.agent.id}/scheduled-messages`;
        const { id } = managers.scheduledMessageManager
          .listBySender(o.agent.id)
          .find((one) => one.text === text)!;
        return {
          end: () => button(o, `${waiting}/${id}`),
          ...work(lines(o, text), async () => {
            later(Math.max(0, deliverAt - Date.now()) / 60_000 + 0.1);
            // A day without a check is a hold.
            if (o.trigger.company) await companyCheckTurn();
            managers.scheduledMessageManager.tick();
          }),
          owner: managerOf(o, o.agent.id),
        };
      },
    },
  ],
  webhook: [
    { name: "a webhook of a member's", make: (o) => aWebhook(o) },
    {
      name: "a webhook that their agent made",
      make: (o) => aWebhook(o, getAgentTokenRaw(o.agent.id)!),
    },
  ],
  "chat-bridge": [
    {
      name: "a Telegram bot",
      make: async (o) => {
        theBot(o);
        return {
          // It asks Telegram for the next messages.
          ...work(
            () => o.bot!.polls(),
            async () => o.bot!.say("to nobody", { from: "another group" }),
          ),
          end: () => button(o, "/api/telegram"),
        };
      },
    },
    {
      name: "a Gmail sign-in",
      make: async (o) => {
        // The end of one sign-in ends every sign-in of its Google project.
        const key = o.google.client({ project: `${++o.members}` });
        const begun = managers.gmailSupervisor.signIn(o.anna, {
          clientId: key.id,
          clientSecret: key.secret,
          keyType: "desktop",
        });
        if (!begun.ok) throw new Error(begun.error);
        const back = o.google.consent(begun.res.url);
        const done = await managers.gmailSupervisor.finish(o.anna, back);
        expect(done.ok).toBe(true);
        // The office asks Google for the labels of the mailbox.
        return {
          use: async () =>
            (await managers.gmailSupervisor.labels(o.anna)).length > 0
              ? "open"
              : "no mailbox",
          end: () => button(o, "/api/gmail"),
        };
      },
    },
    {
      ...kept(
        "the token of a Discord bot",
        (o) =>
          writeBots(STATE_ROOT, o.anna, [
            { id: "1100000000000000001", name: "Bot", token: "t", addedAt: 1 },
          ]),
        (o) => readBots(STATE_ROOT, o.anna).length > 0,
      ),
      noBoot: true,
      noButton:
        "It needs the bot's connection: routes-action-asks-messaging-remove.test.ts.",
    },
    {
      ...kept(
        "a WhatsApp link",
        (o) =>
          writeLink(STATE_ROOT, o.anna, { phone: "447700900123", linkedAt: 1 }),
        (o) => readLink(STATE_ROOT, o.anna) !== null,
        (o) => button(o, "/api/whatsapp"),
      ),
      noBoot: true,
    },
  ],
  "chat-route": [
    {
      name: "a Telegram group to an agent",
      make: async (o) => {
        const bot = theBot(o);
        const { telegramRoutes } = managers;
        for (const { id } of telegramRoutes.rows(o.anna))
          telegramRoutes.remove(o.anna, id);
        const made = telegramRoutes.create(o.anna, {
          chat: bot.chat,
          name: "Family",
          agentId: o.agent.id,
          replyMode: "ask",
        });
        expect(made.ok).toBe(true);
        const text = aLine();
        return {
          ...work(lines(o, text), async () => bot.say(text)),
          end: () => button(o, "/api/telegram"),
        };
      },
    },
  ],
  push: [
    {
      name: "a message to a phone",
      make: async (o) => {
        await aPushDevice(o);
        return {
          ...work(
            () => o.sent.push,
            async () => aMessage(o, "hello"),
          ),
          end: () => noPushDevices(o),
        };
      },
    },
    ...pagesOf("a phone", (o) => () => o.sent.push, aPushDevice, noPushDevices),
  ],
  "page-webhook": pagesOf(
    "Discord",
    (o) => () => o.sent.page,
    async (o) => setPageAddress(o),
    noPageAddress,
  ),
  variable: [
    {
      name: "a member's variable",
      make: async (o) => {
        const name = `VAR_${++o.members}`;
        const path = `/api/users/Anna/env/${name}`;
        const { status } = await asAnna(o, "PUT", path, { value: "a-value" });
        expect(status).toBe(204);
        return {
          use: async () =>
            readManagedUserEnv(o.anna)?.[name] === "a-value"
              ? "open"
              : "not there",
          end: () => button(o, path),
        };
      },
    },
  ],
  secret: [
    {
      // With no session of theirs: a member who is gone has none.
      name: "a member's secret, as the secret proxy reads it",
      make: async (o) => {
        const name = await aSecret(o);
        const scope = { kind: "user", userId: o.anna } as const;
        return {
          use: async () =>
            createSecretStore(STATE_ROOT)
              .readForProxy(scope)
              .some((secret) => secret.name === name)
              ? "open"
              : "not there",
          end: () => button(o, `/api/users/Anna/secrets/${name}`),
        };
      },
    },
  ],
  "mcp-sign-in":
    "its refresh token is a secret of the store: mcp-oauth.test.ts",
  "engine-sign-in": [
    signInFile("a member's own Claude sign-in", (o) =>
      join(personalProviderHome(o.anna, "claude"), ".credentials.json"),
    ),
    signInFile("a member's own Codex sign-in", (o) =>
      join(personalProviderHome(o.anna, "codex"), "auth.json"),
    ),
    apiKey("claude"),
    apiKey("codex"),
    kept(
      "a member's own cloud for Claude",
      (o) =>
        saveClaudeCloudEntry(
          { userId: o.anna },
          {
            cloud: "bedrock",
            region: "us-east-1",
            credential: { kind: "machine" },
          },
        ),
      (o) => readClaudeCloudEntry({ userId: o.anna }) !== null,
      (o) => endEngine(o, "claude/cloud"),
    ),
  ],
  "opencode-sign-in": [
    {
      name: "a sign-in in OpenCode's database",
      make: async (o) => {
        // Anna's own profile. A new one after that has another folder.
        const own = openCodeDatabasePath(
          openCodeProfilePaths(profileKeyForOwner(o.anna)).profileDir,
          "v2",
        );
        const path = closedSignInsDb(
          existsSync(own)
            ? join(
                STATE_ROOT,
                `opencode/profiles/profile-${++o.members}/data/opencode/opencode-v2.db`,
              )
            : own,
        );
        return {
          use: async () => {
            // The conversation stays: a database that is gone is no pass.
            const { signIns, ...rest } = contentOf(path);
            expect({ ...rest, signIns: 0 }).toEqual(conversation("hello"));
            return signIns > 0 ? "open" : "no sign-in";
          },
        };
      },
    },
  ],
  "os-user": "root makes it: the member rig",
};

// ---- The events ----

export interface Trigger {
  name: string;
  event: AccessEvent;
  // The event is undone when `fire` ends.
  undone: boolean;
  // Which of the two halves of a move this office has.
  moveBy: typeof moveCode;
  // Anna's role; without it she is an owner too.
  anna?: "owner" | "member";
  // Anna has a company account, and signs in only with it.
  company?: true;
  // Gives a new member the rights that the event cuts.
  admit?(o: Office, name: string): Promise<unknown>;
  // It fires once for each of these parts of the makers. Without it, once for
  // all. What moves the clock goes alone: a code of the same round would run out.
  rounds?: Round[];
  // Minutes that the event takes, for work that must be due after it.
  lasts?: number;
  // Fires it, and undoes it when it is undone. `tryNow` between the two: while
  // the office is shut (see Thing.locked), while the members are removed, or
  // while a right is cut.
  fire(
    o: Office,
    tryNow: (at: Between) => Promise<void>,
    things: readonly Entry[],
  ): Promise<void>;
}
export interface Round {
  has(maker: Maker, kind: AccessKind): boolean;
  // Before its things are made.
  ready?(o: Office): Promise<void>;
}
type Between = "request" | "at rest" | "removed" | "cut";
export const BY_CLOCK: Round[] = [
  { has: (maker) => !maker.clock },
  { has: (maker) => !!maker.clock },
];

// Everybody but Morgan.
export const members = () =>
  listUsers()
    .map(({ id, name }) => ({ id, name }))
    .filter(({ name }) => name !== "Morgan");

// What a scope takes of `from`, a folder in `root`, as a folder of its own.
export function takenBy(scope: MoveScope, root: string, from = ""): string {
  const base = mkdtempSync(join(tmpdir(), "office-taken-"));
  undo.push(() => rmSync(base, { recursive: true, force: true }));
  const out = join(base, basename(root));
  const visit = (at: string) => {
    mkdirSync(join(out, at), { recursive: true });
    for (const d of readdirSync(join(root, at), { withFileTypes: true })) {
      const rel = at ? `${at}/${d.name}` : d.name;
      const kind = d.isDirectory() ? "dir" : d.isFile() ? "file" : "other";
      if (!moveScope(scope, rel, kind).in) continue;
      if (kind === "dir") visit(rel);
      else writeFileSync(join(out, rel), readFileSync(join(root, rel)));
    }
  };
  visit(from);
  return join(out, from);
}

// ---- The table against the office ----

export const fateOf = (kind: AccessKind, event: AccessEvent): Fate => {
  const fate: Fate = ACCESS_ENDS[kind][event];
  return fate.is === "endsWith" ? fateOf(fate.kind, event) : fate;
};
type Seen = "works" | "refused" | "not tried";
interface Row {
  before: Seen;
  between: Seen;
  after: Seen;
  // After what an owner does first (Thing.again).
  afterStep: Seen;
  // The credential from before the event, when it passed with a new one.
  oldOne: Seen;
  aNewOne: Seen;
  // Whose it is, where something passes on.
  ownerBetween: string | null;
  ownerAfter: string | null;
}
const NOTHING: Row = {
  before: "not tried",
  between: "not tried",
  after: "not tried",
  afterStep: "not tried",
  oldOne: "not tried",
  aNewOne: "not tried",
  ownerBetween: null,
  ownerAfter: null,
};
// A thing with its row, or one of its uses that need more (Thing.beyond).
interface Entry {
  kind: AccessKind;
  name: string;
  maker: Maker;
  it: Thing;
  row: Row;
  fate: Fate;
  // The box speaks of a new owner, also for what stays (Fate `madeBy`).
  owned: boolean;
  isBeyond: boolean;
  once?: Maker["once"];
}
const passes = (fate: Fate) => fate.is === "passesOn";
// Whether it works with the event, or after its undo, before any step.
function works(fate: Fate, it: Thing, undone: boolean): "works" | "refused" {
  const yes =
    fate.is === "passesOn"
      ? fate.runs === "yes" ||
        (fate.runs === "with a live agent" && !it.noLiveAgent)
      : !("needs" in fate) &&
        (fate.is === "stays" ||
          fate.is === "narrows" ||
          (fate.is === "held" && undone));
  return yes ? "works" : "refused";
}
const line = ({ kind, name }: Entry, row: Row) =>
  [
    kind,
    name,
    ...Object.entries(row).map(([when, seen]) => `${when}: ${seen}`),
  ].join(" | ");

// The members do not come back, so nobody can make a new one of theirs.
const staysAway = ({ event, undone }: Trigger) =>
  event === "member-removed" && !undone;
// The office boots again. A bridge that is only a file would call its service,
// as at the end of a pause.
const BOOTS: AccessEvent[] = [
  "office-locked",
  "backup-restored",
  "office-copied",
  "office-moved",
];

// Makes each kind of access, fires the event and compares what each try shows
// with the table.
export async function theTableIsTrue(trigger: Trigger): Promise<void> {
  const o = await everyOffice(trigger);
  const { event } = trigger;
  const said: string[] = [];
  const waiting: (() => void)[] = [];
  const lookNow = async () => {
    if (waiting.length === 0) return;
    await Bun.sleep(WAIT_MS.refused);
    for (const one of waiting.splice(0)) one();
  };
  // Writes what the try shows into the row, at once or at the next lookNow().
  const see = async (
    name: string,
    use: () => Promise<unknown>,
    expected: keyof typeof WAIT_MS,
    row: Row,
    at: "before" | "between" | "after" | "afterStep" | "oldOne" | "aNewOne",
  ) => {
    // Two things can show in one count.
    if (expected === "works") await lookNow();
    must = expected;
    const put = (what: unknown) => {
      said.push(`${name}, ${at}: ${JSON.stringify(what)}`);
      row[at] = what === "open" ? "works" : "refused";
    };
    const what = await use();
    if (what instanceof LookLater) waiting.push(() => put(what.look()));
    else put(what);
  };
  const makers = (Object.entries(MAKERS) as [AccessKind, Maker[] | string][])
    .flatMap(([kind, of]) =>
      typeof of === "string" ? [] : of.map((maker) => ({ kind, maker })),
    )
    .filter(
      ({ kind, maker }) =>
        fateOf(kind, event).is !== "notApplicable" &&
        !(maker.byOwner && trigger.anna === "member") &&
        !(
          maker.noBoot &&
          (BOOTS.includes(event) || fateOf(kind, event).is === "held")
        ) &&
        !(maker.noButton && event === "ended-by-hand"),
    )
    .sort((a, b) => Number(!!b.maker.clock) - Number(!!a.maker.clock));
  const got: string[] = [];
  const want: string[] = [];
  const unnamed: string[] = [];
  // A box that narrows has a use that needs what was cut.
  const narrowed = new Set<AccessKind>();
  const more = new Set<AccessKind>();

  const rounds: Round[] = trigger.rounds ?? [{ has: () => true }];
  for (const round of rounds) {
    await round.ready?.(o);
    const things: Entry[] = [];
    let madeAt = 0;
    for (const { kind, maker } of makers) {
      if (!round.has(maker, kind)) continue;
      const first = await maker.make(o);
      const row = { ...NOTHING };
      await see(maker.name, first.use, "works", row, "before");
      const box = fateOf(kind, event);
      const extra = (first.beyond ?? []).filter(
        ({ at }) =>
          (box.is === "narrows" || box.is === "stays") && (!at || at === event),
      );
      const extraRows = extra.map(() => ({ ...NOTHING }));
      for (const [i, { what, use }] of extra.entries())
        await see(
          `${maker.name}: ${what}`,
          use,
          "works",
          extraRows[i],
          "before",
        );
      if (!maker.clock) madeAt ||= Date.now();
      const it = maker.once ? await maker.make(o) : first;
      // What did not pass on stays the member's.
      const fate: Fate =
        box.is === "passesOn" && box.madeBy && !it.byAgent
          ? { is: "stays", why: "The agent did not make it." }
          : box;
      const owned = passes(box);
      const { name } = maker;
      const entry = { kind, maker, owned };
      things.push({
        ...entry,
        name,
        it,
        row,
        fate,
        isBeyond: false,
        once: maker.once,
      });
      extra.forEach(({ what }, i) => {
        const { use, once } = it.beyond!.find((one) => one.what === what)!;
        things.push({
          ...entry,
          name: `${name}: ${what}`,
          it: { use },
          row: extraRows[i],
          fate: box.is === "narrows" ? { is: "held" } : box,
          isBeyond: true,
          once: once ? "any try" : maker.once,
        });
      });
    }

    // Whatever holds one of these is a store that the table knows.
    unnamed.push(...unnamedState(STATE_ROOT));

    // What passed on is tried as its owner has it now.
    const useOf = ({ fate, it }: Entry) =>
      (passes(fate) && it.current) || it.use;
    const ownerOf = ({ owned, isBeyond, it }: Entry) =>
      owned && !isBeyond ? (it.owner?.() ?? "nobody") : null;
    const triedAt = (at: Between, { it, maker }: Entry) =>
      at === "cut" || (at === "removed" ? !maker.clock : it.locked === at);
    // What rests on the disk is not opened by anybody while the office is shut.
    const mustBetween = (at: Between, { fate, it }: Entry) =>
      at === "removed" || at === "cut" ? works(fate, it, false) : "refused";
    const tried = new Set<Between>();
    const betweenOf = (t: Entry) => [...tried].filter((at) => triedAt(at, t));
    // A try between the two used it up.
    const isSpent = (t: Entry) => {
      const [at] = betweenOf(t);
      if (!at || !t.once) return false;
      return t.once === "any try" || mustBetween(at, t) === "works";
    };
    await trigger.fire(
      o,
      async (at) => {
        tried.add(at);
        for (const t of things) {
          if (at === "removed" || at === "cut") t.row.ownerBetween = ownerOf(t);
          if (!triedAt(at, t)) continue;
          await see(t.name, useOf(t), mustBetween(at, t), t.row, "between");
        }
        await lookNow();
      },
      things,
    );
    things.sort((a, b) => Number(!!a.maker.clock) - Number(!!b.maker.clock));
    // A round of its own for the clock has no codes.
    const hasCodes = !trigger.rounds || !things.some((t) => t.maker.clock);
    for (const t of things) {
      if (hasCodes && !t.maker.clock)
        expect(Date.now() - madeAt).toBeLessThan(5 * 60_000);
      t.row.ownerAfter = ownerOf(t);
      if (isSpent(t)) continue;
      const expected = works(t.fate, t.it, trigger.undone);
      await see(t.name, useOf(t), expected, t.row, "after");
    }
    await lookNow();
    // The owner's steps come first: a new link needs the mail account too.
    const needsStep = ({ fate, it, row }: Entry) =>
      "needs" in fate ||
      (passes(fate) && row.after === "refused") ||
      (fate.is === "gone" && !!it.andThenNot);
    for (const t of things) if (needsStep(t)) await t.it.again?.();
    for (const t of things) {
      const { fate, row, name } = t;
      const gone = fate.is === "gone";
      if (needsStep(t))
        await see(name, useOf(t), gone ? "refused" : "works", row, "afterStep");
      if ("fresh" in fate) await see(name, t.it.use, "refused", row, "oldOne");
      if (gone && !staysAway(trigger))
        await see(name, (await t.maker.make(o)).use, "works", row, "aNewOne");
    }
    await lookNow();

    for (const t of things) {
      const { fate, it, owned, isBeyond } = t;
      const passed = passes(fate);
      const [at] = betweenOf(t);
      const after = works(fate, it, trigger.undone);
      const gone = fate.is === "gone";
      const ownedBetween =
        owned && !isBeyond && (tried.has("removed") || tried.has("cut"));
      const row: Row = {
        before: "works",
        between: at ? mustBetween(at, t) : "not tried",
        after: isSpent(t) ? "not tried" : after,
        afterStep:
          "needs" in fate || (passed && after === "refused")
            ? "works"
            : gone && it.andThenNot
              ? "refused"
              : "not tried",
        oldOne: "fresh" in fate ? "refused" : "not tried",
        aNewOne: gone && !staysAway(trigger) ? "works" : "not tried",
        ownerBetween: !ownedBetween ? null : passed ? "Morgan" : "Anna",
        ownerAfter:
          !owned || isBeyond
            ? null
            : passed && !trigger.undone
              ? "Morgan"
              : "Anna",
      };
      want.push(line(t, row));
      got.push(line(t, t.row));
      if (fate.is === "narrows" && !isBeyond) narrowed.add(t.kind);
      if (isBeyond) more.add(t.kind);
    }
  }
  if (!Bun.deepEquals(got, want)) console.log(said.join("\n"));
  expect(got).toEqual(want);
  expect([...unnamed, ...unnamedState(STATE_ROOT)]).toEqual([]);
  expect([...narrowed].filter((kind) => !more.has(kind))).toEqual([]);
}
