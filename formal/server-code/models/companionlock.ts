// The companions of one Windows computer: the real lock (companion/lock.ts), the real self-update (update.ts) with its hand-over, the real
// shutdown (shutdown.ts) and the real check of the scheduled task, for up to three processes that run by turns.
// formal/companion/Companion.tla has the same protocol (Upd and Task): OneCompanion, and StopWins for an update.
// Left out: what two processes do between two file steps of one takeLock (F2 in formal/companion/README.md): a run up to the next await is
// one step here. Also the Mac, a failed download, and the pairing, the calls and the prompts (they are in companioncore).
// Assumptions of that README: the watchdog starts the installed binary (A7), the member stops only when no other start is under way (A8),
// and a crash after the stop ends its promise, because the watchdog starts the companion again (A5).
import {
  endedWithoutStop,
  releaseLock,
  takeLock,
} from "../../../companion/lock.ts";
import { createShutdown, unpairCommand } from "../../../companion/shutdown.ts";
import { createUpdater } from "../../../companion/update.ts";
import { modelClock } from "../stand-ins/clock.ts";
import { computer, naps } from "../stand-ins/computer.ts";
import { disk, stamps } from "../stand-ins/fs.ts";
import { Headers } from "../stand-ins/globals.ts";

// The configuration.
const MAX_STEPS: number = 9;
const MAX_PROCS: number = 3;
const MEMBER_STARTS: number = 1; // after the first
const UPDATES: number = 1;
const MAX_CRASHES: number = 1;
const TASK: boolean = false; // the scheduled task looks for a companion that ended with no stop
const SPAWN_FAILS: boolean = false; // the new version does not start
const TIME_PASSES: boolean = false; // a minute passes: a wait ends, a hand-over file is stale
const UNPAIR_COMMAND: boolean = false; // isomux-companion --unpair

type Slot = 0 | 1 | 2;
type Proc = {
  pid: number;
  build: string;
  state: "starts" | "waits" | "runs" | "ended";
  cli: boolean;
  icon: boolean;
  pick: boolean;
  held: boolean;
  connected: boolean;
  updating: boolean;
  gates: { what: string; go: () => void }[];
  shutdown: any;
  restart: boolean;
};
const HOME = "/c";
const EXE = "/c/isomux-companion.exe";
const quiet = () => {};

let steps = 0;
let started = 0;
let updates = 0;
let crashes = 0;
let procs: Proc[] = [];
let stopped = false; // the member selected Stop agent use, and started none since
let excused = false; // a crash after that (A5)
let minutes = 0;
let commands = 0;
let lastNap: Record<number, string> = {};
let faults = { start: false, unpair: false };
let seen = {
  updated: false,
  stopInUpdate: false,
  restarted: false,
  byTask: false,
  waited: false,
  noStart: false,
  unpaired: false,
};

computer.alive = [];
stamps.on = true;
disk.files = {
  ...disk.files,
  [HOME + "/office.json"]: JSON.stringify({
    origin: "https://office.x",
    credential: "c",
  }),
  [EXE]: "old",
};

const change = (pid: number, next: Partial<Proc>) => {
  procs = procs.map((one) => (one.pid === pid ? { ...one, ...next } : one));
};
const of = (pid: number) => procs.find((one) => one.pid === pid)!;
const gate = (pid: number, what: string) =>
  new Promise<void>((go) => {
    change(pid, { gates: [...of(pid).gates, { what, go }] });
  });
const born = (cli = false) => {
  if (procs.length === MAX_PROCS) return;
  const pid = 11 + procs.length;
  procs = [
    ...procs,
    {
      pid,
      build: "",
      state: "starts",
      cli,
      icon: false,
      pick: false,
      held: false,
      connected: false,
      updating: false,
      gates: [],
      shutdown: null,
      restart: false,
    },
  ];
};
const ends = (pid: number, code: number) => {
  if (of(pid).state === "ended") return;
  computer.alive = computer.alive.filter((one) => one !== pid);
  naps.waiting = naps.waiting.filter((one) => one.pid !== pid);
  change(pid, {
    state: "ended",
    icon: false,
    held: false,
    connected: false,
    gates: [],
    restart: code !== 0,
  });
};
// The menu's pick reaches the companion.
const reads = (pid: number) => {
  if (!of(pid).pick) return;
  change(pid, { pick: false });
  void of(pid).shutdown.shutdown();
};
const FILE = HOME + "/office.json";
const command = (pid: number) =>
  void unpairCommand({
    platform: "win32",
    takeLock: async () => {
      const took = await takeLock(HOME, { log: quiet });
      if (took) change(pid, { held: true });
      return took;
    },
    stopDriver: async () => {},
    uninstall: async () => {
      if (procs.some((one) => one.connected))
        faults = { ...faults, unpair: true };
      if (procs.every((one) => one.pid === pid || one.state === "ended"))
        seen = { ...seen, unpaired: true };
      const { [FILE]: _credential, ...rest } = disk.files;
      disk.files = rest;
      return true;
    },
    removeLock: () => {
      releaseLock(HOME, quiet);
      change(pid, { held: false });
    },
    say: async () => {},
    log: quiet,
  }).then(() => ends(pid, 0));
