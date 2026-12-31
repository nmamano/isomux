// A public app: the real switch and door of server/app-public.ts, the real move into and out of the sandbox with its waits
// (server/app-isolation.ts), the real publish and unpublish routes with the second authorization, the real front door for a stranger and the
// real socket relay with its recheck, the real boot passes (bootApps of server/office-apps.ts), the real supervisor router with its check of
// each start, the real registry, token store and members. formal/apps/Apps.tla has the same rules with PublicOn: StrangerOnlyPublic,
// PublishByOwner, SandboxNoCalls, UnitFitsRecord, OnlyWhoMayRun, KilledOrRemovedEnds (its app) and StrangersRechecked.
// App sessions, app calls and owner changes are three other models: appsessions, appcalls, appowner.
import { freezeAppHostDomain } from "../../../server/app-domain.ts";
import { handleAppHostRequest } from "../../../server/app-hosts.ts";
import {
  recheckOpenAppConnections,
  retireAppRegistration,
  _testResetAppLifecycles,
} from "../../../server/app-lifecycle.ts";
import { appRegistry } from "../../../server/app-registry.ts";
import { appIdentityFromToken, appTokens } from "../../../server/app-tokens.ts";
import { _testResetWsRelay } from "../../../server/app-ws-relay.ts";
import {
  bootApps,
  keepAppOff,
  provisionAppToken,
  publicApps,
  refuseAppThatMayNotRun,
  stopAppsThatMayNotRun,
  updateAppOwner,
  _testResetPublicApps,
} from "../../../server/office-apps.ts";
import { appSupervisor } from "../../../server/office-managers.ts";
import { appsHandlers } from "../../../server/routes/handlers/apps.ts";
import {
  claimUser,
  deleteUserById,
  getUserById,
  updateUserById,
} from "../../../server/users.ts";
import { dials, fetches, request } from "../stand-ins/app-net.ts";
import { sandboxTest, sleeper } from "../stand-ins/apps-outside.ts";
import { modelClock } from "../stand-ins/clock.ts";
import { broken } from "../stand-ins/fs.ts";
import { Response } from "../stand-ins/globals.ts";
import { modelSupervisor, systemd, watcher } from "../stand-ins/systemd.ts";

// The configuration.
const MAX_STEPS: number = 7;
const PUBLIC: boolean = false; // the app is public in its sandbox at the start
const PUBLISHERS: string = "olga";
const CHANGES: string = ""; // start stop demote pack remove signOut deleteApp
const STRANGERS: string = "http"; // http, socket
const CALLS: boolean = false; // the app calls the office with its last token
const FAILED_WRITES: number = 0;
const RESTARTS: number = 0;
const OLDER: boolean = false; // an older server, which knows no isolated app, runs its boot passes in between

type Member = "olga" | "max";
type Change =
  "start" | "stop" | "demote" | "pack" | "remove" | "signOut" | "deleteApp";
type Socket = { relay: any; browser: { open: boolean }; created: number };
const NO_APPS: any = { areas: { logs: "read" }, agentCeiling: "office" };
const users = {
  olga: claimUser("olga", { role: "owner" }),
  max: claimUser("max", { role: "owner" }),
};

let steps = 0;
let restarts = 0;
let writes = 0;
let signedIn = { olga: true, max: true };
let publishing: { by: Member } | null = null;
let lastToken: string | null = null; // the token that the app's process read at its start
let probe: ((refusal: string | null) => void) | null = null;
let sockets: Socket[] = [];
let holds = PUBLIC; // an office owner's publish holds, and no off came since
let offLost = false; // the last off was not saved, and a restart forgot it
let kept = false; // a switch kept the app with a removed member
let faults = { stranger: false, publisher: false, call: false, recheck: false };
let seen = {
  frame: false,
  refused: "",
  offForgotten: false,
  plain: false,
  switchKept: false,
};

const quiet = () => {};
const app = () => appRegistry.get("hello");
const runs = () => systemd.process !== "none";
const idOf = (who: Member) => users[who].id;
const mayRun = (id: string | null) => {
  const user = id === null ? undefined : getUserById(id);
  return user !== undefined && (user.role === "owner" || !user.pack);
};
const isOwner = (who: Member) => getUserById(idOf(who))?.role === "owner";

