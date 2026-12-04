// How the companion stops agent use (shutdown.ts), with recorded steps: the
// order of one shutdown, the join rules when a second stop comes while one
// is under way (formal/companion F7 and the refused path), and
// `--unpair` from the command line (F6).
import { expect, test } from "bun:test";
import {
  OFFICE_KEEPS_COMPUTER,
  createShutdown,
  forgetPairing,
  unpairCommand,
  type ShutdownSteps,
} from "./shutdown";

type Step = keyof ShutdownSteps;

// Recorded steps. `hold` makes a step wait until the test lets it go, and
// `during` runs inside a step (a pick the closing icon delivers).
function rig(
  over: {
    officeAnswers?: boolean;
    hold?: Step[];
    during?: Partial<Record<Step, () => void>>;
  } = {},
) {
  const events: string[] = [];
  const said: string[] = [];
  const logged: string[] = [];
  // At each closeGrants call, the steps that ran before it.
  const grantsClosed: string[][] = [];
  const held = new Map<Step, () => void>();
  const step = async (name: Step) => {
    events.push(name);
    over.during?.[name]?.();
    if (over.hold?.includes(name))
      await new Promise<void>((resolve) => held.set(name, resolve));
  };
  const steps: ShutdownSteps = {
    unpairOffice: async () => {
      await step("unpairOffice");
      return over.officeAnswers ?? true;
    },
    closeOffice: () => events.push("closeOffice"),
    stopDriver: () => step("stopDriver"),
    closeTray: () => step("closeTray"),
    closeWindows: () => events.push("closeWindows"),
    closeGrants: () => {
      grantsClosed.push([...events]);
    },
    uninstall: () => step("uninstall"),
    removeLock: () => events.push("removeLock"),
    say: async (text) => {
      events.push("say");
      said.push(text);
    },
    log: (line) => logged.push(line),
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
test("forgetting a pairing clears the grants first, then removes the credential", () => {
  const events: string[] = [];
  forgetPairing({
    clearGrants: () => events.push("clearGrants"),
    removeCredential: () => events.push("removeCredential"),
  });
  expect(events).toEqual(["clearGrants", "removeCredential"]);
});

test("a failed grant clear still removes the credential, and the error goes on", () => {
  const events: string[] = [];
  const failure = new Error("disk full");
  let thrown: unknown;
  try {
    forgetPairing({
      clearGrants: () => {
        events.push("clearGrants");
        throw failure;
      },
      removeCredential: () => events.push("removeCredential"),
    });
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBe(failure);
  expect(events).toEqual(["clearGrants", "removeCredential"]);
});

// `isomux-companion --unpair`.
function cli(platform: NodeJS.Platform, lockFree: boolean) {
  const events: string[] = [];
  const said: string[] = [];
  const done = unpairCommand({
    platform,
    takeLock: async () => {
      events.push("takeLock");
      return lockFree;
    },
    stopDriver: async () => {
      events.push("stopDriver");
    },
    uninstall: async () => {
      events.push("uninstall");
    },
    removeLock: () => events.push("removeLock"),
    say: async (text) => {
      events.push("say");
      said.push(text);
    },
  });
  return { done, events, said };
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