const run = (pid: number) => {
  change(pid, { state: "waits", build: disk.files[EXE] });
  computer.alive = [...computer.alive, pid];
  if (of(pid).cli) return command(pid);
  void takeLock(HOME, { log: quiet }).then((took: boolean) => {
    if (of(pid).state === "ended") return;
    if (!took) return ends(pid, 0);
    // With no credential it asks for a pairing key.
    change(pid, {
      state: "runs",
      held: true,
      icon: true,
      connected: FILE in disk.files,
    });
    // It connects with its credential.
    if (stopped && !excused && of(pid).connected)
      faults = { ...faults, start: true };
    if (of(pid).build === "new") seen = { ...seen, updated: true };
    change(pid, {
      shutdown: createShutdown({
        unpairOffice: async () => false,
        closeOffice: () => change(pid, { connected: false }),
        stopDriver: () => gate(pid, "driver"),
        closeTray: () => closeTray(pid),
        closeWindows: quiet,
        closeGrants: quiet,
        uninstall: async () => true,
        removeLock: () => {
          releaseLock(HOME, quiet);
          change(pid, { held: false });
        },
        say: async () => {},
        log: quiet,
        exit: () => ends(pid, 0),
      }),
    });
  });
};
// tray.close(): each pick that the helper printed is handed over before it resolves.
const closeTray = async (pid: number) => {
  if (!of(pid).icon) return;
  await gate(pid, "tray");
  reads(pid);
  change(pid, { icon: false });
};
const checkForUpdate = (pid: number) => {
  change(pid, { updating: true });
  const updater = createUpdater({
    origin: "https://office.x",
    credential: () => "c",
    build: of(pid).build,
    target: "windows-x64",
    platform: "win32",
    installedPath: EXE,
    execPath: EXE,
    lockDir: HOME,
    drain: async () => {},
    undrain: quiet,
    closeOffice: () => change(pid, { connected: false }),
    stopDriver: () => gate(pid, "driver"),
    closeTray: () => closeTray(pid),
    stopped: () => of(pid).shutdown.started(),
    spawn: () => {
      if (SPAWN_FAILS) {
        seen = { ...seen, noStart: true };
        throw new Error("not started");
      }
      born();
    },
    exit: () => void of(pid).shutdown.shutdown({ keepLock: true }),
    log: quiet,
    fetch: (async () => {
      let sent = false;
      return {
        status: 200,
        headers: new Headers({ etag: '"new"' }),
        body: {
          getReader: () => ({
            read: async () =>
              sent
                ? { done: true }
                : ((sent = true),
                  {
                    done: false,
                    value: { byteLength: 3, toString: () => "new" },
                  }),
            cancel: quiet,
          }),
        },
      };
    }) as never,
    runBuild: async () => "new",
    now: () => 1,
  });
  updater.check().catch(() => ends(pid, 1)); // main.ts: a rejection that nobody takes ends the companion
};

const step = (possible: boolean, make: () => unknown) => {
  if (steps === MAX_STEPS || !possible) return;
  if (make() !== false) steps = steps + 1;
};
const as = (pid: number, make: () => void) => {
  computer.pid = pid;
  make();
};
// The member signs in or starts the companion by hand.
export const memberStarts = () =>
  step(started <= MEMBER_STARTS && procs.length < MAX_PROCS, () => {
    started = started + 1;
    stopped = false;
    excused = false;
    born();
  });
export const boots = (which: Slot) =>
  step(procs[which]?.state === "starts", () =>
    as(procs[which].pid, () => run(procs[which].pid)),
  );