const handlers = appsHandlers({
  appHostingUnsupportedReason: () => null,
  get: (name: string) => appRegistry.get(name),
  update: (name: string, change: object) => appRegistry.update(name, change),
  remove: (name: string) => appRegistry.remove(name),
  publicApps: {
    publish: (...args: [string, number, () => boolean]) =>
      publicApps.publish(...args),
    unpublish: (...args: [string, any]) => publicApps.unpublish(...args),
  },
  start: (name: string) => {
    refuseAppThatMayNotRun(name);
    appSupervisor.start(name);
  },
  stop: (name: string) => {
    appSupervisor.stop(name);
    keepAppOff(name);
  },
  keepOff: (name: string) => keepAppOff(name),
  teardown: (name: string) => appSupervisor.teardown(name),
  retireRegistration: (record: any) => retireAppRegistration(record),
  invalidateRegistration: quiet,
  revokeToken: (name: string) => appTokens.revoke(name),
  registrationGeneration: () => 1,
  limiter: { forget: quiet },
  thumbnails: { removeRegistration: quiet },
  states: (names: string[]) => appSupervisor.states(names),
  publicUrl: () => null,
  shortUrl: () => null,
  announce: quiet,
  announceRemoved: quiet,
} as never);
// The kernel's list of who owns a port is not in the model: the app owns its port.
const { appUid: _appUid, ...frontDoor } = appSupervisor as any;
const hostDeps = (upgrade?: (relay: any) => void): any => ({
  supervisor: frontDoor,
  client: () => "c",
  canAccess: () => false,
  memberName: () => null,
  proxySecretFor: () => "s",
  door: (record: any) => publicApps.door(record),
  prove: (record: any) => publicApps.prove(record),
  upgrade: (_req: unknown, data: { relay: any }) => {
    upgrade?.(data.relay);
    return true;
  },
});
const HEADERS = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

// The live test of the sandbox (IsolationHost.probe).
sandboxTest.probe = () =>
  new Promise((answer) => {
    probe = answer;
  });
freezeAppHostDomain();
{
  const record = appRegistry.register({
    name: "hello",
    command: "serve",
    cwd: "/home/model/work",
    userId: idOf("max"),
    username: "max",
    createdBy: "max",
  });
  provisionAppToken(record);
  modelSupervisor.install(record);
  lastToken = systemd.token;
  if (PUBLIC) {
    modelSupervisor.stop("hello");
    const open = appRegistry.update("hello", { isolated: true, public: true })!;
    appTokens.revoke("hello");
    modelSupervisor.removeToken("hello");
    modelSupervisor.regenerate(open);
    modelSupervisor.start("hello");
    lastToken = null;
  }
}
// A new process reads the token file of its unit; a stop ends each open connection of the app.
watcher.ran = () => {
  lastToken = systemd.token;
  sockets = [];
};
watcher.ended = () => {
  sockets = [];
};

const step = (allowed: boolean, make: () => unknown) => {
  if (steps === MAX_STEPS || !allowed) return;
  if (make() !== false) steps = steps + 1;
};
const reached = (created: number) => {
  const inBox = systemd.process === "iso";
  faults = {
    ...faults,
    stranger:
      faults.stranger ||
      created !== app()?.createdAt ||
      !inBox ||
      !(holds || offLost),
  };
  if (!holds && offLost) seen = { ...seen, offForgotten: true };
};
const openSockets = () => sockets.filter((socket) => socket.browser.open);

export const publish = (by: Member) =>
  step(
    PUBLISHERS.includes(by) &&
      publishing === null &&
      app() !== null &&
      runs() &&
      signedIn[by] &&
      isOwner(by),
    () => {
      const id = idOf(by);
      publishing = { by };
      offSince = false;
      // As the executor makes it: the session, the member record and the route's officeOwner guard again (server/routes/executor.ts).
      const authorizeAgain = () =>
        signedIn[by] && getUserById(id)?.role === "owner"
          ? { identity: {} }
          : { refusal: { kind: "error", status: 403, code: "forbidden" } };
      void (
        handlers["apps.publish"]({
          params: { name: "hello" },
          body: { createdAt: app()!.createdAt },
          identity: {},
          authorizeAgain,
        } as never) as Promise<any>
      ).then((result) => {
        publishing = null;
        if (result.kind === "error") seen = { ...seen, refused: result.code };
      });
    },
  );
