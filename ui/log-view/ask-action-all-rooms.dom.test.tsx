// The member-view card for all the member's rooms at once (task dfe5e1a0):
// which rooms change, which stay off, and what else changes with them. The
// one-room cards are in ask-action-settings.dom.test.tsx and
// ask-action-member.dom.test.tsx, less the case at the end of this file. The
// office is in ui/test-support/ask-action-fixture.tsx.
import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, waitFor } = await import("@testing-library/react");
const { setApiShim } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { member, memberAsk, mount, seeded } =
  await import("../test-support/ask-action-fixture.tsx");
type AskEntry = import("../../shared/types.ts").AskEntry;
type MemberViewList = import("../../shared/types.ts").MemberViewList;

setShim(() => {});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
});

// The office state holds Studio and Garden; the read gives the others too.
const ROOMS = [
  { id: "r1", name: "Studio" },
  { id: "r2", name: "Garden" },
  { id: "r3", name: "Attic" },
  { id: "r4", name: "Cellar" },
  { id: "r5", name: "Loft" },
];
let posts: string[] = [];
let readRooms: () => Promise<unknown> = async () => ({ rooms: ROOMS });
beforeEach(() => {
  posts = [];
  readRooms = async () => ({ rooms: ROOMS });
  setApiShim(async (method, path) => {
    if (method === "POST") posts.push(path);
    else if (path === "/api/me/rooms") return readRooms();
    return undefined;
  });
});
afterAll(() => setApiShim(null));

const all = (id: string, list: MemberViewList, on: boolean): AskEntry =>
  memberAsk(id, { kind: "member-view", list, allRooms: true, on });
const PUSH_ON = all("all00001", "push", true);
const PUSH_OFF = all("all00002", "push", false);

// Studio pushes, Garden is only shown, Attic is tucked, Cellar is hidden and
// keeps its tucked flag, Loft is hidden.
const LISTS = {
  hidden: ["r5", "r4"],
  tucked: ["r3", "r4"],
  notifRooms: ["r1"],
  pushRooms: ["r1"],
};
async function mountWith(entries: AskEntry[], lists: object = LISTS) {
  const m = await mount(entries);
  await act(async () => {
    seeded({
      type: "user_admin_updated",
      user: { ...(member("u1", "Morgan", "owner", []) as object), ...lists },
    } as never);
  });
  return m;
}

// What the card says of the rooms. A mark for no room may be empty or absent;
// `change` is undefined while the card does not know the rooms.
const said = (b: HTMLElement) => ({
  requested: b.dataset.askActionRequested,
  change: b.dataset.askActionRoomsChange,
  left: b.dataset.askActionRoomsLeft ?? "",
  staysHidden: b.dataset.askActionRoomsHidden ?? "",
  backTucked: b.dataset.askActionRoomsTucked ?? "",
  alertsStop: b.hasAttribute("data-ask-action-alerts-stop"),
  notifOn: b.hasAttribute("data-ask-action-notif-on"),
});
const plain = {
  left: "",
  staysHidden: "",
  backTucked: "",
  alertsStop: false,
  notifOn: false,
};
const named = (b: HTMLElement) =>
  ROOMS.map((r) => r.name).filter((name) => b.textContent!.includes(name));

it("shows for each list the rooms that change, the ones that stay off, and what changes with them", async () => {
  const entries = [
    PUSH_ON,
    PUSH_OFF,
    all("all00003", "notif", true),
    all("all00004", "notif", false),
    all("all00005", "tucked", true),
    all("all00006", "tucked", false),
    all("all00007", "shown", true),
  ];
  const { view, block } = await mountWith(entries);
  expect(entries.map((e) => said(block(e.id)!))).toEqual([
    {
      ...plain,
      requested: "on",
      change: "r2",
      left: "r3 r4 r5",
      notifOn: true,
    },
    // The sound of Studio stays.
    { ...plain, requested: "off", change: "r1" },
    { ...plain, requested: "on", change: "r2", left: "r3 r4 r5" },
    // The push of Studio goes with its sound.
    { ...plain, requested: "off", change: "r1", alertsStop: true },
    {
      ...plain,
      requested: "on",
      change: "r1 r2 r5",
      staysHidden: "r5",
      alertsStop: true,
    },
    { ...plain, requested: "off", change: "r3 r4", staysHidden: "r4" },
    { ...plain, requested: "on", change: "r4 r5", backTucked: "r4" },
  ]);
  expect({
    pushOn: named(block(PUSH_ON.id)!),
    pushOff: named(block(PUSH_OFF.id)!),
  }).toEqual({
    pushOn: ["Garden", "Attic", "Cellar", "Loft"],
    pushOff: ["Studio"],
  });
  view.unmount();
});

it("push on for rooms that have sound already does not say that sound turns on", async () => {
  const { view, block } = await mountWith([PUSH_ON], {
    hidden: [],
    tucked: [],
    notifRooms: ["r1", "r2", "r3", "r4", "r5"],
    pushRooms: ["r1"],
  });
  expect(said(block(PUSH_ON.id)!)).toEqual({
    ...plain,
    requested: "on",
    change: "r2 r3 r4 r5",
  });
  view.unmount();
});

