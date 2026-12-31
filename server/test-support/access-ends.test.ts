// What ends a way into the office, for the whole table of server/access-ends.ts.
//
// One office per trigger holds every kind of access at once, each made through
// the office's own routes. Each one works; then one event comes, and each is
// tried again. ACCESS_ENDS says what must be true, and nothing here says it a
// second time: a kind without a maker fails the type check, and a box that is
// wrong shows as its row. A new one of each kind that is gone must work, so a
// refusal is never that of a try that no longer fits the office. Zero LLM.

import { afterEach, beforeAll, expect, it } from "bun:test";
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
import { STATE_ROOT } from "../config.ts";
import { getAgentTokenRaw, mintRunToken } from "../identity/tokens.ts";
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
import { personalProviderHome } from "../provider-homes.ts";
import { endSignInsOfRestoredCopy } from "../restored-copy.ts";
import type { AgentInfo } from "../../shared/types.ts";
import {
  COMPUTER,
  EXTENSION,
  apiToken,
  appSession,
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
  theApp,
  webhook,
  type Credential,
} from "./access-makers.ts";
import { grantMemberAppRoom } from "./app-host-test-kit.ts";
import {
  Browser,
  adminLink,
  adminSession,
  anotherSession,
  api,
  connectedOffice,
  goLive,
  idOf,
  later,
  newProvider,
  officePath,
  resetCompanyFixture,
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

// Anna is a member with an agent, Carla signs in with a company account, and
// each member with an address is made with it. After an event `srv` and
// `sessions` are the new ones.
async function everyOffice(moveBy: typeof moveCode) {
  const sent = { push: 0, page: 0 };
  const turns: string[] = [];
  undo.push(holdTimers());
  const made = await connectedOffice(["Carla"], newProvider(), {
    switchOn: true,
    server: {
      fakeBackend: new FakeBackend({
        session: {
          onSend: (text, _a, s) => {
            turns.push(text);
            s.completeTurn({ text: "ok" });
          },
        },
      }),
      startServer: {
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
  grantMemberAppRoom(srv, "Anna");
  const spawn = async (name: string, userId: string): Promise<AgentInfo> => {
    const info = await srv.agentManager.spawn(
      name,
      srv.workDir,
      "default",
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
  };
  const anna = idOf("Anna");
  return {
    ...made,
    sent,
    turns,
    anna,
    agent: await spawn("Helper", anna),
    other: await spawn("Other", idOf("Morgan")),
    tick: scheduleTimer(),
    members: 0,
    moveBy,
  };
}
type Office = Awaited<ReturnType<typeof everyOffice>>;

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
  // What a member does before it works again (Fate `needs`).
  again?(): Promise<void>;
}
interface Maker {
  name: string;
  // One use spends it.
  once?: true;
  // Its use moves the clock, so it is made first and tried last: a code that
  // ran out would pass for one that the event ended.
  clock?: true;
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
// Work of the office, that shows in a count.
const work = (count: () => number, once: () => Promise<unknown>): Thing => ({
  use: async () => {
    const before = count();
    const said = await once();
    for (let i = 0; i < 200 && count() === before; i++) await Bun.sleep(5);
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
  return { name, email, ...made };
};
// This office at each call: the move's helpers keep the server they get.
const now = (o: Office) =>
  new Proxy({} as TestServer, { get: (_t, key) => Reflect.get(o.srv, key) });
const device = (it: Credential): Thing => ({ ...it, locked: "request" });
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
        await o.srv.seedMember(name);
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
      make: async (o) => {
        const { email } = await someone(o);
        const mails = () => mailsTo(email, "signIn").length;
        return {
          locked: "request",
          use: async () => {
            const before = mails();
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
      make: async (o) => ({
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
      }),
    },
  ],
  "setup-key": "an office with an owner has none: setup-key.test.ts",
  "api-token": [
    { name: "a member's token", make: async (o) => device(await apiToken(o)) },
  ],
  "agent-token": [
    {
      name: "the token of an agent",
      make: async (o) => bearer(o, "/api/tasks", getAgentTokenRaw(o.agent.id)),
    },
  ],
  "run-token": [
    {
      name: "the token of a run",
      make: async (o) =>
        bearer(o, "/api/tasks", mintRunToken("a-schedule", "a-run", o.anna)),
    },
  ],
  "app-token": [
    {
      name: "the token of an app",
      make: async (o) => {
        const { name } = await theApp(o);
        const token = o.srv.appSupervisor.tokenFiles.get(name) ?? null;
        return bearer(o, "/api/app/asks", token);
      },
    },
  ],
  app: [
    {
      name: "an app that runs",
      make: async (o) => {
        const { name } = await theApp(o);
        return {
          locked: "at rest",
          use: async () => {
            const { state } = o.srv.appSupervisor.states([name]).get(name)!;
            return state === "running" ? "open" : state;
          },
          again: async () =>
            void (await ok(
              api(o.srv, `/api/apps/${name}/start`, {
                method: "POST",
                session: o.owner.rawSessionId,
              }),
            )),
        };
      },
    },
  ],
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
      make: async (o) => device(await o.moveBy(now(o), o.owner.rawSessionId)),
    },
  ],
  schedule: [
    {
      name: "a schedule",
      clock: true,
      make: async (o) => {
        const text = aLine();
        const job = schedule(o, o.anna, text);
        return {
          ...work(lines(o, text), async () => nextSlot(job.id, o.tick)),
          again: async () =>
            void (await ok(
              asAnna(o, "PATCH", `/api/cronjobs/${job.id}`, { enabled: true }),
            )),
        };
      },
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
        return work(lines(o, text), async () => {
          later(Math.max(0, deliverAt - Date.now()) / 60_000 + 0.1);
          managers.scheduledMessageManager.tick();
        });
      },
    },
  ],
  webhook: [
    {
      name: "a webhook",
      make: async (o) => {
        const hook = await webhook(o, o.agent.id);
        return {
          locked: "request",
          use: async () => {
            const status = await hook.call();
            return status === 202 ? "open" : status;
          },
        };
      },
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
    {
      name: "a page to Discord",
      clock: true,
      make: async (o) => {
        managers.pagerSettings.update(o.anna, {
          webhookUrl: `https://discord.com/api/webhooks/${"1".repeat(18)}/token`,
          repeatMinutes: null,
        });
        return work(
          () => o.sent.page,
          async () => {
            // Past the space between two sends.
            later(0.1);
            const res = await o.srv.http(`/api/agents/${o.agent.id}/asks`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${getAgentTokenRaw(o.agent.id)}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ text: "Now?", page: true }),
            });
            expect(res.status).toBe(201);
          },
        );
      },
    },
  ],
  secret: [
    {
      name: "a member's secret",
      make: async (o) => {
        const name = `TOKEN_${++o.members}`;
        await ok(
          asAnna(o, "POST", "/api/users/Anna/secrets", {
            name,
            value: "the-value-of-it-1234",
            hosts: ["api.example.com"],
            form: { kind: "authorization" },
          }),
        );
        return request(
          async () =>
            (await asAnna(o, "GET", `/api/users/Anna/secrets/${name}/value`))
              .status,
        );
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
  ],
  "opencode-sign-in": [
    {
      name: "a sign-in in OpenCode's database",
      make: async (o) => {
        const path = closedSignInsDb(
          join(
            STATE_ROOT,
            `opencode/profiles/profile-${++o.members}/data/opencode/opencode-v2.db`,
          ),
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
  // Which of the two halves of a move this office has.
  moveBy: typeof moveCode;
  // Fires it, tries what is there while the office is shut, boots again.
  fire(
    o: Office,
    tryNow: (at: "request" | "at rest") => Promise<void>,
  ): Promise<void>;
}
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

const TRIGGERS: Trigger[] = [
  {
    name: "a lock by an owner, whose office stays stopped until the unlock",
    event: "office-locked",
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
type Row = Record<"before" | "shut" | "after" | "afterStep" | "aNewOne", Seen>;

const line = (kind: AccessKind, name: string, row: Row) =>
  [
    kind,
    name,
    ...Object.entries(row).map(([when, seen]) => `${when}: ${seen}`),
  ].join(" | ");

it.each(TRIGGERS.map((t) => [t.name, t] as const))(
  "%s",
  async (_name, trigger) => {
    const o = await everyOffice(trigger.moveBy);
    const things: {
      kind: AccessKind;
      name: string;
      maker: Maker;
      it: Thing;
      row: Row;
    }[] = [];
    const said: string[] = [];
    const see = async (name: string, it: Thing): Promise<Seen> => {
      const what = await it.use();
      said.push(`${name}: ${JSON.stringify(what)}`);
      return what === "open" ? "works" : "refused";
    };
    const all = (Object.entries(MAKERS) as [AccessKind, Maker[] | string][])
      .flatMap(([kind, makers]) =>
        typeof makers === "string"
          ? []
          : makers.map((maker) => ({ kind, maker })),
      )
      .sort((a, b) => Number(!!b.maker.clock) - Number(!!a.maker.clock));
    let madeAt = 0;
    for (const { kind, maker } of all) {
      const { name } = maker;
      const first = await maker.make(o);
      const before = await see(name, first);
      if (!maker.clock) madeAt ||= Date.now();
      const it = maker.once ? await maker.make(o) : first;
      const none = "not tried" as const;
      const row: Row = {
        before,
        shut: none,
        after: none,
        afterStep: none,
        aNewOne: none,
      };
      things.push({ kind, name, maker, it, row });
    }

    // Whatever holds one of these is a store that the table knows.
    const unnamed = unnamedState(STATE_ROOT);

    const tried = new Set<string>();
    await trigger.fire(o, async (at) => {
      tried.add(at);
      for (const t of things)
        if (t.it.locked === at) t.row.shut = await see(t.name, t.it);
    });
    things.sort((a, b) => Number(!!a.maker.clock) - Number(!!b.maker.clock));
    for (const t of things) {
      if (!t.maker.clock) expect(Date.now() - madeAt).toBeLessThan(5 * 60_000);
      t.row.after = await see(t.name, t.it);
    }
    // The owner's steps come first: a new link needs the mail account too.
    for (const t of things) await t.it.again?.();
    for (const t of things) {
      const fate = fateOf(t.kind, trigger.event);
      if ("needs" in fate) t.row.afterStep = await see(t.name, t.it);
      if (fate.is === "gone")
        t.row.aNewOne = await see(t.name, await t.maker.make(o));
    }

    const want = things.map(({ kind, name, it }) => {
      const fate = fateOf(kind, trigger.event);
      const back = fate.is === "held" || fate.is === "stays";
      const needs = "needs" in fate;
      // What rests on the disk is not opened by anybody while it is shut.
      const row: Row = {
        before: "works",
        shut: it.locked && tried.has(it.locked) ? "refused" : "not tried",
        after: back && !needs ? "works" : "refused",
        afterStep: needs ? "works" : "not tried",
        aNewOne: fate.is === "gone" ? "works" : "not tried",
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
const LISTS: Record<AccessEvent, ReadonlySet<string>> = {
  // A lock ends a move by itself (killMoveForLockdown).
  "office-locked": new Set([...MOVED_ASIDE, MOVE_STATE_FILE]),
  "backup-restored": new Set([...MOVED_ASIDE, ...LEFT_BY_A_BACKUP]),
  // The pause deletes the messages for later (office-copy-pause.ts).
  "office-copied": new Set([
    ...MOVED_ASIDE,
    ...LEFT_BY_A_BACKUP,
    "scheduled-messages.json",
  ]),
};

it.each(Object.keys(LISTS) as AccessEvent[])(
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
