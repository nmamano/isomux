// Task 09e2ea81: the office sets a member's browser access setting through
// the extension (the Apply of a browser-access ask). BrowserExtensionService
// .setAccess sends one setAccess frame on that browser's own socket and
// answers by the extension's setAccessResult: "set", "access_changed" (the
// extension's access was no longer `from`), or "timeout" when no answer came
// within SET_ACCESS_ANSWER_MS. It sends nothing to a browser that is not the
// member's, offline, or on an extension older than
// EXTENSION_SET_ACCESS_PACKAGE.
import { afterEach, expect, jest, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  BrowserExtensionService,
  type ExtensionWsData,
} from "./browser-extension-service";
import { BrowserExtensionStore } from "./browser-extension-store";
import {
  EXTENSION_SET_ACCESS_PACKAGE,
  SET_ACCESS_ANSWER_MS,
  type BrowserAccess,
  type Fields,
} from "../shared/browser-extension-protocol";

const origin = "chrome-extension://" + "a".repeat(32);
const MINE_OFF: BrowserAccess = {
  agents: "mine",
  members: [],
  openTabs: false,
};
const MINE_ON: BrowserAccess = { agents: "mine", members: [], openTabs: true };
const OFFICE_ON: BrowserAccess = {
  agents: "office",
  members: [],
  openTabs: true,
};

const cleanup: (() => void)[] = [];
afterEach(() => {
  jest.useRealTimers();
  for (const f of cleanup.splice(0).reverse()) f();
});

