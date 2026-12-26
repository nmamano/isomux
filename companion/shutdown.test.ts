// How the companion stops agent use (shutdown.ts), with recorded steps: the
// order of one shutdown, the join rules when a second stop comes while one
// is under way (formal/companion F7 and the refused path), and
// `--unpair` from the command line (F6). A step that fails stops none of the
// later ones (task 047761b1).
import { expect, test } from "bun:test";
import {
  OFFICE_KEEPS_COMPUTER,
  STILL_PAIRED,
  createShutdown,
  forgetPairing,
  unpairCommand,
  type ShutdownAfter,
  type ShutdownSteps,
} from "./shutdown";

type Step = keyof ShutdownSteps;

// Recorded steps. `hold` makes a step wait until the test lets it go, and
// `during` runs inside a step (a pick the closing icon delivers). A step in
// `fail` throws or rejects with its own name; with logThrows, so does each log
// line.
function rig(
  over: {
    officeAnswers?: boolean;
    credentialGone?: boolean;
    fail?: Step[];
    logThrows?: boolean;
    hold?: Step[];
    during?: Partial<Record<Step, () => void>>;
  } = {},
) {
  const events: string[] = [];
  const said: string[] = [];
  const logged: string[] = [];
  // For each log line, the steps that ran before it.
  const loggedAfter: string[][] = [];
  // At each closeGrants call, the steps that ran before it.
  const grantsClosed: string[][] = [];
  const held = new Map<Step, () => void>();
  const failing = (name: Step) => {
    if (over.fail?.includes(name)) throw new Error(`failed:${name}`);
  };
  const step = async (name: Step) => {
    events.push(name);
    over.during?.[name]?.();
    failing(name);
    if (over.hold?.includes(name))
      await new Promise<void>((resolve) => held.set(name, resolve));
  };
  const steps: ShutdownSteps = {
    unpairOffice: async () => {
      await step("unpairOffice");
      return over.officeAnswers ?? true;
    },
    closeOffice: () => {
      events.push("closeOffice");
      failing("closeOffice");
    },
    stopDriver: () => step("stopDriver"),
    closeTray: () => step("closeTray"),
    closeWindows: () => {
      events.push("closeWindows");
      failing("closeWindows");
    },
    closeGrants: () => {
      grantsClosed.push([...events]);
      failing("closeGrants");
    },
    uninstall: async () => {
      await step("uninstall");
      return over.credentialGone ?? true;
    },
    removeLock: () => {
      events.push("removeLock");
      failing("removeLock");
    },
    say: async (text) => {
      events.push("say");
      said.push(text);
      failing("say");
    },
    log: (line) => {
      logged.push(line);
      loggedAfter.push([...events]);
      if (over.logThrows) throw new Error("failed:log");
    },
    exit: () => events.push("exit"),
  };
  const sd = createShutdown(steps);
  const until = async (ok: () => boolean, what: string) => {
    for (let i = 0; i < 200; i++) {
      if (ok()) return;
      await Bun.sleep(2);
    }
    throw new Error("timed out waiting for " + what);
  };
  return {
    sd,
    events,
    said,
    logged,
    loggedAfter,
    grantsClosed,
    until,
    // Lets a held step go on.
    release: async (name: Step) => {
      await until(() => held.has(name), name);
      held.get(name)!();
    },
    exited: () => until(() => events.includes("exit"), "exit"),
  };
}

test("Stop: no more calls, no driver, no icon, no windows, then the lock goes and the companion exits; nothing is unpaired", async () => {
  const r = rig();
  expect(r.sd.started()).toBe(false);
  void r.sd.shutdown();
  // Set at once: the update and the start read it right after a pick.
  expect(r.sd.started()).toBe(true);
  // So does the socket's close: no more calls, and the driver begins to stop.
  expect(r.events).toEqual(["closeOffice", "stopDriver"]);
  await r.exited();
  expect(r.events).toEqual([
    "closeOffice",
    "stopDriver",
    "closeTray",
    "closeWindows",
    "removeLock",
    "exit",
  ]);
  expect(r.said).toEqual([]);
});

