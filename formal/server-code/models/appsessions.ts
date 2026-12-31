// The sign-in of a member to an app, and what stays open after it: the real mint, redeem and session checks of server/app-auth.ts with the
// real app-sessions.json, the real front door (server/app-hosts.ts), the real HTTP and socket relays (server/app-proxy.ts, app-ws-relay.ts)
// with their waits for the app, the real delete and registry, the real office sessions, and the real rule who may open an app.
// formal/apps/Apps.tla has the same rules: SessionOnlyThatApp, RelayOnlyWithAccess, SessionRowsLive, KilledOrRemovedEnds (its open
// connections) and DeleteEnds. Calls of the app, owner changes and public apps are three other models: appcalls, appowner, apppublic.
// A session that only expires tells nobody: what is open goes on until the next recheck, at most 30 s (AppsExpiry in formal/apps).
import {
  codesWaiting,
  handleAppMintRequest,
  invalidateAppRegistration,
  _testResetAppAuth,
} from "../../../server/app-auth.ts";
import { freezeAppHostDomain } from "../../../server/app-domain.ts";
import { handleAppHostRequest } from "../../../server/app-hosts.ts";
import {
  recheckOpenAppConnections,
  retireAppRegistration,
  _testResetAppLifecycles,
} from "../../../server/app-lifecycle.ts";
import {
  appRegistrationGeneration,
  appRegistry,
} from "../../../server/app-registry.ts";
import { _testResetWsRelay } from "../../../server/app-ws-relay.ts";
import {
  evictSessionsForUserId,
  isSessionHashLive,
  loadAuthState,
  revokeSessionByPrefix,
  setOnSessionsChanged,
  _testResetState,
} from "../../../server/auth.ts";
import { credentialHash } from "../../../server/device-pairing.ts";
import { buildProductionGuardDeps } from "../../../server/identity/guard-deps.ts";
import {
  claimUser,
  deleteUserById,
  getUserById,
  updateUserById,
} from "../../../server/users.ts";
import { createAppAccess } from "part:app-access";
import { dials, fetches, request } from "../stand-ins/app-net.ts";
import { modelClock } from "../stand-ins/clock.ts";
import { disk } from "../stand-ins/fs.ts";
import { Headers, Response, URL } from "../stand-ins/globals.ts";
import { modelSupervisor, systemd } from "../stand-ins/systemd.ts";

// The configuration.
const MAX_STEPS: number = 6;
const WHO: string = "max vera"; // the members who open the app
const MAX_CODES: number = 1;
const HTTP: boolean = false; // requests with their answers
const SOCKETS: boolean = true;
const CHANGES: string = "signOut kill room grant remove"; // how an access goes
const DELETES: boolean = false; // delete, register again, and an older server that does both
const EXPIRES: boolean = false; // Vera's office session passes its limit
const RESTARTS: number = 0;

type Member = "max" | "vera";
type Slot = 0 | 1;
type Change =
  "signOut" | "kill" | "revive" | "room" | "roomBack" | "grant" | "remove";
// stale: the session expired and no recheck came since.
type Socket = {
  of: Member;
  created: number;
  relay: any;
  browser: { open: boolean };
  stale: boolean;
};
const LIMIT = 5000; // the end of Vera's office session with EXPIRES
const FAR = 1e12;

const users = {
  olga: claimUser("olga", { role: "owner" }),
  max: claimUser("max", { role: "member", allowedRooms: ["r1"] }),
  vera: claimUser("vera", { role: "member", allowedRooms: ["r1"] }),
};
const hashOf = (who: Member) => credentialHash(`session-${who}`);
const seat = (who: Member, until: number) => ({
  sessionIdHash: hashOf(who),
  sessionPrefix: who,
  userId: users[who].id,
  createdAt: 1,
  lastSeenAt: 1,
  expiresAt: until,
  absoluteExpiresAt: until,
  userAgent: null,
  source: "invite",
});
const SESSIONS = Object.keys(disk.files)
  .find((name) => name.endsWith("/users.json"))!
  .replace("users.json", "sessions.json");
const APP_SESSIONS = SESSIONS.replace("sessions.json", "app-sessions.json");
const APPS = SESSIONS.replace("sessions.json", "apps/apps.json");
disk.files = {
  ...disk.files,
  [SESSIONS]: JSON.stringify({
    [hashOf("max")]: seat("max", FAR),
    [hashOf("vera")]: seat("vera", EXPIRES ? LIMIT : FAR),
  }),
};

