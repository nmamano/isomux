// What ends a way into the office, for the whole table of server/access-ends.ts.
//
// One office per trigger holds every kind of access at once, each made through
// the office's own routes. Each one works; then one event comes, and each is
// tried again. ACCESS_ENDS says what must be true, and nothing here says it a
// second time: a kind without a maker fails the type check, and a box that is
// wrong shows as its row. A member's event comes to every member but the owner
// Morgan, who is the heir. A new one of each kind that is gone must work, so a
// refusal is never that of a try that no longer fits the office. Zero LLM.

import { afterEach, beforeAll, expect, it, spyOn } from "bun:test";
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
import { appRegistry } from "../app-registry.ts";
import {
  openCodeDatabasePath,
  openCodeProfilePaths,
} from "../backends/opencode/profile-paths.ts";
import {
  readClaudeCloudEntry,
  saveClaudeCloudEntry,
} from "../claude-cloud-entries.ts";
import { STATE_ROOT } from "../config.ts";
import { readBots, writeBots } from "../discord/store.ts";
import * as googleApi from "../gmail/google.ts";
import { getAgentTokenRaw, getRunTokenRaw } from "../identity/tokens.ts";
import { lockdownApps } from "../lockdown-apps.ts";
import { BACKUP_EXCLUSIONS } from "../backup-exclusions.ts";
import {
  QUARANTINED_FILES,
  unlockStateMarker,
  writeStateMarker,
} from "../lockdown.ts";
import { MOVE_STATE_FILE } from "../office-move.ts";
import { pauseCopiedOffice } from "../office-copy-pause.ts";
import { createCopyScope } from "../office-copy-scope.ts";
import { collectCopySetup } from "../office-copy-setup.ts";
import { moveScope } from "../office-move-scope.ts";
import { applyLockEffects } from "../locked-office.ts";
import * as managers from "../office-managers.ts";
import { lockStopStep } from "../office-lockdown-route.ts";
import { profileKeyForOwner } from "../opencode-profile-keys.ts";
import {
  readProviderApiKey,
  saveProviderApiKey,
} from "../provider-api-keys.ts";
import { personalProviderHome } from "../provider-homes.ts";
import { endSignInsOfRestoredCopy } from "../restored-copy.ts";
import { createSecretStore } from "../secret-store.ts";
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
import { grantMemberAppRoom } from "./app-host-test-kit.ts";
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
import { createFakeAppSupervisor } from "./fake-app-supervisor.ts";
import { FakeGoogle } from "./gmail-fake-api.ts";
import type { TestServer } from "./harness.ts";
import { move, moveCode, pairedMove } from "./office-move-calls.ts";
import {
  closedSignInsDb,
  contentOf,
  conversation,
} from "./opencode-sign-ins-db.ts";
import {
  backupCopy,
  restoreFromCopy,
  type BackupCopy,
} from "./restored-copy-fixture.ts";
import { STATE_ENTRIES, unnamedState } from "./state-census.ts";
import { browserDevice } from "./web-push-receiver.ts";

// A turn with this text does not end by itself.
const GOES_ON = "it-goes-on";
let copy: BackupCopy | null = null;
const undo: (() => void)[] = [];
beforeAll(warmUp, 30_000);
afterEach(async () => {
  for (const one of undo.splice(0).reverse()) one();
  await stopTheApp();
  await resetCompanyFixture();
  copy?.remove();
  copy = null;
});

// ---- The office ----

// Anna has an agent, Carla signs in with a company account, and each member with
// an address is made with it. After an event `srv` and `sessions` are the new
// ones.
async function everyOffice({ moveBy, anna: role = "owner" }: Trigger) {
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
  const made = await connectedOffice(["Carla"], newProvider(), {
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
  });
  const { srv } = made;
  made.sessions.Anna = (await srv.seedMember("Anna")).rawSessionId;
  if (role === "member") grantMemberAppRoom(srv, "Anna");
  else
    await ok(
      api(srv, "/api/users/Anna", {
        method: "PATCH",
        session: made.owner.rawSessionId,
        // An owner has no list of rooms.
        body: { role, allowedRooms: [] },
      }),
    );
  const anna = idOf("Anna");
  return {
    ...made,
    sent,
    turns,
    google,
    anna,
    agent: await spawnFor(srv, "Helper", anna),
    other: await spawnFor(srv, "Other", idOf("Morgan")),
    socketPath,
    tick: scheduleTimer(),
    members: 0,
    moveBy,
  };
}
type Office = Awaited<ReturnType<typeof everyOffice>>;