test("Unpair: the office is asked first, then everything stops, and the computer is unpaired after the icon is gone", async () => {
  const r = rig({ officeAnswers: true });
  void r.sd.shutdown({ unpair: true, tellOffice: true });
  await r.exited();
  expect(r.events).toEqual([
    "unpairOffice",
    "closeOffice",
    "stopDriver",
    "closeTray",
    "closeWindows",
    "uninstall",
    "removeLock",
    "exit",
  ]);
  expect(r.said).toEqual([]);
});

test("Unpair with no answer from the office: the member is told to unpair it in Integrations too", async () => {
  const r = rig({ officeAnswers: false });
  void r.sd.shutdown({ unpair: true, tellOffice: true });
  await r.exited();
  expect(r.events).toContain("uninstall");
  expect(r.said).toEqual([OFFICE_KEEPS_COMPUTER]);
  expect(r.logged).toContain(OFFICE_KEEPS_COMPUTER);
  expect(r.events.indexOf("say")).toBeLessThan(r.events.indexOf("exit"));
});

// F7: the Stop closed the office at once, so the joined Unpair cannot tell
// it.
test("an Unpair picked while a Stop is under way joins it: the computer is unpaired, and the member is told the office was not", async () => {
  const r = rig({ hold: ["stopDriver"] });
  const stop = r.sd.shutdown();
  await r.until(() => r.events.includes("stopDriver"), "driver stop");
  const unpair = r.sd.shutdown({ unpair: true, tellOffice: true });
  // One shutdown.
  expect(unpair).toBe(stop);
  await r.release("stopDriver");
  await r.exited();
  expect(r.events.filter((e) => e === "exit")).toHaveLength(1);
  expect(r.events.indexOf("closeTray")).toBeLessThan(
    r.events.indexOf("uninstall"),
  );
  expect(r.events).toContain("removeLock");
  expect(r.said).toEqual([OFFICE_KEEPS_COMPUTER]);
});

// F1 and F7: the icon delivers a pick its helper printed while it closes.
test("an Unpair the closing icon delivers still unpairs", async () => {
  const r: ReturnType<typeof rig> = rig({
    during: {
      closeTray: () => void r.sd.shutdown({ unpair: true, tellOffice: true }),
    },
  });
  void r.sd.shutdown();
  await r.exited();
  expect(r.events.indexOf("closeTray")).toBeLessThan(
    r.events.indexOf("uninstall"),
  );
  expect(r.said).toEqual([OFFICE_KEEPS_COMPUTER]);
});

test("an Unpair joined to an Unpair under way changes nothing: one ask to the office, one uninstall", async () => {
  const r = rig({ hold: ["unpairOffice"] });
  void r.sd.shutdown({ unpair: true, tellOffice: true });
  await r.until(() => r.events.includes("unpairOffice"), "office ask");
  void r.sd.shutdown({ unpair: true, tellOffice: true });
  await r.release("unpairOffice");
  await r.exited();
  expect(r.events.filter((e) => e === "unpairOffice")).toHaveLength(1);
  expect(r.events.filter((e) => e === "uninstall")).toHaveLength(1);
  expect(r.said).toEqual([]);
});

// The start fails because the Stop stopped the driver (driver-daemon.ts
// start); main().catch joins with its error. The member chose to stop: no
// error box.
test("a fatal error that joins a Stop adds no message", async () => {
  const r = rig({ hold: ["stopDriver"] });
  void r.sd.shutdown();
  await r.until(() => r.events.includes("stopDriver"), "driver stop");
  void r.sd.shutdown({ message: "The companion stopped: x" });
  await r.release("stopDriver");
  await r.exited();
  expect(r.said).toEqual([]);
  expect(r.events).not.toContain("uninstall");
});

test("a refused credential that joins a Stop unpairs and says why", async () => {
  const r = rig({ hold: ["stopDriver"] });
  void r.sd.shutdown();
  await r.until(() => r.events.includes("stopDriver"), "driver stop");
  void r.sd.shutdown({ unpair: true, message: "refused" });
  await r.release("stopDriver");
  await r.exited();
  expect(r.events).toContain("uninstall");
  expect(r.said).toEqual(["refused"]);
});