// The registry write that opens the app: the moment that counts for PublishByOwner.
let offSince = false; // an off came while a publish waits
const update = appRegistry.update;
appRegistry.update = (name, change) => {
  const done = update(name, change);
  if (change.public === true && done) {
    if (publishing && !(signedIn[publishing.by] && isOwner(publishing.by)))
      faults = { ...faults, publisher: true };
    holds = !offSince;
    offLost = false;
  }
  return done;
};
export const tested = (good: boolean) =>
  step(probe !== null, () => {
    const answer = probe!;
    probe = null;
    answer(good ? null : "no sandbox");
  });
// Half a second of the watch, or all of it.
export const tick = () =>
  step(sleeper.wakes.length > 0, () => {
    modelClock.now = modelClock.now + 10001;
    const [wake, ...rest] = sleeper.wakes;
    sleeper.wakes = rest;
    wake();
  });
export const unpublish = (saved: boolean) =>
  step(
    (app()?.public === true ||
      app()?.isolated === true ||
      publishing !== null) &&
      (saved || (writes < FAILED_WRITES && app()?.public === true)),
    () => {
      holds = false;
      offLost = false;
      offSince = publishing !== null;
      if (!saved) {
        writes = writes + 1;
        broken.file = "apps.json";
      }
      void (
        handlers["apps.unpublish"]({
          params: { name: "hello" },
          body: null,
          identity: {},
        } as never) as Promise<unknown>
      ).then(quiet);
      broken.file = "";
    },
  );

export const strangerGets = () =>
  step(STRANGERS.includes("http") && app() !== null, () => {
    void handleAppHostRequest(
      request("https://hello.office.x/", HEADERS),
      hostDeps(),
    );
    const [came] = fetches.waiting;
    fetches.waiting = [];
    if (!came) return false;
    came.answer(new Response(null, { status: 204 })); // a short answer; a long one ends as a socket does (closeStrangers)
    // For 1.5 s the door trusts an earlier proof of the sandbox (DOOR_PROOF_MS): the request of an app that stopped reaches nobody.
    if (!runs()) return;
    reached(app()!.createdAt);
  });
export const strangerOpens = () =>
  step(
    STRANGERS.includes("socket") &&
      app() !== null &&
      runs() &&
      dials.waiting.length + sockets.length === 0,
    () => {
      const browser = { open: false };
      const created = app()!.createdAt;
      const close = () => {
        browser.open = false;
      };
      const opened = (relay: any) => {
        browser.open = true;
        sockets = [...sockets, { relay, browser, created }];
        relay.attachBrowser({
          getBufferedAmount: () => 0,
          send: () => 1,
          close,
          terminate: close,
        });
      };
      void handleAppHostRequest(
        request("https://hello.office.x/", {
          ...HEADERS,
          upgrade: "websocket",
        }),
        hostDeps(opened),
      );
      if (dials.waiting.length === 0) return false;
    },
  );
