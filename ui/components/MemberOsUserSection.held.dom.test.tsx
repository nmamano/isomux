// Settings > Members > a member > OS user keeps its layout while its state
// loads (task 6268674f, the UI rule in AGENTS.md). The properties:
// - before GET /api/users/:name/os-user answers, the section draws its
//   heading and the shape it drew last for this member on this device
//   (data-held: off, on or unsupported; a first visit: off), with the same
//   controls and the same hint as after the answer, none of them usable, and
//   nothing that reads as an answer; a command takes the place of the
//   office's own, which is longer in a container;
// - only a settled answer (off, on, no support) is kept for the next visit,
//   also one that the page's own reads bring in later;
// - a failed first read shows the heading and an error line, and no
//   placeholder that never ends; so does a failed read after a rename;
// - an older server (no support field) leaves the section empty.
//
// happy-dom lays nothing out: the heights are scripts/loading-check.sh's.

import { afterAll, afterEach, beforeEach, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, cleanup, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { MemberOsUserSection, OS_USER_POLL_MS } =
  await import("./MemberOsUserSection.tsx");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { setApiShim, ApiError } = await import("../api.ts");
const { getOsUserLayout, setOsUserLayout } =
  await import("../device-settings.ts");
import type { MemberOsUserWire } from "../../shared/contract-shapes.ts";

const COMMANDS = {
  enable: "sudo /usr/local/sbin/isomux-member-user enable 0a1b2c3d",
  disable: "sudo /usr/local/sbin/isomux-member-user disable 0a1b2c3d",
};
const osUser = { name: "isomux-mia", uid: 2001 };

function wire(over: Partial<MemberOsUserWire> = {}): MemberOsUserWire {
  return {
    state: "off",
    commands: COMMANDS,
    run: null,
    support: { ok: true },
    officeOsUser: "svc-office",
    ...(over.state === undefined || over.state === "off"
      ? { newUserName: "mia" }
      : { osUser }),
    ...over,
  };
}
const NO_SUPPORT: Partial<MemberOsUserWire> = {
  support: { ok: false, reason: "no_system_install" },
  commands: null,
};

// Each read waits, by member, until the test answers it.
let reads: {
  name: string;
  resolve: (view: MemberOsUserWire) => void;
  reject: (err: Error) => void;
}[] = [];
setApiShim(async (method, path) => {
  const name = /^\/api\/users\/([^/]+)\/os-user$/.exec(path)?.[1];
  if (method !== "GET" || !name)
    throw new Error(`unexpected ${method} ${path}`);
  return new Promise((resolve, reject) =>
    reads.push({ name, resolve, reject }),
  );
});

const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => {});
};
// Settles the oldest waiting read of a member; "fail" is a 500.
async function answer(name: string, view: MemberOsUserWire | "fail") {
  const at = reads.findIndex((read) => read.name === name);
  expect({ name, waits: at >= 0 }).toEqual({ name, waits: true });
  const [read] = reads.splice(at, 1);
  await act(async () => {
    if (view === "fail") read.reject(new ApiError(500, "boom", "internal"));
    else read.resolve(view);
  });
  await settle();
}

const element = (username: string) =>
  onLanguage(
    null,
    createElement(MemberOsUserSection, { username, hintStyle: {} }),
  );
async function mount(username = "Mia") {
  const rendered = render(element(username));
  await settle();
  return {
    root: rendered.container,
    unmount: rendered.unmount,
    rename: async (next: string) => {
      rendered.rerender(element(next));
      await settle();
    },
  };
}

const LIVE_PARTS = [
  "state",
  "command",
  "name",
  "pick",
  "run",
  "password",
  "unsupported",
  "status",
  "root-capable",
  "disable-hint",
  "command-hint",
];
const part = (root: Element, id: string) =>
  root.querySelector(`[data-testid="member-os-user-${id}"]`);