test("the lock: the update's exit joined to a Stop frees it; a Stop joined to the update's exit keeps it for the new version", async () => {
  const stopFirst = rig({ hold: ["stopDriver"] });
  void stopFirst.sd.shutdown();
  await stopFirst.until(
    () => stopFirst.events.includes("stopDriver"),
    "driver stop",
  );
  void stopFirst.sd.shutdown({ keepLock: true });
  await stopFirst.release("stopDriver");
  await stopFirst.exited();
  expect(stopFirst.events).toContain("removeLock");

  const updateFirst = rig({ hold: ["stopDriver"] });
  void updateFirst.sd.shutdown({ keepLock: true });
  await updateFirst.until(
    () => updateFirst.events.includes("stopDriver"),
    "driver stop",
  );
  void updateFirst.sd.shutdown();
  await updateFirst.release("stopDriver");
  await updateFirst.exited();
  expect(updateFirst.events).not.toContain("removeLock");
  // Precondition: it went through to the end.
  expect(updateFirst.events).toContain("closeTray");
});

// F3: a grant prompt answered while the companion stops (the prompt's exit
// read in the same turn as the icon's) must write no grant, also not one
// that brings back the grants an Unpair cleared. The store closes inside the
// first shutdown call, before any step and before any await.
test.each([
  ["Stop", {}],
  ["Unpair", { unpair: true, tellOffice: true }],
  ["refused", { unpair: true, message: "refused" }],
  ["update", { keepLock: true }],
] as const)(
  "%s: the grant store closes at once, before any other step, once",
  async (_name, after) => {
    const r = rig({ hold: ["stopDriver"] });
    void r.sd.shutdown(after);
    expect(r.grantsClosed).toEqual([[]]);
    // A second stop joins: the store is already closed.
    void r.sd.shutdown({ unpair: true, tellOffice: true });
    await r.release("stopDriver");
    await r.exited();
    expect(r.grantsClosed).toHaveLength(1);
    // Precondition: the shutdown went through to the end.
    expect(r.events).toContain("closeWindows");
  },
);

// F5: Unpair and the refused path clear the grants before they remove the
// credential, so a crash between the two leaves a paired computer, never an
// unpaired one with the old grants.
// It never throws, since the refused path calls it in a socket handler: it
// says whether the credential is gone, and logs what failed.
test.each([
  ["both work", [], true],
  ["the clear fails", ["clearGrants"], true],
  ["the removal fails", ["removeCredential"], false],
  ["both fail", ["clearGrants", "removeCredential"], false],
] as const)(
  "forgetting a pairing, %s: the grants first, then the credential, and the result says whether the credential is gone",
  (_name, failing, gone) => {
    for (const logThrows of [false, true]) {
      const events: string[] = [];
      const logged: string[] = [];
      const part = (name: "clearGrants" | "removeCredential") => () => {
        events.push(name);
        if ((failing as readonly string[]).includes(name))
          throw new Error(`failed:${name}`);
      };
      const forgot = forgetPairing({
        clearGrants: part("clearGrants"),
        removeCredential: part("removeCredential"),
        log: (line) => {
          logged.push(line);
          if (logThrows) throw new Error("failed:log");
        },
      });
      expect(events).toEqual(["clearGrants", "removeCredential"]);
      expect(forgot).toBe(gone);
      expect(logged).toHaveLength(failing.length);
      failing.forEach((name, k) =>
        expect(logged[k]).toContain(`failed:${name}`),
      );
    }
  },
);

// Task 047761b1. An error that leaves the shutdown ends the process non-zero,
// and the watchdog or launchd starts the companion again: agents could use the
// computer after a Stop.
const STOP_STEPS = [
  "closeOffice",
  "stopDriver",
  "closeTray",
  "closeWindows",
  "removeLock",
  "exit",
] as const;
const UNPAIR_STEPS = [
  "unpairOffice",
  "closeOffice",
  "stopDriver",
  "closeTray",
  "closeWindows",
  "uninstall",
  "removeLock",
  "exit",
] as const;
const stops: [string, ShutdownAfter, readonly Step[]][] = [
  ["Stop", {}, STOP_STEPS],
  ["Unpair", { unpair: true, tellOffice: true }, UNPAIR_STEPS],
];

