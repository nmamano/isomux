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
import {
  LOBBY_ROOM,
  LOBBY_ROOM_ID,
  MAX_UPLOAD_BYTES,
} from "../shared/types.ts";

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
type RoomWire = import("../shared/types.ts").RoomWire;
type Seat = { roomId: string; desk: number };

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

// The office with these agents, inside the app: at desks 0, 1 and so on of one
// room, or at the given seats.
function office(
  names: string[],
  self: Partial<UserRecord> = {},
  { rooms = [], seats = [] }: { rooms?: RoomWire[]; seats?: Seat[] } = {},
) {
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
    store.dispatch({ type: "room_order_updated", rooms });
    for (const [desk, name] of names.entries())
      store.dispatch({
        type: "agent_added",
        agent: {
          ...ranger,
          ...{ id: name.toLowerCase(), name, desk },
          ...seats[desk],
        },
      });
  });
  const find = (name: string) =>
    document.querySelector<HTMLElement>(`[data-app-share${name}]`);
  const flush = () => act(async () => {});
  return {
    shell,
    dispatch: (action: Parameters<typeof store.dispatch>[0]) =>
      act(() => store.dispatch(action)),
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

it("groups the agents by room, also those that a search finds", async () => {
  const room = (id: string, name: string): RoomWire => ({
    ...LOBBY_ROOM,
    ...{ type: "office", id, name },
  });
  const seats = {
    Zoe: { roomId: "r1", desk: 9 },
    Yan: { roomId: LOBBY_ROOM_ID, desk: 0 },
    Xia: { roomId: "r2", desk: 3 },
    // The office does not show this member that room.
    Tim: { roomId: "hidden", desk: 0 },
    Kim: { roomId: "r1", desk: 2 },
    Uma: { roomId: "r2", desk: 0 },
    Tom: { roomId: "r2", desk: 1 },
    Jim: { roomId: "r1", desk: 0 },
    Rob: { roomId: "r1", desk: 1 },
  };
  const app = office(
    Object.keys(seats),
    {},
    {
      seats: Object.values(seats),
      rooms: [
        LOBBY_ROOM,
        room("r2", "Workshop"),
        room("r1", "Attic"),
        room("r3", "Empty"),
      ],
    },
  );
  await app.say({ type: "share", id: "s1", text: "Hi" });
  // Each group: its room, its heading (the Lobby's is copy), what its rows say.
  const groups = () =>
    [...document.querySelectorAll<HTMLElement>("[data-app-share-room]")].map(
      (group) => {
        const id = group.dataset.appShareRoom!;
        const label = group.getAttribute("aria-labelledby");
        const heading = label && document.getElementById(label)?.textContent;
        const rows = group.querySelectorAll("[data-app-share-agent]");
        return [
          id,
          id === LOBBY_ROOM_ID ? !!heading : heading,
          [...rows].map((row) => row.textContent).join(" "),
        ];
      },
    );
  const all = [
    ["r2", "Workshop", "Uma Tom Xia"],
    ["r1", "Attic", "Jim Rob Kim Zoe"],
    [LOBBY_ROOM_ID, true, "Yan"],
    ["", null, "Tim"],
  ];
  expect(groups()).toEqual(all);
  const search = (value: string) =>
    fireEvent.change(app.find("-search")!, { target: { value } });
  search("im");
  expect(groups()).toEqual([
    ["r1", "Attic", "Jim Kim"],
    ["", null, "Tim"],
  ]);
  search("nobody");
  expect(app.agents()).toEqual([]);
  search(" ");
  expect(groups()).toEqual(all);
  await app.pick("kim");
  expect(app.opened).toEqual(["kim"]);
});

// Task 68ca98ce: the draft of an agent outside the member's access is not
// shown, and one that takes replies only takes no file.
it("offers only the agents that take what is shared", async () => {
  const areas = { agents: "write" };
  const app = office(["Ana", "Ben", "Cleo"], {
    role: "member",
    pack: { areas },
  } as never);
  app.dispatch({ type: "agent_reach", reach: { ana: "none", ben: "reply" } });
  await app.say({ type: "share", id: "s1", text: "Hi" });
  expect(app.agents()).toEqual(["ben", "cleo"]);
  fireEvent.keyDown(window, { key: "Escape" });
  await app.flush();
  await app.say({ type: "share", id: "s2", text: "Hi", files: [file("a")] });
  expect(app.agents()).toEqual(["cleo"]);
});

it("offers no agent to a member who may not write to one", async () => {
  const areas = { agents: "read" };
  const app = office(["Ana"], { role: "member", pack: { areas } } as never);
  await app.say({ type: "share", id: "s1", text: "Hi" });
  expect(app.find("")).not.toBeNull();
  expect(app.agents()).toEqual([]);
});