let agent = { live: true, room: "r1" }; // the agent of Max that made the app
let steps = 0;
let restarts = 0;
let codes: { location: string; of: Member; created: number }[] = [];
let cookies: { cookie: string; of: Member; created: number }[] = []; // created: the registration that the code was made for
let requests: { of: Member; created: number }[] = []; // wait for the app, in the order of `fetches`
let answers: { of: Member; created: number; stream: any; stale: boolean }[] =
  [];
let dialing: { of: Member; created: number; browser: { open: boolean } }[] = []; // in the order of `dials`
let sockets: Socket[] = [];
let faults = { otherApp: false, noAccess: false, deadSession: false };
let seen = {
  relay: false,
  frame: false,
  closed: false,
  rolledBack: false,
  reopened: false,
};

const agentManager = {
  getAgent: (id: string) =>
    id === "a" && agent.live
      ? { id: "a", name: "a", userId: users.max.id, roomId: agent.room }
      : undefined,
  liveAgentRoom: (one: { roomId: string }) => ({ id: one.roomId }),
};
const guardDeps = buildProductionGuardDeps({
  roomUser: (id: string) => getUserById(id) ?? null,
  isLobbyRoom: () => false,
  getRooms: () => [{ id: "r1" }, { id: "r2" }],
  getUserById: (id: string) => getUserById(id) ?? null,
} as never);
const access = createAppAccess({
  agentManager,
  buildLiveGuardDeps: () => guardDeps,
  appSupervisor: modelSupervisor,
  identityUserIsOfficeOwner: (_identity: unknown, user: any) =>
    user?.role === "owner",
  // The lists on the members' screens and the browser extension: no rule reads them.
  appWireForDependency: (one: any) => one,
  viewerAppWire: () => null,
  pushAppDeltaToEachWs: () => {},
  extensionService: null,
});
const app = () => appRegistry.get("hello");
const facts = () =>
  new Map(
    appRegistry
      .list()
      .map(
        (one) => [one.name, access.appVisibilityFacts(one)] as [string, any],
      ),
  );

// As the task says it: a member with a live office session who owns the app, or who reaches the room of the live agent that made it.
const mayOpen = (who: Member) => {
  const record = app();
  const user = getUserById(users[who].id);
  return (
    record !== null &&
    user !== undefined &&
    isSessionHashLive(hashOf(who)) &&
    (record.userId === user.id ||
      (agent.live && user.allowedRooms.includes(agent.room)))
  );
};
const createdNow = () => app()?.createdAt ?? 0;

const register = () => {
  const record = appRegistry.register({
    name: "hello",
    command: "serve",
    cwd: "/work",
    userId: users.max.id,
    username: "max",
    createdBy: "a",
    createdByAgentId: "a",
  });
  modelSupervisor.install(record);
};
// The hook of server/isomux-office.ts.
const boot = () => {
  loadAuthState();
  setOnSessionsChanged(() => recheckOpenAppConnections());
  freezeAppHostDomain();
};
boot();
register();

const headers = (cookie?: string, more = {}) => ({
  "sec-fetch-mode": "navigate",
  "sec-fetch-dest": "document",
  ...(cookie ? { cookie } : {}),
  ...more,
});
const hostDeps = (upgrade?: (relay: any) => void): any => ({
  supervisor: modelSupervisor,
  client: () => "c",
  canAccess: access.canUserAccessApp,
  memberName: (id: string) => getUserById(id)?.name ?? null,
  proxySecretFor: () => "s",
  upgrade: (_req: unknown, data: { relay: any }) => {
    upgrade?.(data.relay);
    return true;
  },
});
const step = (allowed: boolean, make: () => unknown) => {
  if (steps === MAX_STEPS || !allowed) return;
  if (make() !== false) steps = steps + 1;
};

export const mint = (who: Member) =>
  step(
    WHO.includes(who) &&
      codes.length + cookies.length < MAX_CODES &&
      isSessionHashLive(hashOf(who)) &&
      mayOpen(who),
    () => {
      const url = "https://office.x/auth/app?app=" + app()!.hostLabel;
      const answer: any = handleAppMintRequest(
        request(url, {}),
        new URL(url) as never,
        { userId: users[who].id, sessionIdHash: hashOf(who) },
        { appHostDomain: "office.x", canAccess: access.canUserAccessApp },
      );
      if (answer.status !== 302) return false;
      codes = [
        ...codes,
        {
          location: answer.headers.get("location"),
          of: who,
          created: createdNow(),
        },
      ];
    },
  );
