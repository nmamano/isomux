// Public apps on the Apps page (task 505d8d4f): the mark, who gets which menu
// item, the warning before the switch, and what a refusal leaves on screen.
// The real store; requests go through the api shim and are recorded.

import { afterAll, afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();
const { act, fireEvent, render } = await import("@testing-library/react");
const { useEffect } = await import("react");
const { AppsView } = await import("./AppsView.tsx");
const { StoreProvider, useDispatch } = await import("../store.tsx");
const { ApiError, setApiShim } = await import("../api.ts");
const { connect, setShim } = await import("../ws.ts");
const { missingWarningLines } =
  await import("../test-support/app-public-warning.ts");
type AppListWire = import("../../shared/types.ts").AppListWire;

setShim(() => {});
afterAll(() => {
  setApiShim(null);
  setShim(
    () => {},
    () => {},
  );
  connect(
    () => {},
    () => {},
  );
});

const app = (name: string, over: Record<string, unknown> = {}): AppListWire =>
  ({
    name,
    command: "bun run start",
    cwd: "/fixture",
    dataDir: `/fixture/data/${name}`,
    port: 21000,
    hostLabel: name,
    hostGen: 1,
    userId: "owner",
    username: "Owner",
    createdBy: "Owner",
    createdAt: 7,
    state: "running",
    restartCount: 0,
    // The short address needs a sign-in, so it is not the one to give away.
    shortUrl: `https://office.example/${name}`,
    url: `https://${name}.office.example`,
    canManage: true,
    ...over,
  }) as AppListWire;
const PUBLIC = { public: true, sandboxed: true };

let list: AppListWire[] = [];
let calls: { call: string; body: unknown }[] = [];
let copied: string[] = [];
let answer: (path: string) => unknown = () => {
  throw new Error("no answer set");
};
const savedClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
beforeEach(() => {
  calls = [];
  copied = [];
  setApiShim(async (method, path, body) => {
    if (method === "GET" && path === "/api/apps") return list;
    calls.push({ call: `${method} ${path}`, body });
    return answer(path);
  });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
});
afterEach(() => {
  if (savedClipboard)
    Object.defineProperty(navigator, "clipboard", savedClipboard);
  else delete (navigator as unknown as Record<string, unknown>).clipboard;
});

function As({
  role,
  children,
}: {
  role: "owner" | "member";
  children: React.ReactNode;
}) {
  const dispatch = useDispatch();
  useEffect(() => {
    dispatch({
      type: "session_context",
      context: { username: "Morgan", userId: "u1", role },
    } as never);
  }, [dispatch, role]);
  return <>{children}</>;
}

async function mount(role: "owner" | "member" = "owner") {
  const view = render(
    <StoreProvider>
      <As role={role}>
        <AppsView onClose={() => {}} />
      </As>
    </StoreProvider>,
  );
  await act(async () => {});
  const row = (name: string) =>
    view.container.querySelector<HTMLElement>(`[data-app-row="${name}"]`)!;
  const mark = (name: string) => row(name).querySelector("[data-app-public]");
  const toggleMenu = (name: string) =>
    act(async () =>
      row(name)
        .querySelector<HTMLButtonElement>("[data-app-menu-button]")!
        .click(),
    );
  const item = (action: string) =>
    document.querySelector<HTMLButtonElement>(
      `[data-app-menu] [data-app-menu-action="${action}"] button`,
    );
  // Which of the three items an app's menu has.
  const items = async (name: string) => {
    await toggleMenu(name);
    const has = ["publish", "unpublish", "copyPublicLink"].filter((a) =>
      item(a),
    );
    await toggleMenu(name);
    return has;
  };
  const choose = async (name: string, action: string) => {
    await toggleMenu(name);
    await act(async () => item(action)!.click());
  };
  const dialog = () =>
    document.querySelector<HTMLElement>("[data-app-public-dialog]");
  const confirm = () =>
    dialog()!.querySelector<HTMLButtonElement>("[data-app-public-confirm]")!;
  return { view, mark, items, choose, dialog, confirm };
}

it("marks a public app for every member who sees it", async () => {
  list = [
    app("open", PUBLIC),
    app("shut"),
    app("theirs", { ...PUBLIC, canManage: false }),
  ];
  const { view, mark } = await mount("member");
  expect(["open", "shut", "theirs"].map((n) => mark(n) !== null)).toEqual([
    true,
    false,
    true,
  ]);
  view.unmount();
});

it("offers Make public to an office owner only, and Make private to whoever manages the app", async () => {
  list = [app("open", PUBLIC), app("shut"), app("stuck", { sandboxed: true })];
  const owner = await mount("owner");
  expect(await owner.items("shut")).toEqual(["publish"]);
  expect(await owner.items("open")).toEqual(["unpublish", "copyPublicLink"]);
  // Private, but it could not leave its sandbox: the way to try again.
  expect(await owner.items("stuck")).toContain("unpublish");
  expect(await owner.items("stuck")).not.toContain("copyPublicLink");
  owner.view.unmount();
  const member = await mount("member");
  expect(await member.items("shut")).toEqual([]);
  expect(await member.items("open")).toEqual(["unpublish", "copyPublicLink"]);
  member.view.unmount();
});

it("shows the whole warning first, then moves the app once and shows it public", async () => {
  list = [app("habits")];
  let release: (wire: unknown) => void = () => {};
  answer = () => new Promise((resolve) => (release = resolve));
  const { view, mark, choose, dialog, confirm } = await mount();
  await choose("habits", "publish");
  expect(calls).toEqual([]);
  expect(dialog()!.textContent).toContain("habits");
  expect(missingWarningLines(dialog()!)).toEqual([]);

  await act(async () => fireEvent.click(confirm()));
  const publish = {
    call: "POST /api/apps/habits/publish",
    body: { createdAt: 7 },
  };
  expect(calls).toEqual([publish]);
  // About 13 s: the dialog stays, says so, and a second click sends nothing.
  expect(dialog()!.querySelector("[data-app-public-moving]")).not.toBeNull();
  await act(async () => fireEvent.click(confirm()));
  expect(calls).toHaveLength(1);
  const { canManage: _list, ...wire } = app("habits", PUBLIC);
  await act(async () => release(wire));
  expect(dialog()).toBeNull();
  expect(mark("habits")).not.toBeNull();
  view.unmount();
});

// Task 33527ee8: such an app cannot be public, so there is nothing to confirm.
it("says at once that the app of a member with their own OS user stays private, and sends nothing", async () => {
  list = [app("theirs", { staysPrivate: true, osUser: "own" }), app("habits")];
  const { view, choose, dialog } = await mount();
  const parts = () =>
    ["stays-private", "public-warning", "public-confirm"].filter((part) =>
      dialog()!.querySelector(`[data-app-${part}]`),
    );
  await choose("theirs", "publish");
  expect(dialog()!.textContent).toContain("theirs");
  expect(parts()).toEqual(["stays-private"]);
  const buttons = dialog()!.querySelectorAll("button");
  expect(buttons).toHaveLength(1);
  await act(async () => fireEvent.click(buttons[0]!));
  expect(dialog()).toBeNull();
  expect(calls).toEqual([]);
  // The next app is judged on its own.
  await choose("habits", "publish");
  expect(parts()).toEqual(["public-warning", "public-confirm"]);
  view.unmount();
});

// Task b7fb422c: a break-out does not reach the same for each of them, and no
// other app has the line.
it("adds what a break-out reaches when the app's owner has their own OS user", async () => {
  const reaches = ["own", "shared", "root"] as const;
  list = [...reaches.map((osUser) => app(osUser, { osUser })), app("habits")];
  const { view, choose, dialog, confirm } = await mount();
  const line = () =>
    dialog()!.querySelector<HTMLElement>("[data-app-public-reach]");
  const texts = new Set<string>();
  for (const reach of reaches) {
    await choose(reach, "publish");
    expect(line()?.dataset.appPublicReach).toBe(reach);
    texts.add(line()!.textContent!.trim());
    expect(missingWarningLines(dialog()!)).toEqual([]);
    expect(confirm().disabled).toBe(false);
    await act(async () => fireEvent.keyDown(window, { key: "Escape" }));
    expect(dialog()).toBeNull();
  }
  expect([texts.size, texts.has("")]).toEqual([3, false]);
  await choose("habits", "publish");
  expect(line()).toBeNull();
  view.unmount();
});

it("keeps the dialog and the reason when the sandbox refuses the app", async () => {
  list = [app("habits")];
  const reason = "fixture: slirp4netns is not installed";
  answer = () => {
    throw new ApiError(409, "sandbox_failed", reason);
  };
  const { view, mark, choose, dialog, confirm } = await mount();
  await choose("habits", "publish");
  await act(async () => fireEvent.click(confirm()));
  expect(dialog()!.textContent).toContain(reason);
  expect(mark("habits")).toBeNull();
  // The owner can try again after a repair.
  expect(confirm().disabled).toBe(false);
  view.unmount();
});

it("Make private runs on the first click, and Copy public link gives the address that needs no sign-in", async () => {
  list = [app("habits", PUBLIC)];
  const { canManage: _list, ...wire } = app("habits");
  answer = () => wire;
  const { view, mark, choose, dialog } = await mount("member");
  await choose("habits", "copyPublicLink");
  expect(copied).toEqual(["https://habits.office.example"]);
  await choose("habits", "unpublish");
  expect(calls.map((c) => c.call)).toEqual(["POST /api/apps/habits/unpublish"]);
  expect(dialog()).toBeNull();
  expect(mark("habits")).toBeNull();
  view.unmount();
});