function office() {
  const dir = mkdtempSync(join(tmpdir(), "browser-set-access-"));
  const store = new BrowserExtensionStore(join(dir, "connections.json"));
  const service = new BrowserExtensionService(store, {
    memberExists: () => true,
    mayUse: () => true,
  });
  cleanup.push(() => {
    service.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  // A browser of `member` named `name`, connected with `pkg`, that has told
  // the office its access setting.
  const connect = (member: string, name: string, pkg: string) => {
    const sent: Fields[] = [];
    const ws = {
      data: { kind: "extension", origin } as ExtensionWsData,
      send: (value: string) => {
        sent.push(JSON.parse(value));
      },
      close: () => service.close(typed),
    };
    const typed = ws as unknown as ServerWebSocket<ExtensionWsData>;
    service.open(typed);
    service.message(
      typed,
      JSON.stringify({
        kind: "hello",
        version: 4,
        package: pkg,
        code: store.pair(member, name).code,
      }),
    );
    const generation = String(sent.find((m) => m.kind === "ready")!.generation);
    const say = (frame: Fields) =>
      service.message(typed, JSON.stringify({ generation, ...frame }));
    say({ kind: "access", access: MINE_OFF });
    const id = service.status(member).browsers.find((b) => b.name === name)!.id;
    return {
      id,
      generation,
      say,
      close: () => typed.close(),
      setAccessFrames: () => sent.filter((m) => m.kind === "setAccess"),
    };
  };
  return { service, connect };
}

test("a set goes out on the browser's own socket and answers by the extension's result", async () => {
  const { service, connect } = office();
  const laptop = connect("ann", "Laptop", EXTENSION_SET_ACCESS_PACKAGE);
  const desk = connect("ann", "Desk", EXTENSION_SET_ACCESS_PACKAGE);

  const set = service.setAccess("ann", laptop.id, MINE_OFF, MINE_ON);
  const [frame] = laptop.setAccessFrames();
  expect(frame).toMatchObject({
    kind: "setAccess",
    generation: laptop.generation,
    from: MINE_OFF,
    access: MINE_ON,
  });
  expect(typeof frame.id).toBe("string");
  expect(desk.setAccessFrames().length).toBe(0);
  // A result with another id is not this one's.
  laptop.say({
    kind: "setAccessResult",
    id: "other",
    ok: false,
    error: "changed",
  });
  laptop.say({ kind: "setAccessResult", id: frame.id, ok: true });
  expect(await set).toBe("set");

  // The extension's access was no longer `from`.
  const changed = service.setAccess("ann", desk.id, MINE_OFF, OFFICE_ON);
  const [deskFrame] = desk.setAccessFrames();
  desk.say({
    kind: "setAccessResult",
    id: deskFrame.id,
    ok: false,
    error: "changed",
  });
  expect(await changed).toBe("access_changed");
});

test("a result of an older generation is not the answer", async () => {
  const { service, connect } = office();
  const laptop = connect("ann", "Laptop", EXTENSION_SET_ACCESS_PACKAGE);
  const set = service.setAccess("ann", laptop.id, MINE_OFF, MINE_ON);
  const [frame] = laptop.setAccessFrames();
  let answer: string | undefined;
  void set.then((a) => (answer = a));
  laptop.say({
    kind: "setAccessResult",
    generation: "older",
    id: frame.id,
    ok: false,
    error: "changed",
  });
  await Bun.sleep(0);
  expect(answer).toBeUndefined();
  laptop.say({ kind: "setAccessResult", id: frame.id, ok: true });
  expect(await set).toBe("set");
});

test("no answer within SET_ACCESS_ANSWER_MS is a timeout; a result just before it still counts, and a late one changes nothing", async () => {
  const { service, connect } = office();
  const laptop = connect("ann", "Laptop", EXTENSION_SET_ACCESS_PACKAGE);
  jest.useFakeTimers();

  const inTime = service.setAccess("ann", laptop.id, MINE_OFF, MINE_ON);
  const [first] = laptop.setAccessFrames();
  jest.advanceTimersByTime(SET_ACCESS_ANSWER_MS - 1);
  laptop.say({ kind: "setAccessResult", id: first.id, ok: true });
  expect(await inTime).toBe("set");

  const late = service.setAccess("ann", laptop.id, MINE_OFF, MINE_ON);
  const second = laptop.setAccessFrames()[1];
  expect(second.id).not.toBe(first.id);
  jest.advanceTimersByTime(SET_ACCESS_ANSWER_MS);
  expect(await late).toBe("timeout");
  // The late answer is dropped: it neither throws nor closes the browser.
  laptop.say({ kind: "setAccessResult", id: second.id, ok: true });
  expect(service.status("ann").browsers.map((b) => b.online)).toEqual([true]);
});

test("a browser that disconnects while the office waits is a timeout at once, not at the deadline", async () => {
  const { service, connect } = office();
  const laptop = connect("ann", "Laptop", EXTENSION_SET_ACCESS_PACKAGE);
  // The clock stands: only the close can end the wait.
  jest.useFakeTimers();
  const set = service.setAccess("ann", laptop.id, MINE_OFF, MINE_ON);
  expect(laptop.setAccessFrames().length).toBe(1);
  laptop.close();
  expect(await set).toBe("timeout");
});

test("nothing goes out to another member's browser, an unknown id, an offline browser or an older extension", async () => {
  const { service, connect } = office();
  const laptop = connect("ann", "Laptop", EXTENSION_SET_ACCESS_PACKAGE);
  const old = connect("ann", "Old", "0.10.10");
  const bob = connect("bob", "Bob's", EXTENSION_SET_ACCESS_PACKAGE);
  const gone = connect("ann", "Gone", EXTENSION_SET_ACCESS_PACKAGE);
  gone.close();
  expect(service.status("ann").browsers.map((b) => [b.name, b.online])).toEqual(
    [
      ["Laptop", true],
      ["Old", true],
      ["Gone", false],
    ],
  );

  expect(await service.setAccess("ann", bob.id, MINE_OFF, MINE_ON)).toBe(
    "browser_not_found",
  );
  expect(await service.setAccess("ann", "unknown", MINE_OFF, MINE_ON)).toBe(
    "browser_not_found",
  );
  expect(await service.setAccess("ann", gone.id, MINE_OFF, MINE_ON)).toBe(
    "browser_offline",
  );
  expect(await service.setAccess("ann", old.id, MINE_OFF, MINE_ON)).toBe(
    "extension_outdated",
  );
  for (const b of [laptop, old, bob, gone])
    expect(b.setAccessFrames().length).toBe(0);
});