test.each(
  stops.flatMap(([name, after, all]) =>
    (["closeGrants", ...all] as Step[])
      .filter((s) => s !== "exit")
      .map((failed) => [name, failed, after, all] as const),
  ),
)(
  "%s with a failed %s: the error is logged, every other step still runs in order, and the companion exits",
  async (_name, failed, after, all) => {
    const r = rig({ fail: [failed] });
    void r.sd.shutdown(after);
    await r.exited();
    expect(r.events.filter((e) => e !== "say")).toEqual([...all]);
    expect(r.grantsClosed).toHaveLength(1);
    expect(
      r.logged.filter((line) => line.includes(`failed:${failed}`)),
    ).toHaveLength(1);
  },
);

test.each(stops)(
  "%s with every step and every log line failing: all steps still run, once, and the companion exits",
  async (_name, after, all) => {
    const r = rig({
      fail: ["closeGrants", ...all.filter((s) => s !== "exit"), "say"],
      logThrows: true,
    });
    void r.sd.shutdown({ message: "a message", ...after });
    await r.exited();
    expect(r.events.filter((e) => e !== "say")).toEqual([...all]);
    // The message was tried.
    expect(r.said).toHaveLength(1);
  },
);

// What the member reads after an Unpair. With the credential kept, the
// companion connects again at its next start, unless the office forgot the
// computer: then the office refuses it, and nothing more is to do. The
// activity log is the member's too, so it states only what came true, once
// the result is in.
const FATAL = "The companion stopped: x";
const REFUSED = "refused";
const menuUnpair = { unpair: true, tellOffice: true };
const refusedStop = { unpair: true, message: REFUSED };
const unpairRows: {
  name: string;
  first: ShutdownAfter;
  joined?: ShutdownAfter[];
  officeAnswers?: boolean;
  gone: boolean;
  said: string[];
  // Which of the two outcome texts the log holds.
  logs?: string;
}[] = [
  {
    name: "Unpair, the office answered, the credential stays: the office refuses it from now on",
    first: menuUnpair,
    gone: false,
    said: [],
  },
  {
    name: "Unpair, no answer, the credential is gone",
    first: menuUnpair,
    officeAnswers: false,
    gone: true,
    said: [OFFICE_KEEPS_COMPUTER],
    logs: OFFICE_KEEPS_COMPUTER,
  },
  {
    name: "Unpair, no answer, the credential stays",
    first: menuUnpair,
    officeAnswers: false,
    gone: false,
    said: [STILL_PAIRED],
    logs: STILL_PAIRED,
  },
  {
    name: "Unpair joined to a Stop, the credential stays",
    first: {},
    joined: [menuUnpair],
    gone: false,
    said: [STILL_PAIRED],
    logs: STILL_PAIRED,
  },
  {
    name: "Unpair joined to a fatal error, the credential is gone",
    first: { message: FATAL },
    joined: [menuUnpair],
    gone: true,
    said: [FATAL],
    logs: OFFICE_KEEPS_COMPUTER,
  },
  {
    name: "Unpair joined to a fatal error, the credential stays",
    first: { message: FATAL },
    joined: [menuUnpair],
    gone: false,
    said: [STILL_PAIRED],
    logs: STILL_PAIRED,
  },
  {
    name: "refused, the credential stays",
    first: refusedStop,
    gone: false,
    said: [REFUSED],
  },
  {
    name: "refused joined to a Stop, the credential stays",
    first: {},
    joined: [refusedStop],
    gone: false,
    said: [REFUSED],
  },
  {
    name: "refused, then Unpair, both joined to a Stop, the credential stays",
    first: {},
    joined: [refusedStop, menuUnpair],
    gone: false,
    said: [REFUSED],
  },
  {
    name: "Unpair, then refused, both joined to a Stop, the credential stays",
    first: {},
    joined: [menuUnpair, refusedStop],
    gone: false,
    said: [REFUSED],
  },
];
test.each(unpairRows.map((row) => [row.name, row] as const))(
  "what the member is told: %s",
  async (_name, row) => {
    const r = rig({
      officeAnswers: row.officeAnswers,
      credentialGone: row.gone,
      hold: ["stopDriver"],
    });
    void r.sd.shutdown(row.first);
    await r.until(() => r.events.includes("stopDriver"), "driver stop");
    for (const after of row.joined ?? []) void r.sd.shutdown(after);
    await r.release("stopDriver");
    await r.exited();
    expect(r.events).toContain("uninstall");
    expect(r.said).toEqual(row.said);
    const outcomes = r.logged.flatMap((line, i) =>
      line === STILL_PAIRED || line === OFFICE_KEEPS_COMPUTER
        ? [{ line, known: r.loggedAfter[i]?.includes("uninstall") }]
        : [],
    );
    expect(outcomes).toEqual(row.logs ? [{ line: row.logs, known: true }] : []);
  },
);