export const redeem = (which: Slot) =>
  step(codes[which] !== undefined && codesWaiting() > 0, () => {
    const code = codes[which];
    codes = codes.filter((other) => other !== code);
    const live = isSessionHashLive(hashOf(code.of));
    const answer = handleAppHostRequest(
      request(code.location, headers()),
      hostDeps(),
    ) as any;
    const line: string | null =
      answer.status === 302 ? answer.headers.get("set-cookie") : null;
    if (line === null) return;
    if (!live) faults = { ...faults, deadSession: true };
    cookies = [
      ...cookies,
      { cookie: line.split(";")[0], of: code.of, created: code.created },
    ];
  });

const reached = (from: { of: Member; created: number }, excused: boolean) => {
  faults = {
    ...faults,
    otherApp: faults.otherApp || from.created !== createdNow(),
    noAccess: faults.noAccess || (!mayOpen(from.of) && !excused),
  };
};
export const get = (which: Slot) =>
  step(
    HTTP &&
      cookies[which] !== undefined &&
      requests.length + answers.length === 0,
    () => {
      const from = cookies[which];
      const before = fetches.waiting.length;
      void Promise.resolve(
        handleAppHostRequest(
          request("https://hello.office.x/", headers(from.cookie)),
          hostDeps(),
        ),
      ).then((response: any) => {
        if (!response || response.status !== 200) return;
        reached(from, false);
        answers = [
          ...answers,
          {
            of: from.of,
            created: from.created,
            stream: response.body,
            stale: false,
          },
        ];
      });
      if (fetches.waiting.length === before) return false;
      reached(from, false);
      seen = { ...seen, relay: true };
      requests = [...requests, { of: from.of, created: from.created }];
    },
  );
// The app answers with a stream.
export const answer = () =>
  step(requests.length > 0, () => {
    const waiting = fetches.waiting[0];
    fetches.waiting = fetches.waiting.slice(1);
    requests = requests.slice(1);
    const body = {
      getReader: () => ({
        read: async () => ({ done: false, value: "x" }),
        cancel: async () => {},
      }),
      cancel: async () => {},
    };
    waiting.answer(
      new Response(body, {
        headers: new Headers({ "content-type": "text/event-stream" }),
      }),
    );
  });
// One more piece of it.
export const piece = () =>
  step(answers.length > 0 && answers[0].stream.state === "open", () => {
    const from = answers[0];
    const { stream } = from;
    void stream.source.pull(stream.controller).then(() => {
      if (stream.got.length === 0) return;
      stream.got = [];
      reached(from, from.stale);
    });
  });

export const open = (which: Slot) =>
  step(
    SOCKETS &&
      cookies[which] !== undefined &&
      dialing.length + sockets.length === 0,
    () => {
      const from = cookies[which];
      const before = dials.waiting.length;
      const browser = { open: false };
      const opened = (relay: any) => {
        browser.open = true;
        reached(from, false);
        sockets = [
          ...sockets,
          { of: from.of, created: from.created, relay, browser, stale: false },
        ];
        relay.attachBrowser({
          getBufferedAmount: () => 0,
          send: () => 1,
          close: () => {
            browser.open = false;
          },
          terminate: () => {
            browser.open = false;
          },
        });
      };
      void handleAppHostRequest(
        request(
          "https://hello.office.x/",
          headers(from.cookie, { upgrade: "websocket" }),
        ),
        hostDeps(opened),
      );
      if (dials.waiting.length === before) return false;
      dialing = [...dialing, { of: from.of, created: from.created, browser }];
    },
  );
// The app answers the upgrade.
export const connect = () =>
  step(dialing.length > 0, () => {
    const waiting = dials.waiting[0];
    dials.waiting = dials.waiting.slice(1);
    dialing = dialing.slice(1);
    waiting.answer({
      ok: true,
      connection: {
        protocol: null,
        isOpen: () => true,
        sendText: () => "sent",
        sendClose: () => {},
        terminate: () => {},
      },
    });
  });
export const frame = (which: Slot) =>
  step(sockets[which]?.browser.open === true, () => {
    const from = sockets[which];
    from.relay.browserMessage("x");
    seen = { ...seen, frame: seen.frame || mayOpen(from.of) };
    reached(from, from.stale);
  });
const rechecked = () => {
  sockets = sockets
    .filter((socket) => socket.browser.open)
    .map((socket) => ({ ...socket, stale: false }));
  answers = answers.map((one) => ({ ...one, stale: false }));
};
// The 30 s timer of all open connections.
export const timer = () =>
  step(sockets.length + answers.length > 0, () => {
    const before = sockets.length;
    recheckOpenAppConnections();
    rechecked();
    if (sockets.length < before) seen = { ...seen, closed: true };
  });

