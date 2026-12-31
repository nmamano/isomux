// What the phone app shares to this office (task 49e075ad): the question which
// agent, and the way of the files from the app into that agent's draft. The
// saved drafts and the open chat: ui/App.app-share.dom.test.tsx.

import {
  afterEach,
  beforeEach,
  expect,
  it,
  jest,
  setDefaultTimeout,
  spyOn,
} from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
import { appShell } from "./test-support/app-shell.ts";
import { MAX_UPLOAD_BYTES } from "../shared/types.ts";

setUpDomTestFile();
setDefaultTimeout(10_000);

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { openAppChannel } = await import("./app-channel.ts");
const { AppShareSheet } = await import("./components/AppShareSheet.tsx");
const { StoreCtxOf } = await import("./test-support/live-store.tsx");
const { selfUserRecord } = await import("./test-support/language-fixture.tsx");
const { ranger } = await import("./test-support/inbox-fixture.tsx");
const { runTestFileResets } = await import("./test-file-resets.ts");
const { useAppState } = await import("./store.tsx");
type AppState = import("./store-state.ts").AppState;
type UserRecord = import("../shared/types.ts").UserRecord;

interface Asked {
  id: string;
  file: number;
  offset: number;
}

const uploads: { agentId: string; name: string; type: string; text: string }[] =
  [];
let fetches: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;

beforeEach(() => {
  runTestFileResets();
  uploads.length = 0;
  fetches = spyOn(globalThis, "fetch").mockImplementation((async (
    url: string,
    { body }: { body: FormData },
  ) => {
    const file = body.get("file") as File;
    uploads.push({
      agentId: url.replace("/api/upload/", ""),
      name: file.name,
      type: file.type,
      text: await file.text(),
    });
    const stored = { filename: `stored-${file.name}`, originalName: file.name };
    return Response.json({
      attachments: [{ ...stored, mediaType: file.type, size: file.size }],
    });
  }) as unknown as typeof fetch);
});
afterEach(() => {
  jest.useRealTimers();
  fetches.mockRestore();
  delete window.isomuxApp;
});

// The office with these agents, inside the app.
function office(names: string[], self: Partial<UserRecord> = {}) {
  let state!: AppState;
  const opened: string[] = [];
  function Office() {
    state = useAppState();
    return createElement(AppShareSheet, {
      onOpenAgent: (id: string) => void opened.push(id),
    });
  }
  const store = StoreCtxOf(createElement(Office));
  const view = render(store.tree());
  store.onChange(() => view.rerender(store.tree()));
  const shell = appShell();
  openAppChannel();
  act(() => {
    store.dispatch({
      type: "users_list",
      users: [{ ...selfUserRecord("en"), ...self }],
    } as never);
    for (const [desk, name] of names.entries())
      store.dispatch({
        type: "agent_added",
        agent: { ...ranger, id: name.toLowerCase(), name, desk },
      });
  });
  const find = (name: string) =>
    document.querySelector<HTMLElement>(`[data-app-share${name}]`);
  const flush = () => act(async () => {});
  return {
    shell,
    opened,
    find,
    flush,
    say: (message: object) => act(async () => shell.say(message)),
    agents: () =>
      [...document.querySelectorAll<HTMLElement>("[data-app-share-agent]")].map(
        (row) => row.dataset.appShareAgent,
      ),
    pick: async (id: string) => {
      fireEvent.click(find(`-agent="${id}"`)!);
      await flush();
    },
    // What the page asked and ended since the last call.
    said: () =>
      shell.messages
        .splice(0)
        .filter(({ type }) => type.startsWith("share-"))
        .map(({ type, id, file, offset }) =>
          type === "share-end" ? `end ${id}` : `${id} ${file} ${offset}`,
        ),
    // The app's answer, with text as the bytes.
    part: (to: Asked, text: string, last: boolean) =>
      act(async () =>
        shell.say({ type: "share-part", ...to, data: btoa(text), last }),
      ),
    draft: (id: string) => state.drafts.get(id) ?? "",
    files: (id: string) =>
      (state.draftAttachments.get(id) ?? []).map((one) => [
        one.originalName,
        one.filename,
        one.uploading,
        one.error && "key" in one.error ? one.error.key : null,
      ]),
  };
}