export const appAnswers = () =>
  step(dials.waiting.length > 0, () => {
    const [waiting] = dials.waiting;
    dials.waiting = [];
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
export const strangerFrame = () =>
  step(openSockets().length > 0 && runs(), () => {
    openSockets()[0].relay.browserMessage("x");
    reached(openSockets()[0].created);
    seen = { ...seen, frame: seen.frame || holds };
  });
// The recheck of each open socket, on its timer or after an announcement.
const recheck = () => {
  recheckOpenAppConnections();
  sockets = openSockets();
  if (
    sockets.length > 0 &&
    (app() === null ||
      app()!.public !== true ||
      publicApps.door(app()!) !== "open")
  )
    faults = { ...faults, recheck: true };
};
export const timer = () => step(openSockets().length > 0, recheck);

export const appCalls = () =>
  step(CALLS && runs() && lastToken !== null, () => {
    if (
      appIdentityFromToken(lastToken!) !== null &&
      (app()?.isolated === true || systemd.process === "iso")
    )
      faults = { ...faults, call: true };
  });

export const change = (kind: Change) => {
  const record = app();
  const max = getUserById(idOf("max"));
  const possible =
    CHANGES.includes(kind) &&
    ((kind === "start" && record !== null && !runs()) ||
      ((kind === "stop" || kind === "deleteApp") &&
        record !== null &&
        (kind === "deleteApp" || runs())) ||
      (kind === "demote" && max?.role === "owner") ||
      (kind === "pack" && max?.role === "member" && !max.pack) ||
      (kind === "remove" && max !== undefined) ||
      (kind === "signOut" && signedIn.olga));
  step(possible, () => {
    if (kind === "start" || kind === "stop" || kind === "deleteApp") {
      const route =
        kind === "start"
          ? "apps.start"
          : kind === "stop"
            ? "apps.stop"
            : "apps.delete";
      const result: any = handlers[route]({
        params: { name: "hello" },
        body: null,
        identity: {},
      } as never);
      if (result.kind === "error") return false;
      sockets = kind === "start" ? sockets : [];
      if (kind === "deleteApp") {
        holds = false;
        offLost = false;
      }
    } else if (kind === "demote")
      updateUserById(idOf("max"), { role: "member" });
    else if (kind === "pack") {
      updateUserById(idOf("max"), { pack: NO_APPS });
      stopAppsThatMayNotRun((one) => one.userId === idOf("max"));
    } else if (kind === "signOut") signedIn = { ...signedIn, olga: false };
    else {
      // The short form of the removal: the pass of the app to the heir, the record, the stop of an app that stayed (the whole one is in appowner).
      if (record?.userId === idOf("max")) {
        try {
          if (!appSupervisor.provablyNotRunning("hello"))
            appSupervisor.stop("hello");
          updateAppOwner("hello", { userId: idOf("olga"), username: "olga" });
        } catch {
          kept = true;
          seen = { ...seen, switchKept: true };
        }
      }
      deleteUserById(idOf("max"));
      signedIn = { ...signedIn, max: false };
      stopAppsThatMayNotRun((one) => one.userId === idOf("max"));
    }
    if (kind !== "start" && kind !== "stop" && kind !== "deleteApp") {
      if (!runs()) sockets = [];
      recheck();
    }
  });
};

const cut = () => {
  if (app()?.public === true && !holds) offLost = true;
  restarts = restarts + 1;
  publishing = null;
  offSince = false;
  probe = null;
  sleeper.wakes = [];
  dials.waiting = [];
  fetches.waiting = [];
  sockets = [];
  _testResetAppLifecycles();
  _testResetWsRelay();
  _testResetPublicApps();
};
const boot = () =>
  void bootApps({
    step: ((_name: string, run: () => unknown) => run()) as never,
    appSecrets: { sync: async () => {}, syncNow: quiet } as never,
  });
export const restart = () =>
  step(restarts < RESTARTS, () => {
    cut();
    boot();
  });
// The server dies between two writes of a move: right after the record says isolated, or right after it says plain.
export const dieInMove = () =>
  step(
    restarts < RESTARTS &&
      (probe !== null || (app()?.isolated === true && publishing === null)),
    () => {
      const into = app()?.isolated !== true;
      if (!into && app()?.public === true)
        appRegistry.update("hello", { public: false });
      modelSupervisor.stop("hello");
      appRegistry.update("hello", { isolated: into });
      cut();
      boot();
    },
  );
// A restart into an older server and back: its token pass gives each app a token and writes a plain unit for one whose unit does not carry it.
export const olderServer = () =>
  step(OLDER && restarts < RESTARTS && app() !== null, () => {
    cut();
    const record = app()!;
    const { isolated: _isolated, ...plain } = record;
    if (systemd.unit !== "plain") modelSupervisor.regenerate(plain);
    modelSupervisor.provisionToken(
      "hello",
      appTokens.mint("hello", record.userId),
    );
    if (runs()) modelSupervisor.restart("hello");
    if (record.isolated && systemd.process === "plain")
      seen = { ...seen, plain: true };
    boot();
  });

export const strangerOnlyPublic = (): boolean => !faults.stranger;
export const publishByOwner = (): boolean => !faults.publisher;
export const sandboxNoCalls = (): boolean => !faults.call;
export const strangersRechecked = (): boolean => !faults.recheck;
export const unitFitsRecord = (): boolean =>
  app() === null ||
  !runs() ||
  (systemd.process === "iso") === (app()!.isolated === true);
export const onlyWhoMayRun = (): boolean =>
  app() === null || !runs() || mayRun(app()!.userId);
export const removedOwnerStopped = (): boolean =>
  getUserById(idOf("max")) !== undefined ||
  app()?.userId !== idOf("max") ||
  (kept && !runs());
