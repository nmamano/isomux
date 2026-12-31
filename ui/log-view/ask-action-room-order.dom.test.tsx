// A room-order ask's card (task e45ae707): the member's room tabs now and
// after, from the rooms the office keeps live. The lobby and the tucked rooms
// have no place among the tabs, and a room of the step that lost its place is
// left out. Apply runs on the first click: the order is easy to put back.
import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, waitFor } = await import("@testing-library/react");
const { setApiShim } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { MEMBERS, member, memberAsk, mount, seeded } =
  await import("../test-support/ask-action-fixture.tsx");

setShim(() => {});
let posts: [path: string, body: unknown][] = [];
beforeEach(() => {
  posts = [];
  setApiShim(async (method, path, body) => {
    if (method !== "GET") posts.push([`${method} ${path}`, body]);
    return undefined;
  });
});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
  setApiShim(null);
});

const ID = "order001";
const ROOMS = [
  { id: "lobby", name: "Lobby", type: "lobby" },
  { id: "r4", name: "Cellar" },
  { id: "r1", name: "Studio" },
  { id: "r2", name: "Garden" },
  { id: "r3", name: "Attic" },
];

async function card(rooms: string[], memberUserId = "u1") {
  const m = await mount([
    { ...memberAsk(ID, { kind: "room-order", rooms }), memberUserId } as never,
  ]);
  await act(async () => {
    seeded({
      type: "session_context",
      context: {
        userId: "u1",
        username: "Morgan",
        role: "owner",
        currentSessionPrefix: "abcd1234",
      },
    } as never);
    seeded({
      type: "users_admin_list",
      users: [
        { ...(member("u1", "Morgan", "owner", []) as object), tucked: ["r4"] },
        ...MEMBERS.slice(1),
      ],
    } as never);
    seeded({ type: "room_order_updated", rooms: ROOMS } as never);
  });
  return {
    view: m.view,
    apply: () => m.apply(ID),
    row: () =>
      m.block(ID)!.querySelector<HTMLElement>('[data-ask-action-key="order"]')!,
  };
}

it("shows the tabs now and after, by name, and Apply runs at once", async () => {
  const { view, apply, row } = await card(["r3", "r1"]);
  await waitFor(() => expect(row().dataset.askActionCurrent).toBe("r1 r2 r3"));
  expect(row().dataset.askActionRequested).toBe("r3 r1 r2");
  const text = row().textContent!;
  for (const name of ["Attic", "Studio", "Garden"])
    expect(text).toContain(name);
  for (const name of ["Lobby", "Cellar"]) expect(text).not.toContain(name);
  await act(async () => {
    fireEvent.click(apply()!);
  });
  expect(posts).toEqual([[`POST /api/asks/${ID}/action`, undefined]]);
  view.unmount();
});

it("leaves out a room of the step that is closed or tucked now", async () => {
  const { view, row } = await card(["r9", "r4", "r3"]);
  await waitFor(() =>
    expect(row().dataset.askActionRequested).toBe("r3 r1 r2"),
  );
  view.unmount();
});

it("another member's ask shows none of the viewer's order as theirs, and has no button", async () => {
  const { view, apply, row } = await card(["r3"], "u2");
  await act(() => new Promise<void>((r) => setTimeout(r, 20)));
  expect(row()?.dataset.askActionCurrent).toBe(undefined);
  expect(apply() === null).toBe(true);
  view.unmount();
});