function look(root: Element) {
  const section = root.querySelector<HTMLElement>(
    '[data-testid="member-os-user"]',
  );
  const controls = [
    ...root.querySelectorAll<HTMLInputElement>(
      "input, button, select, textarea",
    ),
  ];
  return {
    heading: root.querySelectorAll("h4").length,
    held: section?.dataset.held ?? null,
    busy: section?.getAttribute("aria-busy") === "true",
    failed: part(root, "load-failed") !== null,
    hint: part(root, "hint") !== null,
    controls: controls.map((c) => c.tagName),
    usable: controls.filter((c) => !c.disabled && !c.closest("[inert]")).length,
    live: LIVE_PARTS.filter((id) => part(root, id) !== null),
    // No command, name or reason of an earlier visit.
    leaks: /sudo |isomux-mia|svc-office/.test(
      [root.textContent, ...controls.map((c) => c.value)].join("\n"),
    ),
  };
}

beforeEach(() => {
  window.localStorage.clear();
  reads = [];
});
afterEach(() => {
  jest.useRealTimers();
  cleanup();
});
afterAll(() => setApiShim(null));

// What each settled answer draws, and what the next visit holds for it.
const SETTLED: {
  name: string;
  view: MemberOsUserWire;
  held: string;
  hint: boolean;
  controls: string[];
}[] = [
  {
    name: "off",
    view: wire(),
    held: "off",
    hint: true,
    controls: ["SELECT"],
  },
  {
    name: "on, copy only",
    view: wire({ state: "on" }),
    held: "on",
    hint: true,
    controls: ["BUTTON"],
  },
  {
    name: "on, Run with a password",
    view: wire({ state: "on", run: "password" }),
    held: "on",
    hint: true,
    controls: ["BUTTON", "INPUT", "BUTTON"],
  },
  {
    name: "on, Run alone, after a failed attempt",
    view: wire({
      state: "on",
      run: "no_password",
      attempt: { action: "disable", status: "failed", at: 1, message: "x" },
    }),
    held: "on",
    hint: true,
    controls: ["BUTTON", "BUTTON"],
  },
  {
    name: "on, root-capable: its warning is in the hint's place",
    view: wire({ state: "on", adopted: true, rootCapable: true }),
    held: "on",
    hint: false,
    controls: ["BUTTON"],
  },
  {
    name: "no support",
    view: wire(NO_SUPPORT),
    held: "unsupported",
    hint: false,
    controls: ["INPUT"],
  },
];
for (const { name, view, held, hint, controls } of SETTLED) {
  it(`the next visit holds the shape of the last answer (${name})`, async () => {
    const first = await mount();
    // A first visit: the shape of an OS user that is off.
    expect(look(first.root)).toEqual({
      heading: 1,
      held: "off",
      busy: true,
      failed: false,
      hint: true,
      controls: ["SELECT"],
      usable: 0,
      live: [],
      leaks: false,
    });
    await answer("Mia", view);
    first.unmount();

    const again = await mount();
    expect(look(again.root)).toEqual({
      heading: 1,
      held,
      busy: true,
      failed: false,
      hint,
      controls,
      usable: 0,
      live: [],
      leaks: false,
    });
    await answer("Mia", view);
    const after = look(again.root);
    expect(after.live.length).toBeGreaterThan(0);
    expect({ ...after, usable: 0, live: [] }).toEqual({
      heading: 1,
      held: null,
      busy: false,
      failed: false,
      hint,
      controls,
      usable: 0,
      live: [],
      leaks: true,
    });
  });
}

// The command's length is the office's kind of install: in a container it
// takes more lines, and a container with a name of its own adds a row.
it("holds a command as long as the office's, and the container name's row", async () => {
  const exec = "docker exec -u 0 CONTAINER";
  const cases: Partial<MemberOsUserWire>[] = [
    {},
    {
      commands: {
        enable: COMMANDS.enable.replace("sudo", `sudo ${exec}`),
        disable: COMMANDS.disable.replace("sudo", `sudo ${exec}`),
      },
      commandHint: "container_name",
    },
    {
      commands: {
        enable: `cd /opt/isomux-container && ${COMMANDS.enable}`,
        disable: `cd /opt/isomux-container && ${COMMANDS.disable}`,
      },
    },
  ];
  // Where a line breaks: the length of each word. And how many lines of text.
  const lines = (root: Element) => ({
    words: (
      root.querySelector("code[data-testid], [aria-busy] code")?.textContent ??
      ""
    )
      .split(" ")
      .map((word) => word.length),
    texts: root.querySelectorAll("p").length,
  });
  for (const over of cases) {
    const answered = wire({ state: "on", ...over });
    const first = await mount();
    await answer("Mia", answered);
    first.unmount();
    const again = await mount();
    expect(look(again.root).held).toBe("on");
    const held = lines(again.root);
    await answer("Mia", answered);
    const after = lines(again.root);
    expect(after.words.length).toBe(
      answered.commands!.disable.split(" ").length,
    );
    expect(held).toEqual(after);
    again.unmount();
  }
});