it("says only what is asked while the rooms are read, after a failed read, and for a member whose lists it does not have, and still has Apply", async () => {
  const check = (
    when: string,
    b: HTMLElement,
    button: unknown,
    loading: boolean,
  ) =>
    expect({
      when,
      loading: b.querySelector("[data-ask-action-loading]") !== null,
      ...said(b),
      named: named(b),
      apply: button !== null,
    }).toEqual({
      when,
      loading,
      ...plain,
      requested: "off",
      change: undefined,
      named: [],
      apply: true,
    });
  const failures: (() => void)[] = [];
  readRooms = () =>
    new Promise((_, reject) => {
      failures.push(() => reject(new Error("offline")));
    });
  const reading = await mountWith([PUSH_OFF]);
  const card = () => reading.block(PUSH_OFF.id)!;
  expect(failures.length).toBeGreaterThan(0);
  check("while it reads", card(), reading.apply(PUSH_OFF.id), true);
  await act(async () => failures.forEach((fail) => fail()));
  check("after the read failed", card(), reading.apply(PUSH_OFF.id), false);
  reading.view.unmount();

  readRooms = async () => ({ rooms: ROOMS });
  const unknown = { ...PUSH_OFF, id: "all00008", memberUserId: "u9" };
  const m = await mountWith([unknown]);
  check("no lists", m.block(unknown.id)!, m.apply(unknown.id), false);
  m.view.unmount();
});

// A member's office state leaves out the rooms they hide, but their lists name
// them: without their place, the card grows by a line when the read comes.
it("holds the place of the hidden rooms too while it reads", async () => {
  readRooms = () => new Promise(() => {});
  const { view, block } = await mountWith([PUSH_ON], {
    hidden: ["r5"],
    tucked: [],
    notifRooms: ["r1"],
    pushRooms: ["r1"],
  });
  const held = block(PUSH_ON.id)!.querySelector("[data-ask-action-loading]")!;
  // Garden changes, the hidden room stays off: one masked name each.
  expect(held.textContent!.match(/x+/g)?.length).toBe(2);
  view.unmount();
});

it("names only the rooms of the member the ask is for, when an owner looks at it", async () => {
  // Casey reaches Studio only.
  const caseys = { ...PUSH_ON, id: "all00009", memberUserId: "u2" };
  const { view, block } = await mountWith([caseys]);
  expect(said(block(caseys.id)!)).toEqual({
    ...plain,
    requested: "on",
    change: "r1",
    notifOn: true,
  });
  view.unmount();
});

it("reads the rooms again when a room opens or closes while the card is up", async () => {
  const { view, block } = await mountWith([PUSH_ON]);
  expect(said(block(PUSH_ON.id)!).change).toBe("r2");
  const opened = { id: "r6", name: "Porch" };
  readRooms = async () => ({ rooms: [...ROOMS, opened] });
  await act(async () => {
    seeded({ type: "room_created", room: opened } as never);
  });
  await waitFor(() => expect(said(block(PUSH_ON.id)!).change).toBe("r2 r6"));
  readRooms = async () => ({
    rooms: [...ROOMS, opened].filter((r) => r.id !== "r2"),
  });
  await act(async () => {
    seeded({ type: "room_closed", roomId: "r2" } as never);
  });
  await waitFor(() => expect(said(block(PUSH_ON.id)!).change).toBe("r6"));
  view.unmount();
});

it("Apply runs on the first click, once", async () => {
  const { view, apply } = await mountWith([PUSH_OFF]);
  await act(async () => {
    fireEvent.click(apply(PUSH_OFF.id)!);
  });
  expect(posts).toEqual([`/api/asks/${PUSH_OFF.id}/action`]);
  view.unmount();
});

// A member's office state leaves out the rooms they hide, so the read is the
// only place that names one.
it("a one-room card names a hidden room that only the rooms read has, and does not call it gone", async () => {
  const show = memberAsk("one00001", {
    kind: "member-view",
    list: "shown",
    roomId: "r5",
    on: true,
  });
  const { view, block, apply } = await mountWith([show]);
  const b = block(show.id)!;
  expect({
    named: named(b),
    gone: b.hasAttribute("data-ask-action-gone"),
    apply: apply(show.id) !== null,
  }).toEqual({ named: ["Loft"], gone: false, apply: true });
  view.unmount();
});

// The card stays mounted when the agent edits the ask, with what it read for
// the step before.
it("a step edited from the office settings to a room list draws on the new read, for one room and for all", async () => {
  const settings = memberAsk("edit0001", {
    kind: "office-settings",
    set: { recordTerminals: true },
  });
  const office = { version: "v1", name: "Office", recordTerminals: false };
  for (const next of [
    memberAsk("edit0001", {
      kind: "member-view",
      list: "shown",
      roomId: "r5",
      on: true,
    }),
    all("edit0001", "shown", true),
  ]) {
    setApiShim(async (_method, path) =>
      path === "/api/me/rooms"
        ? readRooms()
        : path.startsWith("/api/office/settings")
          ? office
          : undefined,
    );
    const { view, block } = await mountWith([settings]);
    await act(async () => {
      seeded({ type: "ask_upserted", entry: next } as never);
    });
    expect(named(block(next.id)!)).toContain("Loft");
    view.unmount();
  }
});