// A change of access, with what its route does after it (server/office-agents-routes.ts, office-users-routes.ts).
const announced = (change: () => void) => {
  const before = facts();
  change();
  access.announceAppAudienceChanges(before);
  rechecked();
};
export const change = (kind: Change) => {
  const vera = getUserById(users.vera.id);
  const possible =
    CHANGES.includes(kind) &&
    (kind === "signOut" || kind === "grant" || kind === "remove"
      ? vera !== undefined &&
        (kind !== "signOut" || isSessionHashLive(hashOf("vera"))) &&
        (kind !== "grant" || vera.allowedRooms.length > 0)
      : kind === "revive"
        ? !agent.live
        : agent.live &&
          (kind !== "room" || agent.room === "r1") &&
          (kind !== "roomBack" || agent.room === "r2"));
  step(possible, () => {
    if (kind === "signOut") void revokeSessionByPrefix("vera").then(rechecked);
    else if (kind === "kill")
      announced(() => void (agent = { ...agent, live: false }));
    else if (kind === "revive")
      announced(() => void (agent = { ...agent, live: true }));
    else if (kind === "room")
      announced(() => void (agent = { ...agent, room: "r2" }));
    else if (kind === "roomBack")
      announced(() => void (agent = { ...agent, room: "r1" }));
    else if (kind === "grant")
      announced(() => void updateUserById(users.vera.id, { allowedRooms: [] }));
    else {
      deleteUserById(users.vera.id);
      void evictSessionsForUserId(users.vera.id).then(() => {
        access.announceAppAudienceChanges(new Map());
        rechecked();
      });
    }
  });
};
export const expire = () =>
  step(EXPIRES && modelClock.now < LIMIT, () => {
    modelClock.now = LIMIT + modelClock.now;
    sockets = sockets.map((socket) => ({
      ...socket,
      stale: socket.of === "vera",
    }));
    answers = answers.map((one) => ({ ...one, stale: one.of === "vera" }));
  });

// The delete of server/routes/handlers/apps.ts, in its order, with its real functions.
const deleteNow = (record: any) => {
  modelSupervisor.teardown(record.name);
  retireAppRegistration(record);
  invalidateAppRegistration(
    record.hostLabel,
    appRegistrationGeneration(record),
  );
  appRegistry.remove(record.name);
  rechecked();
};
export const deleteApp = () =>
  step(DELETES && app() !== null, () => deleteNow(app()));
export const registerApp = () =>
  step(DELETES && app() === null && agent.live, () => {
    modelClock.now = modelClock.now + 1;
    register();
    if (cookies.length > 0) seen = { ...seen, reopened: true };
  });

const bootAgain = () => {
  _testResetAppAuth();
  _testResetWsRelay();
  _testResetAppLifecycles();
  _testResetState();
  dials.waiting = [];
  fetches.waiting = [];
  codes = [];
  requests = [];
  answers = [];
  dialing = [];
  sockets = [];
  restarts = restarts + 1;
  boot();
};
export const restart = () => step(restarts < RESTARTS, bootAgain);
// An older server, which knows no app-sessions.json, deletes the app and registers it again with the same label and generations; then this one is back.
export const olderServer = () =>
  step(
    DELETES && restarts < RESTARTS && app() !== null && !seen.rolledBack,
    () => {
      modelClock.now = modelClock.now + 1;
      const file = JSON.parse(disk.files[APPS]);
      file.apps[0].createdAt = modelClock.now;
      disk.files = { ...disk.files, [APPS]: JSON.stringify(file) };
      seen = { ...seen, rolledBack: true };
      bootAgain();
    },
  );

export const sessionOnlyThatApp = (): boolean => !faults.otherApp;
export const relayOnlyWithAccess = (): boolean => !faults.noAccess;
export const sessionRowsLive = (): boolean => !faults.deadSession;
export const removedEnds = (): boolean =>
  getUserById(users.vera.id) !== undefined ||
  (!isSessionHashLive(hashOf("vera")) &&
    sockets.every((socket) => socket.of !== "vera" || !socket.browser.open) &&
    answers.every((one) => one.of !== "vera" || one.stream.state !== "open"));
// After an older server a row of the deleted registration can stay in the file; no app matches it (sessionOnlyThatApp).
export const deleteEnds = (): boolean =>
  app() !== null ||
  (systemd.process === "none" &&
    systemd.token === null &&
    codesWaiting() === 0 &&
    sockets.every((socket) => !socket.browser.open) &&
    answers.every((one) => one.stream.state !== "open") &&
    (seen.rolledBack || (disk.files[APP_SESSIONS] ?? "{}") === "{}"));