it("holds each member's own state", async () => {
  const mia = await mount("Mia");
  await answer("Mia", wire({ state: "on" }));
  mia.unmount();
  const bob = await mount("Bob");
  expect(look(bob.root).held).toBe("off");
  await answer("Bob", wire());
  bob.unmount();
  expect(look((await mount("Mia")).root).held).toBe("on");
});

it("keeps the last settled shape over an answer that will pass", async () => {
  const running = { action: "disable", status: "running", at: 1 } as const;
  const passing: Partial<MemberOsUserWire>[] = [
    { state: "moving" },
    { state: "not_ready" },
    { state: "broken", reason: "bad json" },
    { state: "on", attempt: running },
    { state: "off", attempt: { ...running, action: "enable" } },
  ];
  for (const kept of [
    { shape: "on", run: "password" },
    { shape: "off", run: "password" },
  ] as const)
    for (const over of passing) {
      setOsUserLayout("Mia", kept);
      const m = await mount();
      await answer("Mia", wire(over));
      // The answer is on the page.
      expect(look(m.root).live.length).toBeGreaterThan(0);
      expect({ over, held: getOsUserLayout("Mia") }).toEqual({
        over,
        held: kept,
      });
      m.unmount();
    }
});

it("keeps the shape that a later read of the page brings in, and a failed later read keeps the page", async () => {
  jest.useFakeTimers();
  const m = await mount();
  const poll = async () => {
    await act(async () => {
      jest.advanceTimersByTime(OS_USER_POLL_MS);
    });
  };
  const running = { action: "enable", status: "running", at: 1 } as const;
  await answer("Mia", wire({ attempt: running }));
  await poll();
  await answer("Mia", "fail");
  expect(look(m.root)).toMatchObject({ failed: false, live: ["status"] });
  await poll();
  await answer("Mia", wire({ state: "on" }));
  expect(getOsUserLayout("Mia").shape).toBe("on");
});

it("a failed first read shows the heading and an error line, with no placeholder left, whatever it held", async () => {
  for (const shape of ["off", "on", "unsupported"] as const) {
    setOsUserLayout("Mia", { shape, run: null });
    const m = await mount();
    expect(look(m.root).held).toBe(shape);
    await answer("Mia", "fail");
    const { hint: _hint, ...failed } = look(m.root);
    expect({ shape, ...failed }).toEqual({
      shape,
      heading: 1,
      held: null,
      busy: false,
      failed: true,
      controls: [],
      usable: 0,
      live: [],
      leaks: false,
    });
    const line = part(m.root, "load-failed");
    expect(line?.getAttribute("role")).toBe("alert");
    expect(line?.textContent).not.toBe("");
    expect(
      m.root.querySelectorAll("[data-reserved], [data-loading-dots]").length,
    ).toBe(0);
    m.unmount();
  }
});

it("an older server's answer, with no support field, leaves the section empty and is not kept", async () => {
  setOsUserLayout("Mia", { shape: "on", run: null });
  const m = await mount();
  expect(look(m.root).held).toBe("on");
  const { support: _support, ...old } = wire();
  await answer("Mia", old as MemberOsUserWire);
  expect(m.root.childElementCount).toBe(0);
  expect(getOsUserLayout("Mia").shape).toBe("on");
});

it("a rename while the page is open: an answer for the old name is dropped, and a failed read shows the error line", async () => {
  const m = await mount("Mia");
  await m.rename("Mina");
  await answer("Mia", wire({ state: "on" }));
  expect(look(m.root)).toMatchObject({ busy: true, live: [] });
  await answer("Mina", wire({ state: "on" }));
  expect(look(m.root).live).toContain("command");
  await m.rename("Mona");
  await answer("Mona", "fail");
  expect(look(m.root)).toMatchObject({ failed: true, live: [], leaks: false });
});