const file = (name: string, size?: number) => ({
  name,
  mime: "text/plain",
  ...(size !== undefined && { size }),
});

it("puts the text and each file into the draft of the agent that the person picks", async () => {
  const app = office(["Ana", "Ben"]);
  expect(app.find("")).toBeNull();
  await app.say({
    type: "share",
    id: "s1",
    text: "Look at this",
    files: [
      file("two-parts.txt", 5),
      file("huge.txt", MAX_UPLOAD_BYTES + 1),
      // The app does not always know the size.
      file("empty.txt"),
    ],
  });
  expect(app.find("-what")!.textContent).toContain("two-parts.txt");
  expect(app.said()).toEqual([]);

  await app.pick("ben");
  expect(app.find("")).toBeNull();
  expect(app.opened).toEqual(["ben"]);
  expect(app.draft("ben")).toBe("Look at this");
  expect(app.files("ben")).toEqual([
    ["two-parts.txt", "", true, null],
    ["huge.txt", "", false, "logView.attachTooLarge"],
    ["empty.txt", "", true, null],
  ]);
  expect(app.said()).toEqual(["s1 0 0"]);
  await app.part({ id: "s1", file: 0, offset: 0 }, "abc", false);
  expect(app.said()).toEqual(["s1 0 3"]);
  // Not the part that the page waits for.
  await app.part({ id: "s1", file: 0, offset: 0 }, "abc", true);
  await app.part({ id: "s2", file: 0, offset: 3 }, "abc", true);
  await app.part({ id: "s1", file: 1, offset: 3 }, "abc", true);
  expect(app.said()).toEqual([]);
  await app.part({ id: "s1", file: 0, offset: 3 }, "é!", true);
  // The large one is not asked for.
  expect(app.said()).toEqual(["s1 2 0"]);
  await app.part({ id: "s1", file: 2, offset: 0 }, "", true);
  expect(app.said()).toEqual(["end s1"]);
  await app.flush();
  // "é" is the one byte 0xE9 here, which is no text: it comes as it was sent.
  const text = { agentId: "ben", type: "text/plain" };
  expect(uploads).toEqual([
    { ...text, name: "two-parts.txt", text: "abc\uFFFD!" },
    { ...text, name: "empty.txt", text: "" },
  ]);
  expect(app.files("ben")).toEqual([
    ["two-parts.txt", "stored-two-parts.txt", false, null],
    ["huge.txt", "", false, "logView.attachTooLarge"],
    ["empty.txt", "stored-empty.txt", false, null],
  ]);
  expect([app.draft("ana"), app.files("ana")]).toEqual(["", []]);

  // The app has not heard "share-end" yet.
  await app.say({ type: "share", id: "s1", text: "Look at this" });
  expect(app.find("")).toBeNull();
});