export const napEnds = (which: Slot) =>
  step(naps.waiting[which] !== undefined, () => {
    const one = naps.waiting[which];
    const naps2 = naps.waiting.filter((other) => other !== one);
    const before = JSON.stringify([
      minutes,
      computer.alive,
      computer.locks,
      disk.files,
    ]);
    if (before === lastNap[one.pid]) return false; // nothing changed since its last look
    lastNap = { ...lastNap, [one.pid]: before };
    naps.waiting = naps2;
    seen = { ...seen, waited: true };
    as(one.pid, one.wake);
  });
// A minute passes: the 30 s of a hand-over, the 3 s for the OS lock, and the minute in which a hand-over file counts.
export const minute = () =>
  step(TIME_PASSES && minutes < 1, () => {
    minutes = minutes + 1;
    modelClock.now = modelClock.now + 61000;
  });
export const update = (which: Slot) =>
  step(
    updates < UPDATES &&
      procs[which]?.state === "runs" &&
      procs[which].build === "old" &&
      procs[which].connected &&
      !procs[which].updating &&
      !procs[which].shutdown.started(),
    () => {
      updates = updates + 1;
      as(procs[which].pid, () => checkForUpdate(procs[which].pid));
    },
  );
// The driver has stopped, or the icon is closed: the first wait of the process ends, or a later one.
export const goOn = (which: Slot, last: boolean) =>
  step(
    procs[which] !== undefined && procs[which].gates.length > (last ? 1 : 0),
    () => {
      const { pid, gates } = procs[which];
      const one = last ? gates[gates.length - 1] : gates[0];
      change(pid, { gates: gates.filter((other) => other !== one) });
      as(pid, one.go);
    },
  );
// A start under way (A8): a process before its lock, or a crashed one that the watchdog starts again.
const startUnderWay = () =>
  procs.some(
    (one) =>
      !one.cli && (["starts", "waits"].includes(one.state) || one.restart),
  );
// Stop agent use in the menu of a visible icon. The helper prints the pick; the companion reads it now or later.
export const pickStop = (which: Slot, now: boolean) =>
  step(
    procs[which]?.icon === true &&
      procs[which].shutdown !== null &&
      !procs[which].pick &&
      (!stopped || excused) &&
      !startUnderWay(),
    () => {
      const { pid, updating } = procs[which];
      stopped = true;
      excused = false; // a new request: only a crash after it counts
      if (updating) seen = { ...seen, stopInUpdate: true };
      change(pid, { pick: true });
      if (now) as(pid, () => reads(pid));
    },
  );
// A crash; on Windows the watchdog can die with its child (KillTree), and then only the scheduled task is left.
export const crash = (which: Slot, withWatchdog: boolean) =>
  step(
    crashes < MAX_CRASHES &&
      (TASK || !withWatchdog) &&
      ["waits", "runs"].includes(procs[which]?.state ?? ""),
    () => {
      crashes = crashes + 1;
      if (stopped) excused = true;
      ends(procs[which].pid, procs[which].cli || withWatchdog ? 0 : 1);
    },
  );
export const watchdog = (which: Slot) =>
  step(procs[which]?.restart === true && procs.length < MAX_PROCS, () => {
    change(procs[which].pid, { restart: false });
    seen = { ...seen, restarted: true };
    born();
  });
// Windows' scheduled task: a start that goes on only when the last companion ended with no stop.
export const taskLooks = () =>
  step(TASK && procs.length < MAX_PROCS && procs.length > 0, () => {
    computer.pid = 99;
    if (!endedWithoutStop(HOME)) return false;
    seen = { ...seen, byTask: true };
    born();
  });

export const unpairByCommand = () =>
  step(UNPAIR_COMMAND && commands < 1 && procs.length < MAX_PROCS, () => {
    commands = commands + 1;
    born(true);
  });

export const oneCompanion = (): boolean =>
  procs.filter((one) => one.held).length <= 1;
export const stopWins = (): boolean => !faults.start;
// The command takes no credential away under a companion that runs with it (F6).
export const unpairAlone = (): boolean => !faults.unpair;
// A companion that holds the lock is the one that companion.pid names.
export const pidNamesHolder = (): boolean =>
  procs.every(
    (one) =>
      !one.held || disk.files[HOME + "/companion.pid"] === String(one.pid),
  );