async function spawnFor(
  srv: TestServer,
  name: string,
  userId: string,
): Promise<AgentInfo> {
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    // A schedule that it makes has at most its rights.
    "bypassPermissions",
    undefined,
    undefined,
    srv.agentManager.getRooms()[0].id,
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
async function comesBack(
  o: Office,
  next: Parameters<TestServer["restart"]>[0] = {},
): Promise<void> {
  o.srv = fx.server = await o.srv.restart(next);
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
  // What an owner does before it works again: Fate `needs`, or what passed to
  // the heir and is off.
  again?(): Promise<void>;
  // For what can pass to the heir: whose it is now, and a use of it with the
  // credential that the office has for it now.
  owner?(): string | null | undefined;
  current?(): Promise<unknown>;
  // An app that no live agent made.
  noLiveAgent?: true;
}
interface Maker {
  name: string;
  // One use spends it.
  once?: true;
  // Its use moves the clock, so it is made first and tried last: a code that
  // ran out would pass for one that the event ended.
  clock?: true;
  // Only an owner can make one.
  byOwner?: true;
  // The files that a member's connection leaves. No boot may follow: it would
  // call the real service.
  noBoot?: true;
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
const link = (o: Office, token: string): Thing =>
  request(async () => {
    const res = await o.srv.http(`/i/${token}`);
    await res.arrayBuffer();
    return res.status;
  });
const linkOf = async (r: Promise<Record<string, unknown>>) =>
  officePath(String((await r).url))!.slice("/i/".length);
// Work of the office, that shows in a count: in under 0.1 s, when it comes. A try
// that must work waits longer for a busy machine; one that must be refused
// waits all of its time.
const WAIT_MS = { works: 1_000, refused: 300 };
let waitMs = WAIT_MS.works;
const work = (count: () => number, once: () => Promise<unknown>): Thing => ({
  use: async () => {
    const before = count();
    const said = await once();
    const end = performance.now() + waitMs;
    while (count() === before && performance.now() < end) await Bun.sleep(5);
    return count() > before ? "open" : (said ?? "nothing came");
  },
});
const lines = (o: Office, text: string) => () =>
  o.turns.filter((t) => t.includes(text)).length;
let nextLine = 0;
const aLine = () => `line-${++nextLine}-of-it`;
// A member of their own with a confirmed address.
const someone = async (o: Office) => {
  const name = `Member${++o.members}`;
  const email = `${name.toLowerCase()}@example.com`;
  const made = await confirmedMember(o.srv, o.owner, name, email);
  o.sessions[name] = made.session;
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
  ok(
    api(o.srv, path, { method: "PATCH", session: o.owner.rawSessionId, body }),
  );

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
const appOwner = (name: string) => () => appRegistry.get(name)?.username;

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
  return {
    ...work(lines(o, text), async () => {
      // The slot before it can have come with that of another schedule.
      await until(() => runs().every((run) => run.status !== "running"));
      nextSlot(id, o.tick);
    }),
    owner: () =>
      managers.cronjobManager.listCronjobs().find((job) => job.id === id)
        ?.username,
    again: async () => void (await patch(o, `/api/cronjobs/${id}`, ON)),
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
    use: () => delivery(),
    current: () => delivery(webhookRegistry.readSecret(id)!),
    owner: () => webhookRegistry.get(id)?.username,
    again: async () => void (await patch(o, `/api/webhooks/${id}`, ON)),
  };
}

// Anna's pages go to a Discord address; `agentId` pages her.
const setPageAddress = (o: Office) =>
  void managers.pagerSettings.update(o.anna, {
    webhookUrl: `https://discord.com/api/webhooks/${"1".repeat(18)}/token`,
    repeatMinutes: null,
  });
async function page(o: Office, agentId: string): Promise<void> {
  // Past the space between two sends.
  later(0.1);
  await ok(
    asAgent(
      o,
      getAgentTokenRaw(agentId)!,
      "POST",
      `/api/agents/${agentId}/asks`,
      { text: "Now?", page: true },
    ),
  );
}

// A value that the office keeps for a member in a file of its own.
const kept = (
  name: string,
  save: (o: Office) => void,
  there: (o: Office) => boolean,
): Maker => ({
  name,
  make: async (o) => {
    save(o);
    return { use: async () => (there(o) ? "open" : "not there") };
  },
});
const apiKey = (engine: "claude" | "codex"): Maker =>
  kept(
    `a member's own API key for ${engine}`,
    (o) => saveProviderApiKey(engine, { userId: o.anna }, "sk-test-key"),
    (o) => readProviderApiKey(engine, { userId: o.anna }) === "sk-test-key",
  );
// The file that an engine's own program writes at a sign-in.
const signInFile = (name: string, file: (o: Office) => string): Maker => ({
  name,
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
        const session = await anotherSession("Anna");
        return request(
          async () => (await api(o.srv, "/api/sessions", { session })).status,
        );
      },
    },
  ],
  "app-session": [
    {
      name: "a browser at an app",
      make: async (o) => device(await appSession(o)),
    },
  ],
  "live-socket": [
    {
      name: "an open page",
      make: async (o) => {
        const { raw } = await o.srv.connectWs(await anotherSession("Anna"));
        return {
          locked: "request",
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
        await ok(
          api(o.srv, "/api/me/push-phone", {
            method: "POST",
            session: await anotherSession("Anna"),
            body: {
              secretHash: createHash("sha256")
                .update(secret)
                .digest("base64url"),
            },
          }),
        );
        return request(async () => {
          const res = await o.srv.http("/phone-news", {
            method: "POST",
            headers: { Authorization: `Bearer ${secret}` },
            body: JSON.stringify({ have: [] }),
          });
          await res.arrayBuffer();
          return res.status;
        });
      },
    },
  ],
  terminal: "its frames come over the socket of an open page",
  "editor-watch": "its frames come over the socket of an open page",
  "sign-in-link": [
    {
      name: "a link that an owner made",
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
      name: "a link that Anna made for the owner",
      byOwner: true,
      make: async (o) =>
        link(
          o,
          await linkOf(
            ok(asAnna(o, "POST", "/api/invites", { userId: idOf("Morgan") })),
          ),
        ),
    },
    {
      name: "a link from the host",
      make: async (o) => link(o, await adminLink((await someone(o)).name)),
    },
  ],
  "device-link": [
    {
      name: "a link for one more device",
      make: async (o) =>
        link(o, await linkOf(ok(asAnna(o, "POST", "/api/invites/self")))),
    },
  ],
  "confirm-link": [
    {
      name: "the link in the mail to a new address",
      make: async (o) => {
        const name = `Member${++o.members}`;
        o.sessions[name] = (await o.srv.seedMember(name)).rawSessionId;
        const email = `${name.toLowerCase()}@example.com`;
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
        const { email } = await someone(o);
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
        };
      },
    },
  ],
  "sign-in-email": [
    {
      name: "a member's address",
      clock: true,
      make: async (o) => {
        const { email } = await someone(o);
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
        };
      },
    },
  ],
  "setup-key": "an office with an owner has none: setup-key.test.ts",
  "api-token": [
    { name: "a member's token", make: async (o) => device(await apiToken(o)) },
  ],
  "agent-token": [
    {
      name: "the token of an agent",
      make: async (o) => {
        const { id } = o.agent;
        const mine = () => bearer(o, "/api/tasks", getAgentTokenRaw(id));
        return {
          ...mine(),
          current: () => mine().use(),
          owner: managerOf(o, id),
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
        return bearer(o, "/api/tasks", getRunTokenRaw(job.id, id));
      },
    },
  ],
  "app-token": APPS_BY.map((by) => ({
    name: `the token of an app by ${by}`,
    make: async (o) => {
      const name = await anApp(o, by);
      const token = o.srv.appSupervisor.tokenFiles.get(name) ?? null;
      return { ...bearer(o, "/api/app/asks", token), owner: appOwner(name) };
    },
  })),
  app: APPS_BY.map((by) => ({
    name: `an app by ${by}`,
    make: async (o) => {
      const name = await anApp(o, by);
      return {
        locked: "at rest",
        ...(by === "a live agent" ? {} : { noLiveAgent: true }),
        use: async () => {
          const { state } = o.srv.appSupervisor.states([name]).get(name)!;
          return state === "running" ? "open" : state;
        },
        owner: appOwner(name),
        again: async () =>
          void (await ok(
            api(o.srv, `/api/apps/${name}/start`, {
              method: "POST",
              session: o.owner.rawSessionId,
              body: {},
            }),
          )),
      };
    },
  })),
  pairing: [
    {
      name: "a paired browser",
      make: async (o) => device(await pairing(o, EXTENSION)),
    },
    {
      name: "a paired computer",
      make: async (o) => device(await pairing(o, COMPUTER)),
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
      make: async (o) => device(await o.moveBy(now(o), o.sessions.Anna)),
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
        const deliverAt = Date.now() + 10 * 60_000;
        const r = managers.scheduledMessageManager.schedule({
          senderAgentId: o.agent.id,
          receiverAgentId: o.other.id,
          text,
          deliverAt,
        });
        expect(r.ok).toBe(true);
        return {
          ...work(lines(o, text), async () => {
            later(Math.max(0, deliverAt - Date.now()) / 60_000 + 0.1);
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
        const group = telegramGroup(o, o.anna, o.agent.id);
        undo.push(group.restore);
        const text = aLine();
        return work(lines(o, text), async () => group.say(text));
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
    },
    {
      ...kept(
        "a WhatsApp link",
        (o) =>
          writeLink(STATE_ROOT, o.anna, { phone: "447700900123", linkedAt: 1 }),
        (o) => readLink(STATE_ROOT, o.anna) !== null,
      ),
      noBoot: true,
    },
  ],
  push: [
    {
      name: "a phone",
      make: async (o) => {
        await managers.webPushStore.upsert(
          o.anna,
          (await browserDevice(1)).input,
        );
        return work(
          () => o.sent.push,
          async () =>
            void managers.webPushDelivery.onDirectMessage({
              recipientId: o.anna,
              senderId: idOf("Morgan"),
              title: "Morgan",
              preview: "hello",
              mayGet: () => true,
            }),
        );
      },
    },
  ],
  "page-webhook": [
    {
      name: "a new page to Discord",
      clock: true,
      make: async (o) => {
        setPageAddress(o);
        return work(
          () => o.sent.page,
          () => page(o, o.agent.id),
        );
      },
    },
    {
      name: "the end of a page that was open, when its agent goes",
      once: true,
      clock: true,
      make: async (o) => {
        setPageAddress(o);
        const { id } = await spawnFor(o.srv, `Pager ${++o.members}`, o.anna);
        const before = o.sent.page;
        await page(o, id);
        await until(() => o.sent.page > before);
        return work(
          () => o.sent.page,
          async () => {
            later(0.1);
            await o.srv.agentManager.kill(id);
          },
        );
      },
    },
  ],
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
        };
      },
    },
  ],
  secret: [
    {
      name: "a member's secret, as they see it",
      make: async (o) => {
        const name = await aSecret(o);
        return request(
          async () =>
            (await asAnna(o, "GET", `/api/users/Anna/secrets/${name}/value`))
              .status,
        );
      },
    },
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

interface Trigger {
  name: string;
  event: AccessEvent;
  // The event is undone when `fire` ends.
  undone: boolean;
  // Which of the two halves of a move this office has.
  moveBy: typeof moveCode;
  // Anna's role; without it she is an owner too.
  anna?: "owner" | "member";
  // Fires it, and undoes it when it is undone. `tryNow` between the two: while
  // the office is shut (see Thing.locked), or while the members are removed.
  fire(o: Office, tryNow: (at: Between) => Promise<void>): Promise<void>;
}
type Between = "request" | "at rest" | "removed";
const appsOf = (o: Office) => lockdownApps(o.srv.appSupervisor, appRegistry);
const effects = (o: Office) =>
  void applyLockEffects({
    stateRoot: STATE_ROOT,
    home: dirname(STATE_ROOT),
    apps: appsOf(o),
    exportBaseDir: null,
    now: new Date(),
  });
const unlocked = {
  beforeBoot: () => {
    expect(unlockStateMarker(STATE_ROOT, new Date()).removed).toBe(true);
  },
};

// Everybody but the heir.
const members = () =>
  listUsers()
    .map(({ id, name }) => ({ id, name }))
    .filter(({ name }) => name !== "Morgan");
async function remove(o: Office, name: string, session: string) {
  const { status } = await api(o.srv, `/api/users/${name}`, {
    method: "DELETE",
    session,
  });
  expect([name, status]).toEqual([name, 204]);
}
// The members do not come back, so nobody can make a new one of theirs.
const staysAway = ({ event, undone }: Trigger) =>
  event === "member-removed" && !undone;

const TRIGGERS: Trigger[] = [
  {
    name: "a lock by an owner, whose office stays stopped until the unlock",
    event: "office-locked",
    undone: true,
    moveBy: moveCode,
    fire: async (o, tryNow) => {
      const r = await api(o.srv, "/api/office/lockdown", {
        method: "POST",
        session: o.owner.rawSessionId,
        body: { reason: "a test" },
      });
      expect(r.status).toBe(202);
      await tryNow("request");
      await o.srv.stop();
      await lockStopStep({
        previous: null,
        endLeftovers: async () => 0,
        applyLockEffects: () => effects(o),
      })(0);
      await tryNow("at rest");
      await comesBack(o, unlocked);
    },
  },
  {
    name: "a lock on the host",
    event: "office-locked",
    undone: true,
    moveBy: pairedMove,
    // While it is locked, locked-office.test.ts tries it.
    fire: async (o, tryNow) => {
      const now = new Date();
      writeStateMarker(STATE_ROOT, { reason: "a test", by: "host", now });
      await o.srv.stop();
      effects(o);
      await tryNow("at rest");
      await comesBack(o, unlocked);
    },
  },
  {
    name: "the first start of an office from a backup",
    event: "backup-restored",
    undone: false,
    moveBy: pairedMove,
    fire: async (o) => {
      copy = await backupCopy();
      const { root } = copy;
      await o.srv.stop();
      await comesBack(o, {
        // Another machine: it has none of the office's units.
        appSupervisor: createFakeAppSupervisor(),
        beforeBoot: () => {
          restoreFromCopy(root);
          expect(
            endSignInsOfRestoredCopy(STATE_ROOT, new Date()),
          ).not.toBeNull();
        },
      });
    },
  },
  {
    // The pull and the swap: office-copy.test.ts.
    name: "the first start of a new office from a copy of this one",
    event: "office-copied",
    undone: false,
    moveBy: pairedMove,
    fire: async (o) => {
      copy = await backupCopy();
      const setup = collectCopySetup({
        stateRoot: STATE_ROOT,
        madeBy: idOf("Morgan"),
      });
      const taken = takenByACopy(copy.root);
      await o.srv.stop();
      await comesBack(o, {
        appSupervisor: createFakeAppSupervisor(),
        beforeBoot: () => {
          restoreFromCopy(taken);
          pauseCopiedOffice({ stateRoot: STATE_ROOT, setup, now: new Date() });
        },
      });
    },
  },
  {
    name: "a removal by an owner, and the restore",
    event: "member-removed",
    undone: true,
    moveBy: moveCode,
    fire: async (o, tryNow) => {
      const gone = members();
      for (const { name } of gone) await remove(o, name, o.owner.rawSessionId);
      await tryNow("removed");
      for (const { id } of gone)
        await ok(
          api(o.srv, `/api/removed-members/${id}/restore`, {
            method: "POST",
            session: o.owner.rawSessionId,
            body: {},
          }),
        );
      o.sessions.Anna = await adminSession(o.srv, "Anna");
    },
  },
  {
    // The member stays away: what moves the clock is tried here, and nobody can
    // make a new one.
    name: "a removal by the member",
    event: "member-removed",
    undone: false,
    moveBy: moveCode,
    anna: "member",
    fire: async (o) => {
      for (const { name } of members()) await remove(o, name, o.sessions[name]);
    },
  },
  {
    name: "a sign-out on the host",
    event: "signed-out-on-host",
    undone: false,
    moveBy: pairedMove,
    fire: async (o) => {
      for (const { name } of members()) {
        const res = await fetch("http://localhost/admin/revoke", {
          unix: o.socketPath,
          method: "POST",
          body: JSON.stringify({ name }),
        });
        expect([name, res.status]).toEqual([name, 200]);
        await res.arrayBuffer();
      }
      o.sessions.Anna = await adminSession(o.srv, "Anna");
    },
  },
];

// What the copy's scope takes of a backup, as a folder of its own.
function takenByACopy(root: string): string {
  const base = mkdtempSync(join(tmpdir(), "office-copied-"));
  undo.push(() => rmSync(base, { recursive: true, force: true }));
  const out = join(base, basename(root));
  const scope = createCopyScope(root);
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
  visit("");
  return out;
}

// ---- The table against the office ----

const fateOf = (kind: AccessKind, event: AccessEvent): Fate => {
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
  // Whose it is, for what passed to the heir.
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
const passes = (fate: Fate) => fate.is === "passesTo heir";
// Whether it works with the event, or after its undo, before any step.
function works(fate: Fate, it: Thing, undone: boolean): "works" | "refused" {
  const yes =
    fate.is === "passesTo heir"
      ? fate.runs === "yes" ||
        (fate.runs === "with a live agent" && !it.noLiveAgent)
      : !("needs" in fate) &&
        (fate.is === "stays" || (fate.is === "held" && undone));
  return yes ? "works" : "refused";
}

const line = (kind: AccessKind, name: string, row: Row) =>
  [
    kind,
    name,
    ...Object.entries(row).map(([when, seen]) => `${when}: ${seen}`),
  ].join(" | ");

it.each(TRIGGERS.map((t) => [t.name, t] as const))(
  "%s",
  async (_name, trigger) => {
    const o = await everyOffice(trigger);
    const things: {
      kind: AccessKind;
      name: string;
      maker: Maker;
      it: Thing;
      row: Row;
      fate: Fate;
    }[] = [];
    const said: string[] = [];
    const see = async (
      name: string,
      use: () => Promise<unknown>,
      must: keyof typeof WAIT_MS,
    ) => {
      waitMs = WAIT_MS[must];
      const what = await use();
      said.push(`${name}: ${JSON.stringify(what)}`);
      return what === "open" ? "works" : "refused";
    };
    const boots = !["member-removed", "signed-out-on-host"].includes(
      trigger.event,
    );
    const all = (Object.entries(MAKERS) as [AccessKind, Maker[] | string][])
      .flatMap(([kind, makers]) =>
        typeof makers === "string"
          ? []
          : makers.map((maker) => ({ kind, maker })),
      )
      .filter(
        ({ maker }) =>
          !(maker.byOwner && trigger.anna === "member") &&
          !(maker.noBoot && boots),
      )
      .sort((a, b) => Number(!!b.maker.clock) - Number(!!a.maker.clock));
    let madeAt = 0;
    for (const { kind, maker } of all) {
      const { name } = maker;
      const first = await maker.make(o);
      const before = await see(name, first.use, "works");
      if (!maker.clock) madeAt ||= Date.now();
      const it = maker.once ? await maker.make(o) : first;
      const fate = fateOf(kind, trigger.event);
      const row = { ...NOTHING, before } satisfies Row;
      things.push({ kind, name, maker, it, row, fate });
    }

    // Whatever holds one of these is a store that the table knows.
    const unnamed = unnamedState(STATE_ROOT);

    // What passed on is tried as its owner has it now.
    const useOf = ({ fate, it }: (typeof things)[number]) =>
      (passes(fate) && it.current) || it.use;
    const ownerOf = ({ fate, it }: (typeof things)[number]) =>
      passes(fate) ? (it.owner?.() ?? "nobody") : null;
    const triedAt = (at: Between, { it, maker }: (typeof things)[number]) =>
      at === "removed" ? !maker.clock : it.locked === at;
    // What rests on the disk is not opened by anybody while the office is shut.
    const mustBetween = (at: Between, { fate, it }: (typeof things)[number]) =>
      at === "removed" ? works(fate, it, false) : "refused";
    const tried = new Set<Between>();
    await trigger.fire(o, async (at) => {
      tried.add(at);
      for (const t of things) {
        if (at === "removed") t.row.ownerBetween = ownerOf(t);
        if (!triedAt(at, t)) continue;
        t.row.between = await see(t.name, useOf(t), mustBetween(at, t));
      }
    });
    things.sort((a, b) => Number(!!a.maker.clock) - Number(!!b.maker.clock));
    for (const t of things) {
      if (!t.maker.clock) expect(Date.now() - madeAt).toBeLessThan(5 * 60_000);
      t.row.ownerAfter = ownerOf(t);
      const must = works(t.fate, t.it, trigger.undone);
      t.row.after = await see(t.name, useOf(t), must);
    }
    // The owner's steps come first: a new link needs the mail account too.
    const needsStep = ({ fate, row }: (typeof things)[number]) =>
      "needs" in fate || (passes(fate) && row.after === "refused");
    for (const t of things) if (needsStep(t)) await t.it.again?.();
    for (const t of things) {
      const { fate, row, name } = t;
      if (needsStep(t)) row.afterStep = await see(name, useOf(t), "works");
      if ("fresh" in fate) row.oldOne = await see(name, t.it.use, "refused");
      if (fate.is === "gone" && !staysAway(trigger))
        row.aNewOne = await see(name, (await t.maker.make(o)).use, "works");
    }

    const want = things.map((t) => {
      const { kind, name, it, fate } = t;
      const passed = passes(fate);
      const between = [...tried].filter((at) => triedAt(at, t));
      const after = works(fate, it, trigger.undone);
      const row: Row = {
        before: "works",
        between:
          between.length === 0 ? "not tried" : mustBetween(between[0], t),
        after,
        afterStep:
          "needs" in fate || (passed && after === "refused")
            ? "works"
            : "not tried",
        oldOne: "fresh" in fate ? "refused" : "not tried",
        aNewOne:
          fate.is === "gone" && !staysAway(trigger) ? "works" : "not tried",
        ownerBetween: passed && tried.has("removed") ? "Morgan" : null,
        ownerAfter: passed ? (trigger.undone ? "Anna" : "Morgan") : null,
      };
      return line(kind, name, row);
    });
    const got = things.map((t) => line(t.kind, t.name, t.row));
    if (!Bun.deepEquals(got, want)) console.log(said.join("\n"));
    expect(got).toEqual(want);
    expect([...unnamed, ...unnamedState(STATE_ROOT)]).toEqual([]);
  },
  60_000,
);

// ---- The table against the lists ----

// The makers make one of a kind; the state root has a store for each bridge
// and each engine. What the two lists do to a store must agree with the table.
const topOf = (path: string) => path.split("/")[0];
const MOVED_ASIDE = QUARANTINED_FILES.map(topOf);
const LEFT_BY_A_BACKUP = BACKUP_EXCLUSIONS.flatMap((e) =>
  e.archivePatterns("root"),
)
  .filter((pattern) => pattern.startsWith("root/"))
  .map((pattern) => topOf(pattern.slice("root/".length)));
const LISTS = {
  // A lock ends a move by itself (killMoveForLockdown).
  "office-locked": new Set([...MOVED_ASIDE, MOVE_STATE_FILE]),
  "backup-restored": new Set([...MOVED_ASIDE, ...LEFT_BY_A_BACKUP]),
  // The pause deletes the messages for later (office-copy-pause.ts).
  "office-copied": new Set([
    ...MOVED_ASIDE,
    ...LEFT_BY_A_BACKUP,
    "scheduled-messages.json",
  ]),
} satisfies Partial<Record<AccessEvent, ReadonlySet<string>>>;

it.each(Object.keys(LISTS) as (keyof typeof LISTS)[])(
  "%s: each store of the state root ends or stays as the table says",
  (event) => {
    const wrong: string[] = [];
    let compared = 0;
    for (const [entry, kinds] of Object.entries(STATE_ENTRIES)) {
      const fates = (kinds ?? []).map((kind): Fate => ACCESS_ENDS[kind][event]);
      const listed = LISTS[event].has(entry);
      if (fates.length === 0) continue;
      if (fates.every((f) => f.is === "gone")) {
        compared++;
        if (!listed)
          wrong.push(`${entry}: gone in the table, left by the list`);
      } else if (
        fates.every((f) => (f.is === "held" || f.is === "stays") && !f.needs)
      ) {
        compared++;
        if (listed)
          wrong.push(`${entry}: comes back in the table, ended by the list`);
      }
    }
    expect(wrong).toEqual([]);
    // The rest has a step of an owner's, or a parent.
    expect(compared).toBeGreaterThan(8);
  },
);