it("asks once more for a part that does not come, then goes on with the next file", async () => {
  const app = office(["Ana"]);
  const names = ["late", "slow", "never", "gone", "last"];
  await app.say({
    type: "share",
    id: "s1",
    files: names.map((name) => file(name)),
  });
  jest.useFakeTimers();
  const wait = (seconds: number) =>
    act(async () => void jest.advanceTimersByTime(seconds * 1_000));
  await app.pick("ana");
  await wait(19);
  expect(app.said()).toEqual(["s1 0 0"]);
  await wait(1);
  expect(app.said()).toEqual(["s1 0 0"]);
  await wait(5);
  await app.part({ id: "s1", file: 0, offset: 0 }, "1", true);
  // The time of the first file ends here, and that of the second goes on.
  await wait(19);
  expect(app.said()).toEqual(["s1 1 0"]);
  await app.part({ id: "s1", file: 1, offset: 0 }, "2", true);
  await wait(20);
  await wait(20);
  expect(app.said()).toEqual(["s1 2 0", "s1 2 0", "s1 3 0"]);
  await app.say({
    ...{ type: "share-part", id: "s1", file: 3, offset: 0 },
    error: true,
  });
  await app.part({ id: "s1", file: 4, offset: 0 }, "5", true);
  expect(app.said()).toEqual(["s1 4 0", "end s1"]);
  jest.useRealTimers();
  await app.flush();
  const lost = "logView.attachNotReceived";
  expect(app.files("ana")).toEqual([
    ["late", "stored-late", false, null],
    ["slow", "stored-slow", false, null],
    ["never", "", false, lost],
    ["gone", "", false, lost],
    ["last", "stored-last", false, null],
  ]);
});

it("gives a share back at Cancel and Escape, and takes the newest one that waits", async () => {
  const app = office(["Ana"]);
  const share = (id: string) =>
    app.say({ type: "share", id, text: `text of ${id}` });
  await share("s1");
  await share("s2");
  expect(app.find("-what")!.textContent).toBe("text of s2");
  fireEvent.click(app.find("-cancel")!);
  await app.flush();
  expect(app.said()).toEqual(["end s2"]);
  await share("s2");
  expect(app.find("")).toBeNull();
  await share("s3");
  fireEvent.keyDown(window, { key: "Escape" });
  await app.flush();
  expect(app.said()).toEqual(["end s3"]);
  expect(app.find("")).toBeNull();
  expect([app.opened, app.draft("ana")]).toEqual([[], ""]);
});

it("shows a second share while it reads the first, and reads it after that one", async () => {
  const app = office(["Ana", "Ben"]);
  await app.say({ type: "share", id: "s1", files: [file("a")] });
  await app.pick("ana");
  await app.say({ type: "share", id: "s2", text: "Hi", files: [file("b")] });
  await app.pick("ben");
  expect(app.draft("ben")).toBe("Hi");
  expect(app.said()).toEqual(["s1 0 0"]);
  await app.part({ id: "s1", file: 0, offset: 0 }, "a", true);
  expect(app.said()).toEqual(["end s1", "s2 0 0"]);
  await app.part({ id: "s2", file: 0, offset: 0 }, "b", true);
  expect(app.said()).toEqual(["end s2"]);
  await app.flush();
  expect(uploads.map(({ agentId, name }) => [agentId, name])).toEqual([
    ["ana", "a"],
    ["ben", "b"],
  ]);
});

it("offers the pinned agents, then the recent ones, then the others, and finds one by name", async () => {
  const names = "Zoe Yan Xia Wim Vic Uma Tom Sam Rob".split(" ");
  const app = office(names, {
    pinnedAgents: ["tom", "member:u2"],
    recentAgents: ["vic", "tom", "gone"],
  });
  await app.say({ type: "share", id: "s1", text: "Hi" });
  const all = ["tom", "vic", "rob", "sam", "uma", "wim", "xia", "yan", "zoe"];
  expect(app.agents()).toEqual(all);
  const search = (value: string) =>
    fireEvent.change(app.find("-search")!, { target: { value } });
  search("im");
  expect(app.agents()).toEqual(["wim"]);
  search("nobody");
  expect(app.agents()).toEqual([]);
  search(" ");
  expect(app.agents()).toEqual(all);
});

it("offers no agent to a member who may not write to one", async () => {
  const areas = { agents: "read" };
  const app = office(["Ana"], { role: "member", pack: { areas } } as never);
  await app.say({ type: "share", id: "s1", text: "Hi" });
  expect(app.find("")).not.toBeNull();
  expect(app.agents()).toEqual([]);
});
