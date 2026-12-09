// The Asks page's filter row (ui/components/AsksView.tsx): the open checkbox
// lists - Escape, the All box, the priority list's Only button, and the
// agents the open agent list keeps.
// This file is separate from the other AsksView.filter*.dom.test.tsx files
// and from AsksView.dom.test.tsx only because each DOM file has a wall-time
// budget.
import { beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const {
  allFilterBox,
  allFilterState,
  checkedFilterValues,
  filterButton,
  filterCounts,
  filterOptions,
  onlyFilterButton,
  openCheckboxFilter,
  setCheckboxFilter,
  toggleCheckboxFilter,
} = await import("../test-support/checkbox-filters.ts");
const {
  mount,
  mountSorted,
  pageOrder,
  ranked,
  BY_AGENT,
  ALL_PRIORITIES,
  SORT_AGENTS,
  SORT_ASKS,
  SORT_ROOMS,
  setRooms,
  isOpen,
} = await import("../test-support/asks-view.ts");
type AppState = import("../test-support/asks-view.ts").AppState;
type View = ReturnType<typeof mount>["view"];

const setAgents = (view: View, ids: string[]) =>
  setCheckboxFilter(view.container, "agent", ids);
// SORT_AGENTS by room in SORT_ROOMS order, by desk inside one: Room Two's
// Tracker (a4) and Ranger (a2), then Room One's Pathfinder (a3) and Scout (a1).
const BY_ROOM = ["a4", "a2", "a3", "a1"];

describe("the filter row", () => {
  beforeEach(() => localStorage.clear());

  it("closes an open list on Escape, focus back on its button, and the Inbox stays", async () => {
    const { view } = mountSorted();
    const c = view.container;
    const reached: string[] = [];
    // App closes the page on a window bubble keydown (App.tsx handleKey).
    const appEscape = (e: KeyboardEvent) => reached.push(e.key);
    window.addEventListener("keydown", appEscape);
    try {
      // With no list open, Escape reaches App: the probe can see it.
      await act(async () =>
        fireEvent.keyDown(document.body, { key: "Escape" }),
      );
      expect(reached).toEqual(["Escape"]);
      reached.length = 0;
      // A list open, focus on one of its boxes.
      await openCheckboxFilter(c, "room");
      expect(isOpen(view, "room")).toBe("true");
      const box = c.querySelector<HTMLInputElement>(
        '[data-checkbox-filter="room"] input[value="r1"]',
      )!;
      act(() => box.focus());
      await act(async () => fireEvent.keyDown(box, { key: "Escape" }));
      expect(isOpen(view, "room")).toBe("false");
      expect(reached).toEqual([]);
      // A scalar: a failed toBe on two DOM nodes serialises both.
      const active = () => {
        const el = document.activeElement as HTMLElement | null;
        return `${el?.closest<HTMLElement>("[data-checkbox-filter]")?.dataset.checkboxFilter}/${el?.tagName}`;
      };
      expect(active()).toBe("room/BUTTON");
      // Focus on the page, as after a click in Safari: the list still closes
      // first, and focus goes to its button.
      await openCheckboxFilter(c, "priority");
      expect(isOpen(view, "priority")).toBe("true");
      act(() => (document.activeElement as HTMLElement | null)?.blur());
      expect(active()).toBe("undefined/BODY");
      await act(async () =>
        fireEvent.keyDown(document.body, { key: "Escape" }),
      );
      expect(isOpen(view, "priority")).toBe("false");
      expect(reached).toEqual([]);
      expect(active()).toBe("priority/BUTTON");
      // Other keys with a list open still reach the page.
      await openCheckboxFilter(c, "priority");
      await act(async () => fireEvent.keyDown(document.body, { key: "a" }));
      expect(reached).toEqual(["a"]);
      // One list at a time.
      await openCheckboxFilter(c, "room");
      expect(isOpen(view, "room")).toBe("true");
      expect(isOpen(view, "priority")).toBe("false");
    } finally {
      window.removeEventListener("keydown", appEscape);
    }
  });

  it("has an All box that is checked, mixed or clear, and checks every room unless all are checked", async () => {
    const { view } = mountSorted();
    const c = view.container;
    const clickAll = async () => {
      const box = await allFilterBox(c, "room");
      await act(async () => fireEvent.click(box));
      expect(isOpen(view, "room")).toBe("true");
    };
    expect(await allFilterState(c, "room")).toBe("all");
    // All checked: a click clears every room.
    await clickAll();
    expect(await checkedFilterValues(c, "room")).toEqual([]);
    expect(await allFilterState(c, "room")).toBe("none");
    expect(pageOrder(view)).toEqual([]);
    // None checked: a click checks every room.
    await clickAll();
    expect(await checkedFilterValues(c, "room")).toEqual(["r2", "r1"]);
    expect(await allFilterState(c, "room")).toBe("all");
    expect(pageOrder(view)).toEqual(BY_AGENT);
    // Some checked: mixed, and a click checks every room.
    await setRooms(view, ["r1"]);
    expect(await allFilterState(c, "room")).toBe("some");
    await clickAll();
    expect(await checkedFilterValues(c, "room")).toEqual(["r2", "r1"]);
    expect(await allFilterState(c, "room")).toBe("all");
    // A room toggled back on in the list makes All checked again.
    await setRooms(view, ["r2"]);
    await setRooms(view, ["r2", "r1"]);
    expect(await allFilterState(c, "room")).toBe("all");
  });

  it("has Only and All on the priority list too", async () => {
    const { view } = mountSorted();
    const c = view.container;
    await act(async () =>
      fireEvent.click(await onlyFilterButton(c, "priority", "P1")),
    );
    expect(await checkedFilterValues(c, "priority")).toEqual(["P1"]);
    expect(pageOrder(view)).toEqual(["a3:a3p1", "a4:a4p1"]);
    expect(await allFilterState(c, "priority")).toBe("some");
    await act(async () => fireEvent.click(await allFilterBox(c, "priority")));
    expect(await checkedFilterValues(c, "priority")).toEqual(ALL_PRIORITIES);
    expect(pageOrder(view)).toEqual(BY_AGENT);
  });

  // Task 4da03da8: an agent the open list shows stays in it, checked or not,
  // until the list closes, so a box never leaves under the pointer.
  it("keeps every agent it showed while the list is open, and drops a checked agent with no open ask once it closes", async () => {
    // a2 stored unchecked, and back with no open ask: listed only because it
    // is unchecked.
    const first = mountSorted();
    await setAgents(first.view, ["a4", "a3", "a1"]);
    first.view.unmount();
    const { view, latest } = mount(
      SORT_ASKS.filter((e) => e.agentId !== "a2"),
      { rooms: SORT_ROOMS, agents: SORT_AGENTS },
    );
    const c = view.container;
    const toggleList = () =>
      act(async () => fireEvent.click(filterButton(c, "agent")));
    expect(await checkedFilterValues(c, "agent")).toEqual(["a4", "a3", "a1"]);
    expect(filterOptions(c, "agent")).toEqual(BY_ROOM);

    // Checked, it stays, with no count; unchecked again, it stays.
    await toggleCheckboxFilter(c, "agent", "a2");
    expect(filterOptions(c, "agent")).toEqual(BY_ROOM);
    expect(await checkedFilterValues(c, "agent")).toEqual(BY_ROOM);
    expect((await filterCounts(c, "agent")).a2).toBe(0);
    await toggleCheckboxFilter(c, "agent", "a2");
    expect(await checkedFilterValues(c, "agent")).toEqual(["a4", "a3", "a1"]);
    expect(filterOptions(c, "agent")).toEqual(BY_ROOM);

    // The other order: a checked agent whose last ask closes while the list
    // is open stays, with no count.
    act(() => latest.dispatch({ type: "ask_removed", id: "a3p1" }));
    expect(filterOptions(c, "agent")).toEqual(BY_ROOM);
    expect((await filterCounts(c, "agent")).a3).toBe(0);

    // An agent that comes while the list is open, unchecked, then checked
    // after its ask went, stays too.
    act(() =>
      latest.setPlace({
        rooms: SORT_ROOMS,
        agents: [
          ...SORT_AGENTS,
          { id: "a5", name: "Scribe", roomId: "r1", desk: 5 },
        ] as AppState["agents"],
      }),
    );
    act(() =>
      latest.dispatch({
        type: "ask_upserted",
        entry: ranked("a5new", "a5", 1, "P3"),
      }),
    );
    expect(filterOptions(c, "agent")).toEqual([...BY_ROOM, "a5"]);
    await toggleCheckboxFilter(c, "agent", "a5");
    act(() => latest.dispatch({ type: "ask_removed", id: "a5new" }));
    await toggleCheckboxFilter(c, "agent", "a5");
    expect(filterOptions(c, "agent")).toEqual([...BY_ROOM, "a5"]);
    expect(await checkedFilterValues(c, "agent")).toEqual([
      "a4",
      "a3",
      "a1",
      "a5",
    ]);

    // Closed and opened again: the checked agents with no open ask are gone,
    // the unchecked a2 stays.
    await toggleList();
    expect(isOpen(view, "agent")).toBe("false");
    await toggleList();
    expect(isOpen(view, "agent")).toBe("true");
    expect(filterOptions(c, "agent")).toEqual(["a4", "a2", "a1"]);
    expect(await checkedFilterValues(c, "agent")).toEqual(["a4", "a1"]);
  });
});