test("an Unpair whose uninstall fails with no result counts as still paired", async () => {
  const r = rig({ officeAnswers: false, fail: ["uninstall"] });
  void r.sd.shutdown(menuUnpair);
  await r.exited();
  expect(r.said).toEqual([STILL_PAIRED]);
});

// `isomux-companion --unpair`.
type CliStep = "takeLock" | "stopDriver" | "uninstall" | "removeLock" | "say";
function cli(
  platform: NodeJS.Platform,
  lockFree: boolean,
  over: { fail?: CliStep; credentialGone?: boolean } = {},
) {
  const events: string[] = [];
  const said: string[] = [];
  const logged: string[] = [];
  const step = (name: CliStep) => {
    events.push(name);
    if (over.fail === name) throw new Error(`failed:${name}`);
  };
  const done = unpairCommand({
    platform,
    takeLock: async () => {
      step("takeLock");
      return lockFree;
    },
    stopDriver: async () => {
      step("stopDriver");
    },
    uninstall: async () => {
      step("uninstall");
      return over.credentialGone ?? true;
    },
    removeLock: () => step("removeLock"),
    say: async (text) => {
      said.push(text);
      step("say");
    },
    log: (line) => logged.push(line),
  });
  return { done, events, said, logged };
}

test.each(["win32", "darwin"] as const)(
  "%s: --unpair while a companion runs removes nothing and tells the member",
  async (platform) => {
    const refused = cli(platform, false);
    await refused.done;
    expect(refused.events).toEqual(["takeLock", "say"]);
    // Not the unpaired message.
    const unpaired = cli(platform, true);
    await unpaired.done;
    expect(refused.said).toHaveLength(1);
    expect(unpaired.said).toHaveLength(1);
    expect(refused.said[0]).not.toBe(unpaired.said[0]);
  },
);

test.each([
  ["win32", ["takeLock", "uninstall", "removeLock"]],
  ["darwin", ["takeLock", "stopDriver", "uninstall", "removeLock"]],
] as const)(
  "%s: --unpair with no companion running takes the lock, unpairs, then frees the lock",
  async (platform, order) => {
    const r = cli(platform, true);
    await r.done;
    expect(r.events.filter((e) => e !== "say")).toEqual([...order]);
    expect(r.said).toHaveLength(1);
  },
);

test.each(["stopDriver", "uninstall", "removeLock", "say"] as const)(
  "--unpair with a failed %s: the error is logged, and the other steps still run",
  async (failed) => {
    const r = cli("darwin", true, { fail: failed });
    await r.done;
    expect(r.events).toEqual([
      "takeLock",
      "stopDriver",
      "uninstall",
      "removeLock",
      "say",
    ]);
    expect(r.logged.filter((l) => l.includes(`failed:${failed}`))).toHaveLength(
      1,
    );
    // An uninstall with no result counts as still paired.
    if (failed === "uninstall") expect(r.said).toEqual([STILL_PAIRED]);
    else expect(r.said).not.toEqual([STILL_PAIRED]);
  },
);

test("--unpair that cannot remove the credential says that the computer is still paired", async () => {
  const r = cli("win32", true, { credentialGone: false });
  await r.done;
  expect(r.events).toContain("removeLock");
  expect(r.said).toEqual([STILL_PAIRED]);
});

// main().catch tells the member. With no lock, a companion may run.
test("--unpair whose lock check fails removes nothing, and the error goes on", async () => {
  const r = cli("win32", true, { fail: "takeLock" });
  let thrown: unknown;
  await r.done.catch((error: unknown) => (thrown = error));
  expect((thrown as Error).message).toBe("failed:takeLock");
  expect(r.events).toEqual(["takeLock"]);
});
