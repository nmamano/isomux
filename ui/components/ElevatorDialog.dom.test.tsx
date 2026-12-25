// The lobby elevator's dialog (task 5a1891f9): the floors from the store, a
// click that opens one, a remove that opens nothing, and an add field that
// refuses this office and shows the server's refusals inline.
//
// The panel (task 42be5397): the offices this browser rode through and their
// floors, this office lit and not a ride, a personal remove that stays in this
// browser, rides that carry the panel, and names this office's server looks
// up (never more than four at a time; a failed one is kept, a busy one is
// asked again).
//
// Locked offices (task ad60eb81): each button but this office is looked up,
// this office's floors too; an office answered as locked is not shown, and
// the numbers close up. A floor keeps its own name; its lookup only sets the
// lock. Every entry is asked again after an hour; until then, and through a
// refused or busy lookup, a lock stays.
//
// First open (task d2b62f44, Nil at sign-off: "a locked row must not show
// and then vanish"): an office's ride row shows only once this browser holds
// an answer for it (a kept entry, any age) or its lookup in this open ended
// without one (busy, refused, failed). This office always shows.
//
// A list that keeps its size (task ac0d71f6, Nil: "one blank row per office
// still loading; a blank row for an office the member cannot enter may
// vanish"): until that answer, the office holds a blank row in its own place
// - no number, no text, no control, hidden from screen readers - and the
// list is aria-busy. The answer turns the blank row into the ride row at the
// same place; a locked answer removes it. Numbers count the blank rows, so a
// number does not change when an answer lands. The list holds only rows: no
// loading line. Same height for every row is a layout property happy-dom
// cannot measure: scripts/loading-check.sh checks it.
//
// Markers the dialog carries: each panel button is an element with
// data-panel-url and data-panel-kind ("here", "floor", "visited",
// "snapshot"); an office floor also has data-floor-id; the open and remove
// controls are buttons with data-floor-action="open" and "remove"; the add
// button has data-floor-action="add"; an inline error has role="alert"; a
// blank row has data-panel-url and data-panel-waiting.
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();
const { act, fireEvent, render, waitFor } =
  await import("@testing-library/react");
const { ElevatorDialog } = await import("./ElevatorDialog.tsx");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { setApiShim, ApiError } = await import("../api.ts");
const { normaliseFloorUrl } = await import("../../shared/floors.ts");
const { createElement, Fragment } = await import("react");
const { ChatLinksToBrowser } =
  await import("../log-view/chat-link-browser.tsx");
const { leavePage } = await import("../test-support/ios-home-screen.ts");
const { blockStorage } = await import("../test-support/block-storage.ts");
const {
  commitPanel,
  readPanel,
  rememberName,
  saveFloorBrowser,
  PANEL_RECHECK_MS,
  PANEL_NAMES_STORAGE_KEY,
  FLOOR_BROWSER_STORAGE_KEY,
} = await import("../elevator-panel-store.ts");
const { mergePanels, panelButtons, readPanelFragment, sanitisePanel } =
  await import("../../shared/elevator-panel.ts");
afterAll(() => setApiShim(null));
afterEach(() => localStorage.clear());

import type { Floor } from "../../shared/floors.ts";
import type { Panel } from "../../shared/elevator-panel.ts";
import type { SafariEnv } from "../safari-link.ts";

const OWN = "https://here.example.com";
const named: Floor = {
  id: "f1",
  url: "https://harbor.example.com",
  name: "Harbor",
  addedAt: 1,
};
const unnamed: Floor = {
  id: "f2",
  url: "http://lab.example.org:4000",
  name: null,
  addedAt: 2,
};

type Call = { method: string; path: string; body: unknown };

// A name lookup answers as the server does for an office with no name.
const plainAnswer = async (call: Call): Promise<unknown> =>
  isNameAsk(call) ? { name: null } : {};

function open(
  floors: Floor[],
  answer: (call: Call) => Promise<unknown> = plainAnswer,
  env?: SafariEnv,
) {
  const calls: Call[] = [];
  setApiShim(async (method, path, body) => {
    const call = { method, path, body };
    calls.push(call);
    return answer(call);
  });
  const opened: string[] = [];
  let closes = 0;
  const props = {
    onClose: () => {
      closes++;
    },
    ownOrigin: OWN,
    openFloor: (url: string) => opened.push(url),
    ...(env ? { env } : {}),
  };
  // The page draws the sheet that asks for a browser beside the dialog.
  const withFloors = (list: Floor[]) =>
    onLanguage(
      null,
      createElement(
        Fragment,
        null,
        createElement(ChatLinksToBrowser),
        createElement(ElevatorDialog, props),
      ),
      { floors: list },
    );
  const view = render(withFloors(floors));
  const rows = () =>
    [
      ...view.container.querySelectorAll(
        "[data-floor-id]:not([data-panel-waiting])",
      ),
    ] as HTMLElement[];
  const action = (el: ParentNode, name: string) =>
    el.querySelector(`[data-floor-action="${name}"]`) as HTMLElement;
  const field = () => view.getByRole("textbox") as HTMLInputElement;
  const alertText = () =>
    view.queryByRole("alert")?.textContent?.trim() ?? null;
  // The blank rows of offices that still wait for their first answer.
  const blanks = () =>
    [
      ...view.container.querySelectorAll("[data-panel-waiting]"),
    ] as HTMLElement[];
  // Every first answer this open waited for has landed: no blank row. Assert
  // a count, never an element list: a failed toEqual on DOM elements
  // serialises them, and in a waitFor poll that runs out of memory.
  async function answered() {
    await waitFor(() => expect(blanks().length).toBe(0));
    await act(async () => {});
  }
  // floors_updated: the same open, with this office's new floors.
  function setFloors(list: Floor[]) {
    view.rerender(withFloors(list));
  }
  async function submit(text: string) {
    await act(async () => {
      fireEvent.change(field(), { target: { value: text } });
    });
    await act(async () => {
      fireEvent.click(action(view.container, "add"));
    });
  }
  return {
    view,
    calls,
    opened,
    rows,
    action,
    field,
    alertText,
    submit,
    blanks,
    answered,
    setFloors,
    closes: () => closes,
  };
}

describe("ElevatorDialog", () => {
  it("lists the floors in order, with the host when a floor has no name", async () => {
    const d = open([named, unnamed]);
    await d.answered();
    const rows = d.rows();
    expect(rows.map((r) => r.getAttribute("data-floor-id"))).toEqual([
      "f1",
      "f2",
    ]);
    expect(rows[0].textContent).toContain("Harbor");
    expect(rows[0].textContent).toContain("harbor.example.com");
    expect(rows[1].textContent).toContain("lab.example.org:4000");
    d.view.unmount();
  });

  it("opens a floor on a click, and a remove sends DELETE and opens nothing", async () => {
    const d = open([named, unnamed]);
    await d.answered();
    expect(d.rows().length).toBe(2);
    await act(async () => {
      fireEvent.click(d.action(d.rows()[1], "open"));
    });
    expect(d.opened.map((u) => new URL(u).origin)).toEqual([unnamed.url]);

    const remove = d.action(d.rows()[0], "remove");
    // An icon button still has a name for a screen reader.
    expect(
      (remove.getAttribute("aria-label") ?? remove.getAttribute("title") ?? "")
        .length,
    ).toBeGreaterThan(0);
    // Remove asks first (task c6589760): the first click arms it.
    await act(async () => {
      fireEvent.click(remove);
    });
    expect(notNameAsks(d.calls)).toEqual([]);
    expect(remove.hasAttribute("data-confirm-armed")).toBe(true);
    await act(async () => {
      fireEvent.click(remove);
    });
    expect(notNameAsks(d.calls)).toEqual([
      { method: "DELETE", path: "/api/floors/f1", body: undefined },
    ]);
    expect(d.opened.map((u) => new URL(u).origin)).toEqual([unnamed.url]);
    d.view.unmount();
  });

  // The dialog closes on Escape from a window listener (task c6589760): on
  // an armed remove, Escape ends the confirm and the dialog stays.
  it("Escape on an armed remove ends the confirm and keeps the dialog; the next Escape closes it", async () => {
    const d = open([named]);
    await d.answered();
    const remove = d.action(d.rows()[0], "remove");
    await act(async () => {
      fireEvent.click(remove);
    });
    expect(remove.hasAttribute("data-confirm-armed")).toBe(true);
    await act(async () => {
      fireEvent.keyDown(remove, { key: "Escape" });
    });
    expect([remove.hasAttribute("data-confirm-armed"), d.closes()]).toEqual([
      false,
      0,
    ]);
    await act(async () => {
      fireEvent.keyDown(remove, { key: "Escape" });
    });
    expect(d.closes()).toBe(1);
    expect(notNameAsks(d.calls)).toEqual([]);
    d.view.unmount();
  });

  it("adds a bare host as an https office and clears the field", async () => {
    const d = open([], async () => ({ floor: named }));
    await d.submit("harbor.example.com");
    await waitFor(() => expect(d.calls.length).toBe(1));
    const [call] = d.calls;
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/api/floors");
    const url = (call.body as { url: string }).url;
    expect(normaliseFloorUrl(url)).toBe("https://harbor.example.com");
    // The server takes the name from the other office, never from the body.
    expect(Object.keys(call.body as object)).toEqual(["url"]);
    await waitFor(() => expect(d.field().value).toBe(""));
    expect(d.alertText()).toBeNull();
    d.view.unmount();
  });

  it("refuses this office and an address that is not http(s) without a call", async () => {
    const d = open([]);
    await d.submit("HERE.example.com/lobby");
    const own = d.alertText();
    expect(own).toBeTruthy();
    await d.submit("ftp://files.example.com");
    expect(d.alertText()).toBeTruthy();
    expect(d.calls).toEqual([]);
    d.view.unmount();
  });

  it("shows each refusal inline, keeps the address, and tells them apart", async () => {
    let refusal = new ApiError(500, "unset", "unset");
    const d = open([], async () => {
      throw refusal;
    });
    const texts: string[] = [];
    for (const [i, [status, code]] of (
      [
        [422, "office_unreachable"],
        [409, "floor_exists"],
      ] as const
    ).entries()) {
      refusal = new ApiError(status, code, code);
      await d.submit("harbor.example.com");
      // The refusal of this round, not the alert left from the one before.
      await waitFor(() => expect(d.calls.length).toBe(i + 1));
      await act(async () => {});
      expect(d.alertText()).toBeTruthy();
      expect(d.field().value).toBe("harbor.example.com");
      texts.push(d.alertText()!);
    }
    await d.submit(OWN);
    expect(d.calls.length).toBe(2);
    texts.push(d.alertText()!);
    expect(new Set(texts).size).toBe(3);
    d.view.unmount();
  });

  // An unknown code falls back to the server's English detail, so a text that
  // differs from the unreachable one is not enough: the outdated text must come
  // from the catalog, which a second language shows.
  it("shows its own translated message for an office that must update first", async () => {
    const SERVER_DETAIL = "server detail";
    const shown = async (
      language: "en" | "ca",
      code: "office_outdated" | "office_unreachable",
    ) => {
      const calls: Call[] = [];
      setApiShim(async (method, path, body) => {
        calls.push({ method, path, body });
        throw new ApiError(422, code, SERVER_DETAIL);
      });
      const view = render(
        onLanguage(
          language,
          createElement(ElevatorDialog, {
            onClose: () => {},
            ownOrigin: OWN,
            openFloor: () => {},
          }),
          { floors: [] },
        ),
      );
      await act(async () => {
        fireEvent.change(view.getByRole("textbox"), {
          target: { value: "harbor.example.com" },
        });
      });
      await act(async () => {
        fireEvent.click(
          view.container.querySelector(
            '[data-floor-action="add"]',
          ) as HTMLElement,
        );
      });
      await waitFor(() => expect(calls.length).toBe(1));
      await act(async () => {});
      const text = view.queryByRole("alert")?.textContent?.trim() ?? "";
      view.unmount();
      return text;
    };
    const outdated = await shown("en", "office_outdated");
    const unreachable = await shown("en", "office_unreachable");
    const outdatedCa = await shown("ca", "office_outdated");
    expect(outdated.length).toBeGreaterThan(0);
    expect(outdated).not.toBe(SERVER_DETAIL);
    expect(outdated).not.toBe(unreachable);
    expect(outdatedCa.length).toBeGreaterThan(0);
    expect(outdatedCa).not.toBe(outdated);
  });

  it("sends one add while the server checks the address", async () => {
    let settle: (v: unknown) => void = () => {};
    const d = open(
      [],
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    await d.submit("harbor.example.com");
    await act(async () => {
      fireEvent.click(d.action(d.view.container, "add"));
    });
    expect(d.calls.length).toBe(1);
    await act(async () => {
      settle({ floor: named });
    });
    d.view.unmount();
  });
});

// Offices only this browser's panel holds.
const ATLAS = "https://atlas.example.com";
const COVE = "https://cove.example.com";
const DOCK = "http://dock.example.org:4000";

const panelOf = (p: Partial<Panel>): Panel => ({
  visited: p.visited ?? [],
  removed: p.removed ?? [],
  snapshots: p.snapshots ?? [],
});
// Atlas was visited first, with Cove as its floor; then this office.
const trip = panelOf({
  visited: [
    { url: ATLAS, addedAt: 1 },
    { url: OWN, addedAt: 2 },
  ],
  snapshots: [{ origin: ATLAS, rev: 1, floors: [COVE] }],
});
const seed = (p: Panel) => commitPanel(() => p);

const isNameAsk = (c: Call) =>
  c.method === "GET" && c.path.startsWith("/api/floors/name");
const namesAsked = (calls: Call[]) =>
  calls
    .filter(isNameAsk)
    .map((c) => new URL(c.path, "http://x").searchParams.get("url"));
const notNameAsks = (calls: Call[]) => calls.filter((c) => !isNameAsk(c));
const urlOfAsk = (c: Call) =>
  new URL(c.path, "http://x").searchParams.get("url") ?? "";

function panelRows(view: ReturnType<typeof render>) {
  return [
    ...view.container.querySelectorAll("[data-panel-url]"),
  ] as HTMLElement[];
}
const rowFor = (view: ReturnType<typeof render>, url: string) =>
  panelRows(view).find((r) => r.getAttribute("data-panel-url") === url)!;
const isBlank = (r: Element) => r.hasAttribute("data-panel-waiting");
// Each row as [url, kind] in order, a blank row as [url, "waiting"].
const shape = (view: ReturnType<typeof render>) =>
  panelRows(view).map((r) => [
    r.getAttribute("data-panel-url"),
    isBlank(r) ? "waiting" : r.getAttribute("data-panel-kind"),
  ]);
// The number each row shows, in order (the row's first aria-hidden span); a
// blank row shows none and reads as "".
const numbers = (view: ReturnType<typeof render>) =>
  panelRows(view).map((r) =>
    isBlank(r)
      ? ""
      : (r.querySelector('[aria-hidden="true"]')?.textContent ?? ""),
  );
// The element that holds the rows: aria-busy while a row waits.
const listOf = (view: ReturnType<typeof render>) =>
  rowFor(view, OWN).parentElement!;
// What a blank row must be: hidden from screen readers, no control, and no
// text (no number, name or host; white space only).
function expectBlank(row: HTMLElement) {
  expect(isBlank(row)).toBe(true);
  expect(row.getAttribute("aria-hidden")).toBe("true");
  expect(row.querySelector("button, a, input, [tabindex]") === null).toBe(true);
  expect((row.textContent ?? "").trim()).toBe("");
}
const HOUR_MS = 60 * 60 * 1000;

const lockedRefusal = () =>
  new ApiError(422, "office_locked", "the office is locked");

describe("ElevatorDialog panel", () => {
  it("lists the offices this browser rode through and their floors by address, with this office lit and not a ride", async () => {
    seed(trip);
    const d = open([named]);
    await d.answered();
    expect(shape(d.view)).toEqual([
      [ATLAS, "visited"],
      [COVE, "snapshot"],
      [named.url, "floor"],
      [OWN, "here"],
    ]);
    const here = rowFor(d.view, OWN);
    expect(d.action(here, "open")).toBeNull();
    expect(d.action(here, "remove")).toBeNull();
    expect(rowFor(d.view, named.url).getAttribute("data-floor-id")).toBe("f1");
    await act(async () => {});
    d.view.unmount();
  });

  it("removes a personal entry in this browser only, with its office's floors, and sends no call", async () => {
    seed(trip);
    const d = open([named]);
    await d.answered();
    // A personal remove asks first too (task c6589760).
    await act(async () => {
      fireEvent.click(d.action(rowFor(d.view, ATLAS), "remove"));
    });
    expect(
      d
        .action(rowFor(d.view, ATLAS), "remove")
        .hasAttribute("data-confirm-armed"),
    ).toBe(true);
    await act(async () => {
      fireEvent.click(d.action(rowFor(d.view, ATLAS), "remove"));
    });
    expect(notNameAsks(d.calls)).toEqual([]);
    expect(d.opened).toEqual([]);
    expect(shape(d.view)).toEqual([
      [named.url, "floor"],
      [OWN, "here"],
    ]);
    const kept = readPanel();
    expect(panelButtons(kept, OWN, [named]).map((b) => b.url)).toEqual([
      named.url,
      OWN,
    ]);
    d.view.unmount();
  });

  it("opens a ride that carries the panel as it is at the click, from this office", async () => {
    seed(trip);
    const d = open([named]);
    await d.answered();
    // Another tab rode to Dock after this dialog opened.
    commitPanel((p) =>
      mergePanels(
        p,
        panelOf({ visited: [{ url: DOCK, addedAt: 3 }] }),
        Date.now(),
      ),
    );
    await act(async () => {
      fireEvent.click(d.action(rowFor(d.view, COVE), "open"));
    });
    await act(async () => {
      fireEvent.click(d.action(rowFor(d.view, named.url), "open"));
    });
    expect(d.opened.map((u) => new URL(u).origin)).toEqual([COVE, named.url]);
    for (const url of d.opened) {
      const read = readPanelFragment(new URL(url).hash);
      expect(read?.from).toBe(OWN);
      const carried = sanitisePanel(read?.panel, Date.now());
      expect(carried.visited.map((x) => x.url).sort()).toEqual(
        [ATLAS, DOCK, OWN].sort(),
      );
      expect(carried.snapshots.find((x) => x.origin === ATLAS)?.floors).toEqual(
        [COVE],
      );
    }
    d.view.unmount();
  });

  it("asks this office's server for each entry's name, its own floors too, and shows the entry once it answers", async () => {
    seed(trip);
    const answers = new Map<string, (v: unknown) => void>();
    const d = open([named], (c) =>
      isNameAsk(c)
        ? new Promise((resolve) => answers.set(urlOfAsk(c), resolve))
        : Promise.resolve({}),
    );
    await waitFor(() => expect(answers.size).toBe(3));
    // Never for this office.
    expect(namesAsked(d.calls).sort()).toEqual([ATLAS, COVE, named.url].sort());
    // Until it answers, Atlas holds a blank row.
    expect(isBlank(rowFor(d.view, ATLAS))).toBe(true);
    await act(async () => {
      answers.get(ATLAS)!({ name: "Atlas Works" });
    });
    await waitFor(() =>
      expect(rowFor(d.view, ATLAS).textContent).toContain("Atlas Works"),
    );
    d.view.unmount();

    // A fresh answer is not asked again.
    const again = open([named], async (c) =>
      isNameAsk(c) ? { name: "Cove" } : {},
    );
    expect(rowFor(again.view, ATLAS).textContent).toContain("Atlas Works");
    await act(async () => {});
    expect(namesAsked(again.calls).sort()).toEqual([COVE, named.url].sort());
    again.view.unmount();
  });

  it("keeps a failed name until it is stale, and asks a busy one again at the next open", async () => {
    seed(trip);
    const answer = async (c: Call) => {
      if (!isNameAsk(c)) return {};
      if (urlOfAsk(c) === ATLAS)
        throw new ApiError(422, "office_unreachable", "unreachable");
      throw new ApiError(429, "too_many_requests", "busy");
    };
    const first = open([], answer);
    await waitFor(() => expect(namesAsked(first.calls).length).toBe(2));
    await act(async () => {});
    expect(rowFor(first.view, ATLAS).textContent).toContain(
      "atlas.example.com",
    );
    first.view.unmount();

    const second = open([], answer);
    await waitFor(() => expect(namesAsked(second.calls)).toEqual([COVE]));
    await act(async () => {});
    second.view.unmount();

    rememberName(
      ATLAS,
      null,
      [ATLAS, COVE, OWN],
      Date.now() - PANEL_RECHECK_MS - 1000,
    );
    const third = open([], answer);
    await waitFor(() =>
      expect(namesAsked(third.calls).sort()).toEqual([ATLAS, COVE].sort()),
    );
    await act(async () => {});
    third.view.unmount();
  });

  it("hides a floor and a personal entry answered as locked, closes up the numbers, and hides them at once at the next open", async () => {
    seed(trip);
    const d = open([named, unnamed], async (c) => {
      if (!isNameAsk(c)) return {};
      const url = urlOfAsk(c);
      if (url === ATLAS || url === named.url) throw lockedRefusal();
      return { name: url === COVE ? "Cove" : null };
    });
    // Before the answers: a blank row in each office's place.
    expect(shape(d.view)).toEqual([
      [ATLAS, "waiting"],
      [COVE, "waiting"],
      [named.url, "waiting"],
      [OWN, "here"],
      [unnamed.url, "waiting"],
    ]);
    await waitFor(() =>
      expect(shape(d.view)).toEqual([
        [COVE, "snapshot"],
        [OWN, "here"],
        [unnamed.url, "floor"],
      ]),
    );
    expect(numbers(d.view)).toEqual(["1", "2", "3"]);
    d.view.unmount();

    // A fresh lock hides the row before any answer, and is not asked again.
    const again = open([named, unnamed], (c) =>
      isNameAsk(c) ? new Promise(() => {}) : Promise.resolve({}),
    );
    expect(shape(again.view)).toEqual([
      [COVE, "snapshot"],
      [OWN, "here"],
      [unnamed.url, "floor"],
    ]);
    await act(async () => {});
    expect(namesAsked(again.calls)).toEqual([]);
    again.view.unmount();
  });

  it("labels a floor with its own name, never the name its lookup answers", async () => {
    seed(
      panelOf({
        visited: [
          { url: ATLAS, addedAt: 1 },
          { url: OWN, addedAt: 2 },
        ],
      }),
    );
    const d = open([named, unnamed], async (c) =>
      isNameAsk(c) ? { name: "Card Name" } : {},
    );
    // The answers arrived: the personal entry shows the card's name.
    await waitFor(() =>
      expect(rowFor(d.view, ATLAS).textContent).toContain("Card Name"),
    );
    expect(namesAsked(d.calls).sort()).toEqual(
      [ATLAS, named.url, unnamed.url].sort(),
    );
    await act(async () => {});
    const harbor = rowFor(d.view, named.url).textContent ?? "";
    const lab = rowFor(d.view, unnamed.url).textContent ?? "";
    expect(harbor).toContain("Harbor");
    expect(harbor).not.toContain("Card Name");
    expect(lab).toContain("lab.example.org:4000");
    expect(lab).not.toContain("Card Name");
    d.view.unmount();
  });

  it("asks every entry again after an hour, keeps a locked one hidden until the answer, and shows it once the office opens", async () => {
    seed(trip);
    const keep = [ATLAS, COVE, OWN, named.url];
    const old = Date.now() - HOUR_MS - 1000;
    rememberName(ATLAS, null, keep, old, true);
    rememberName(COVE, "Cove", keep, old);
    // A lock from a minute ago: fresh.
    rememberName(named.url, null, keep, Date.now() - 60_000, true);
    const answers = new Map<string, (v: unknown) => void>();
    const d = open([named], (c) =>
      isNameAsk(c)
        ? new Promise((resolve) => answers.set(urlOfAsk(c), resolve))
        : Promise.resolve({}),
    );
    expect(shape(d.view)).toEqual([
      [COVE, "snapshot"],
      [OWN, "here"],
    ]);
    await waitFor(() => expect(answers.size).toBe(2));
    expect(namesAsked(d.calls).sort()).toEqual([ATLAS, COVE].sort());
    await act(async () => {
      answers.get(ATLAS)!({ name: "Atlas Works" });
      answers.get(COVE)!({ name: "Cove" });
    });
    await waitFor(() =>
      expect(shape(d.view)).toEqual([
        [ATLAS, "visited"],
        [COVE, "snapshot"],
        [OWN, "here"],
      ]),
    );
    expect(rowFor(d.view, ATLAS).textContent).toContain("Atlas Works");
    expect(numbers(d.view)).toEqual(["1", "2", "3"]);
    d.view.unmount();
  });

  it("keeps a lock through a busy, refused or failed lookup, and drops it when the office does not answer", async () => {
    seed(trip);
    const keep = [ATLAS, COVE, OWN, named.url, unnamed.url];
    const old = Date.now() - HOUR_MS - 1000;
    for (const url of [ATLAS, COVE, named.url, unnamed.url])
      rememberName(url, null, keep, old, true);
    const d = open([named, unnamed], async (c) => {
      if (!isNameAsk(c)) return {};
      const url = urlOfAsk(c);
      if (url === ATLAS) throw new ApiError(429, "too_many_requests", "busy");
      if (url === named.url) throw new ApiError(403, "forbidden", "no");
      if (url === unnamed.url) throw new TypeError("network down");
      throw new ApiError(422, "office_unreachable", "unreachable");
    });
    expect(shape(d.view)).toEqual([[OWN, "here"]]);
    await waitFor(() => expect(namesAsked(d.calls).length).toBe(4));
    // A down office cannot be told from a short outage: it shows again.
    await waitFor(() =>
      expect(shape(d.view)).toEqual([
        [COVE, "snapshot"],
        [OWN, "here"],
      ]),
    );
    await act(async () => {});
    expect(shape(d.view)).toEqual([
      [COVE, "snapshot"],
      [OWN, "here"],
    ]);
    // A lock kept through an ended lookup leaves no blank row, and the list
    // is not busy.
    expect(d.blanks().length).toBe(0);
    expect(listOf(d.view).hasAttribute("aria-busy")).toBe(false);
    d.view.unmount();
  });

  it("asks at most four names at a time", async () => {
    const many = Array.from(
      { length: 6 },
      (_, i) => `https://office${i}.example.com`,
    );
    seed(
      panelOf({
        visited: [
          ...many.map((url, i) => ({ url, addedAt: i + 1 })),
          { url: OWN, addedAt: 10 },
        ],
      }),
    );
    const answers: Array<(v: unknown) => void> = [];
    const d = open([], (c) =>
      isNameAsk(c)
        ? new Promise((resolve) => answers.push(resolve))
        : Promise.resolve({}),
    );
    await waitFor(() => expect(answers.length).toBe(4));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(answers.length).toBe(4);
    await act(async () => {
      answers[0]({ name: "First" });
    });
    await waitFor(() => expect(answers.length).toBe(5));
    await act(async () => {
      for (const resolve of answers) resolve({ name: null });
    });
    await waitFor(() => expect(answers.length).toBe(6));
    await act(async () => {
      answers[5]({ name: null });
    });
    d.view.unmount();
  });
});

describe("ElevatorDialog first open", () => {
  type Pending = {
    resolve: (v: unknown) => void;
    reject: (e: unknown) => void;
  };
  // Name lookups that wait for the test; other calls answer at once.
  function heldAnswers() {
    const held = new Map<string, Pending>();
    const answer = (c: Call) =>
      isNameAsk(c)
        ? new Promise((resolve, reject) =>
            held.set(urlOfAsk(c), { resolve, reject }),
          )
        : Promise.resolve({});
    return { held, answer };
  }
  // Every panel url the dialog ever showed a ride row for, between two looks
  // too: a row added as a ride row, or a blank row that lost its waiting
  // mark (React may keep the element and change its attributes).
  function watchRows(view: ReturnType<typeof render>) {
    const seen = new Set<string>();
    const note = (records: MutationRecord[]) => {
      for (const r of records) {
        if (
          r.type === "attributes" &&
          r.oldValue !== null &&
          r.target instanceof Element &&
          r.target.hasAttribute("data-panel-url")
        )
          seen.add(r.target.getAttribute("data-panel-url")!);
        for (const node of r.addedNodes) {
          if (!(node instanceof Element)) continue;
          for (const el of [node, ...node.querySelectorAll("[data-panel-url]")])
            if (el.hasAttribute("data-panel-url") && !isBlank(el))
              seen.add(el.getAttribute("data-panel-url")!);
        }
      }
    };
    const observer = new MutationObserver(note);
    observer.observe(view.container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-panel-waiting"],
      attributeOldValue: true,
    });
    return {
      seen: () => {
        note(observer.takeRecords());
        return seen;
      },
      stop: () => observer.disconnect(),
    };
  }

  it("holds a blank row in each waiting office's place, turns it into the ride row there, and removes it for a locked office", async () => {
    seed(trip);
    const { held, answer } = heldAnswers();
    const d = open([named], answer);
    const watch = watchRows(d.view);
    // At once: this office, and a blank row for each other office, in panel
    // order; the numbers count the blank rows.
    expect(shape(d.view)).toEqual([
      [ATLAS, "waiting"],
      [COVE, "waiting"],
      [named.url, "waiting"],
      [OWN, "here"],
    ]);
    expect(numbers(d.view)).toEqual(["", "", "", "4"]);
    for (const row of d.blanks()) expectBlank(row);
    const list = listOf(d.view);
    expect(list.getAttribute("aria-busy")).toBe("true");
    // The list holds rows only: no loading line beside them.
    expect(
      [...list.children].every((c) => c.hasAttribute("data-panel-url")),
    ).toBe(true);
    await waitFor(() => expect(held.size).toBe(3));

    // The floor answers: its blank row becomes its ride row, in place, and
    // no number moves.
    await act(async () => {
      held.get(named.url)!.resolve({ name: null });
    });
    await waitFor(() =>
      expect(shape(d.view)).toEqual([
        [ATLAS, "waiting"],
        [COVE, "waiting"],
        [named.url, "floor"],
        [OWN, "here"],
      ]),
    );
    expect(numbers(d.view)).toEqual(["", "", "3", "4"]);
    expect(listOf(d.view).getAttribute("aria-busy")).toBe("true");

    // Atlas is locked: its blank row goes, and the numbers after it close up.
    await act(async () => {
      held.get(ATLAS)!.reject(lockedRefusal());
    });
    await waitFor(() =>
      expect(shape(d.view)).toEqual([
        [COVE, "waiting"],
        [named.url, "floor"],
        [OWN, "here"],
      ]),
    );
    expect(numbers(d.view)).toEqual(["", "2", "3"]);
    // Cove still waits.
    expect(listOf(d.view).getAttribute("aria-busy")).toBe("true");

    await act(async () => {
      held.get(COVE)!.resolve({ name: "Cove" });
    });
    await waitFor(() => expect(d.blanks().length).toBe(0));
    expect(shape(d.view)).toEqual([
      [COVE, "snapshot"],
      [named.url, "floor"],
      [OWN, "here"],
    ]);
    expect(numbers(d.view)).toEqual(["1", "2", "3"]);
    expect(rowFor(d.view, COVE).textContent).toContain("Cove");
    expect(listOf(d.view).hasAttribute("aria-busy")).toBe(false);
    // The watch saw the ride rows that came; the locked office's never came.
    const seen = watch.seen();
    expect(seen.has(COVE) && seen.has(named.url)).toBe(true);
    expect(seen.has(ATLAS)).toBe(false);
    watch.stop();
    d.view.unmount();
  });

  it("shows an office whose lookup is busy, refused or fails, asks it once, and leaves no blank row", async () => {
    seed(trip);
    const d = open([named, unnamed], async (c) => {
      if (!isNameAsk(c)) return {};
      const url = urlOfAsk(c);
      if (url === ATLAS) throw new ApiError(429, "too_many_requests", "busy");
      if (url === COVE) throw new TypeError("network down");
      if (url === named.url) throw new ApiError(403, "forbidden", "no");
      throw new ApiError(422, "office_unreachable", "unreachable");
    });
    expect(d.blanks().length).toBe(4);
    await d.answered();
    expect(listOf(d.view).hasAttribute("aria-busy")).toBe(false);
    expect(shape(d.view)).toEqual([
      [ATLAS, "visited"],
      [COVE, "snapshot"],
      [named.url, "floor"],
      [OWN, "here"],
      [unnamed.url, "floor"],
    ]);
    expect(numbers(d.view)).toEqual(["1", "2", "3", "4", "5"]);
    expect(namesAsked(d.calls).sort()).toEqual(
      [ATLAS, COVE, named.url, unnamed.url].sort(),
    );
    d.view.unmount();
  });

  it("keeps showing an office whose lookup ended without an answer when the floors change in the same open", async () => {
    seed(trip);
    let atlasAsks = 0;
    const d = open([named], (c) => {
      if (!isNameAsk(c)) return Promise.resolve({});
      if (urlOfAsk(c) !== ATLAS) return Promise.resolve({ name: null });
      // Busy the first time; the second lookup never answers.
      if (++atlasAsks === 1)
        return Promise.reject(new ApiError(429, "too_many_requests", "busy"));
      return new Promise(() => {});
    });
    await d.answered();
    expect(rowFor(d.view, ATLAS)).toBeDefined();

    // Another member adds a floor: the dialog asks again for each office
    // without a kept answer, Atlas included.
    await act(async () => {
      d.setFloors([named, unnamed]);
    });
    await waitFor(() => expect(atlasAsks).toBe(2));
    expect(rowFor(d.view, ATLAS)).toBeDefined();
    await d.answered();
    expect(shape(d.view)).toEqual([
      [ATLAS, "visited"],
      [COVE, "snapshot"],
      [named.url, "floor"],
      [OWN, "here"],
      [unnamed.url, "floor"],
    ]);
    d.view.unmount();
  });

  it("shows a kept answer at once, of any age, with no blank row and no busy list while it is asked again", async () => {
    seed(trip);
    const keep = [ATLAS, COVE, OWN, named.url];
    rememberName(ATLAS, "Atlas Works", keep);
    rememberName(COVE, "Cove", keep, Date.now() - HOUR_MS - 1000);
    rememberName(named.url, null, keep);
    const { held, answer } = heldAnswers();
    const d = open([named], answer);
    const expected = [
      [ATLAS, "visited"],
      [COVE, "snapshot"],
      [named.url, "floor"],
      [OWN, "here"],
    ];
    expect(shape(d.view)).toEqual(expected);
    expect(listOf(d.view).hasAttribute("aria-busy")).toBe(false);
    // The stale one is asked again, and shows while it is.
    await waitFor(() => expect([...held.keys()]).toEqual([COVE]));
    expect(shape(d.view)).toEqual(expected);
    expect(listOf(d.view).hasAttribute("aria-busy")).toBe(false);
    d.view.unmount();
  });

  it("with storage that keeps no answer, shows an answered office and keeps a locked one hidden", async () => {
    seed(trip);
    const blocked = blockStorage(PANEL_NAMES_STORAGE_KEY, "setItem");
    try {
      const d = open([], async (c) => {
        if (!isNameAsk(c)) return {};
        if (urlOfAsk(c) === ATLAS) throw lockedRefusal();
        return { name: "Cove" };
      });
      await d.answered();
      expect(blocked.calls.length).toBeGreaterThan(0);
      expect(shape(d.view)).toEqual([
        [COVE, "snapshot"],
        [OWN, "here"],
      ]);
      expect(rowFor(d.view, COVE).textContent).toContain("Cove");
      d.view.unmount();
    } finally {
      blocked.restore();
    }
    expect(localStorage.getItem(PANEL_NAMES_STORAGE_KEY)).toBeNull();
  });
});

// On a phone (task f134b222, Nil's iPhone, 2026-11-06): the dialog sat at the
// top of the screen, the keyboard pushed it up, and it stayed off center after
// the keyboard closed. The overlay now covers the visible area - the part
// above the keyboard, where iOS moved it - and the dialog centers in it with
// auto margins, which keep the top reachable when the list is taller than the
// area. iOS scrolls the page under the keyboard; that scroll is undone.
describe("ElevatorDialog on a phone", () => {
  const LAYOUT = 844;

  // A stubbed visual viewport, window height and page scroll; `scrolls`
  // records each scrollTo, which puts the page back at the top.
  function phoneWindow(withViewport: boolean) {
    const saved = {
      innerHeight: Object.getOwnPropertyDescriptor(window, "innerHeight"),
      scrollY: Object.getOwnPropertyDescriptor(window, "scrollY"),
      scrollTo: Object.getOwnPropertyDescriptor(window, "scrollTo"),
    };
    let pageScroll = 0;
    const scrolls: unknown[][] = [];
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: LAYOUT,
    });
    Object.defineProperty(window, "scrollY", {
      configurable: true,
      get: () => pageScroll,
    });
    Object.defineProperty(window, "scrollTo", {
      configurable: true,
      value: (...args: unknown[]) => {
        scrolls.push(args);
        pageScroll = 0;
      },
    });
    const viewport = Object.assign(new EventTarget(), {
      offsetTop: 0,
      offsetLeft: 0,
      height: LAYOUT,
      width: 390,
      scale: 1,
    });
    if (withViewport)
      Object.defineProperty(window, "visualViewport", {
        configurable: true,
        value: viewport,
      });
    return {
      viewport,
      scrolls,
      scrollPage: (y: number) => {
        pageScroll = y;
      },
      async move(
        next: { offsetTop: number; height: number },
        event: "resize" | "scroll",
      ) {
        Object.assign(viewport, next);
        await act(async () => {
          viewport.dispatchEvent(new Event(event));
        });
      },
      restore() {
        Reflect.deleteProperty(window, "visualViewport");
        for (const [key, desc] of Object.entries(saved)) {
          if (desc) Object.defineProperty(window, key, desc);
          else Reflect.deleteProperty(window, key);
        }
      },
    };
  }

  function mount(isMobile: boolean) {
    setApiShim(async () => ({}));
    const view = render(
      onLanguage(
        null,
        createElement(ElevatorDialog, {
          onClose: () => {},
          ownOrigin: OWN,
          openFloor: () => {},
        }),
        { floors: [named], isMobile },
      ),
    );
    const dialog = view.getByRole("dialog") as HTMLElement;
    const overlay = dialog.parentElement as HTMLElement;
    // Placed by top and bottom, not a height: with the keyboard closed that
    // is the full box of whatever holds it (the demo puts the office under
    // its banner, in a transformed box).
    const box = () => ({
      top: overlay.style.top,
      bottom: overlay.style.bottom,
    });
    return { view, dialog, overlay, box };
  }

  it("covers the visible area as the keyboard opens, moves and closes", async () => {
    const w = phoneWindow(true);
    try {
      const d = mount(true);
      expect(d.box()).toEqual({ top: "0px", bottom: "0px" });
      // The member taps the field: the keyboard takes the lower half.
      await w.move({ offsetTop: 0, height: 400 }, "resize");
      expect(d.box()).toEqual({ top: "0px", bottom: `${LAYOUT - 400}px` });
      // iOS moves the visible area down under the keyboard.
      await w.move({ offsetTop: 150, height: 400 }, "scroll");
      expect(d.box()).toEqual({
        top: "150px",
        bottom: `${LAYOUT - 550}px`,
      });
      // The keyboard closes: the whole screen again, so the dialog is
      // centered in it (Nil: "even when dismissing it still not centered").
      await w.move({ offsetTop: 0, height: LAYOUT }, "resize");
      expect(d.box()).toEqual({ top: "0px", bottom: "0px" });
      // The Home Screen app reports an offset the window cannot hold: the
      // overlay stays inside the window and keeps its height.
      await w.move({ offsetTop: 600, height: 400 }, "resize");
      expect(d.box()).toEqual({ top: `${LAYOUT - 400}px`, bottom: "0px" });
      d.view.unmount();
    } finally {
      w.restore();
    }
  });

  it("undoes the page scroll iOS adds, and only while it is open", async () => {
    const w = phoneWindow(true);
    try {
      const d = mount(true);
      const before = w.scrolls.length;
      // No page scroll: nothing to undo.
      await w.move({ offsetTop: 0, height: 400 }, "resize");
      expect(w.scrolls.length).toBe(before);
      // iOS scrolled the page to show the field.
      w.scrollPage(300);
      expect(window.scrollY).toBe(300);
      await w.move({ offsetTop: 300, height: 400 }, "scroll");
      expect(w.scrolls.length - before).toBe(1);
      expect(window.scrollY).toBe(0);
      // Closed: the listeners are gone, a later scroll is the page's own.
      d.view.unmount();
      const closed = w.scrolls.length;
      w.scrollPage(300);
      await w.move({ offsetTop: 0, height: LAYOUT }, "resize");
      await w.move({ offsetTop: 0, height: LAYOUT }, "scroll");
      expect(w.scrolls.length).toBe(closed);
    } finally {
      w.restore();
    }
  });

  it("leaves the overlay to the stylesheet without a visual viewport, and on a desktop", async () => {
    // A phone browser without visualViewport: the full window, as before.
    const bare = phoneWindow(false);
    try {
      expect("visualViewport" in window).toBe(false);
      const d = mount(true);
      expect(d.box()).toEqual({ top: "", bottom: "" });
      d.view.unmount();
    } finally {
      bare.restore();
    }
    // A desktop window does not follow the visual viewport (a pinch zoom
    // moves it), and its page scroll is its own.
    const w = phoneWindow(true);
    try {
      w.scrollPage(300);
      const d = mount(false);
      await w.move({ offsetTop: 100, height: 400 }, "resize");
      await w.move({ offsetTop: 100, height: 400 }, "scroll");
      expect(d.box()).toEqual({ top: "", bottom: "" });
      expect(w.scrolls.length).toBe(0);
      d.view.unmount();
    } finally {
      w.restore();
    }
  });

  // Auto margins center the dialog in the overlay when it fits, and start it
  // at the top when the list is taller (center alignment would push its top
  // out of reach). happy-dom has no layout: the live check measures it.
  for (const isMobile of [true, false]) {
    it(`centers the dialog with auto margins (${isMobile ? "phone" : "desktop"})`, () => {
      const d = mount(isMobile);
      expect([d.dialog.style.marginTop, d.dialog.style.marginBottom]).toEqual([
        "auto",
        "auto",
      ]);
      expect(d.overlay.style.alignItems).not.toBe("center");
      d.view.unmount();
    });
  }
});

// Floors open in the member's browser (task 67fa3634): from the iOS Home
// Screen app a ride leaves for Safari (x-safari-https://) or, by the saved
// choice, Chrome (googlechromes://, googlechrome:// for http). The choice is
// a group with data-floor-browser; its buttons carry
// data-floor-browser-option="safari" and "chrome". With no choice yet, a ride
// asks for it on the sheet of ui/open-in-browser.dom.test.tsx (task 7800e38b).
describe("ElevatorDialog floor browser", () => {
  const HOME_SCREEN: SafariEnv = { ios: true, standalone: true, iosMajor: 17 };

  // Ends the wait for Chrome that a ride started.
  afterEach(() => act(() => leavePage()));

  const sheet = () =>
    document.body.querySelector<HTMLElement>("[data-open-links-sheet]");
  const pressed = (view: { container: HTMLElement }) =>
    [...group(view)!.querySelectorAll('[aria-pressed="true"]')].map((o) =>
      o.getAttribute("data-floor-browser-option"),
    );
  const group = (view: { container: HTMLElement }) =>
    view.container.querySelector("[data-floor-browser]") as HTMLElement | null;
  const option = (view: { container: HTMLElement }, b: string) =>
    view.container.querySelector(
      `[data-floor-browser-option="${b}"]`,
    ) as HTMLElement;

  async function rideTo(d: ReturnType<typeof open>, url: string) {
    await d.answered();
    const row = d
      .rows()
      .find((r) => r.textContent?.includes(new URL(url).host)) as HTMLElement;
    await act(async () => {
      fireEvent.click(d.action(row, "open"));
    });
    return d.opened[d.opened.length - 1];
  }

  // The ride's own address under the browser scheme: the scheme maps, and
  // the host, path and panel fragment are the ride's.
  function expectRide(opened: string, scheme: string, floorUrl: string) {
    const plain = floorUrl.replace(/^https?:\/\//, "");
    expect(opened.startsWith(`${scheme}${plain}/#`)).toBe(true);
    const back = new URL("https://" + opened.slice(scheme.length));
    expect(readPanelFragment(back.hash)?.from).toBe(OWN);
  }

  it("asks for the browser on a ride with no choice, and goes on in the one picked", async () => {
    const d = open([named, unnamed], undefined, HOME_SCREEN);
    expect(pressed(d.view)).toEqual([]);
    await rideTo(d, named.url);
    expect(d.opened).toEqual([]);
    expect(sheet() !== null).toBe(true);
    await act(async () => {
      fireEvent.click(
        sheet()!.querySelector('[data-floor-browser-option="chrome"]')!,
      );
    });
    expect([d.opened.length, sheet() === null]).toEqual([1, true]);
    expectRide(d.opened[0], "googlechromes://", named.url);
    expect(pressed(d.view)).toEqual(["chrome"]);
    expectRide(await rideTo(d, unnamed.url), "googlechrome://", unnamed.url);
    expect(sheet() === null).toBe(true);
    d.view.unmount();
  });

  it("Escape on the question closes it and keeps the dialog; the next Escape closes the dialog", async () => {
    const d = open([named], undefined, HOME_SCREEN);
    await rideTo(d, named.url);
    expect(sheet() !== null).toBe(true);
    await act(async () => {
      fireEvent.keyDown(document.body, { key: "Escape" });
    });
    expect([sheet() === null, d.closes(), d.opened.length]).toEqual([
      true,
      0,
      0,
    ]);
    await act(async () => {
      fireEvent.keyDown(document.body, { key: "Escape" });
    });
    expect(d.closes()).toBe(1);
    d.view.unmount();
  });

  it("opens floors in Chrome after a click on Chrome, keeps the choice for the next open, and the click itself opens nothing", async () => {
    const d = open([named, unnamed], undefined, HOME_SCREEN);
    await act(async () => {
      fireEvent.click(option(d.view, "chrome"));
    });
    expect([d.opened.length, d.closes()]).toEqual([0, 0]);
    expect(option(d.view, "chrome").getAttribute("aria-pressed")).toBe("true");
    expect(option(d.view, "safari").getAttribute("aria-pressed")).toBe("false");
    expectRide(await rideTo(d, named.url), "googlechromes://", named.url);
    expectRide(await rideTo(d, unnamed.url), "googlechrome://", unnamed.url);
    d.view.unmount();

    const again = open([named], undefined, HOME_SCREEN);
    expect(option(again.view, "chrome").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expectRide(await rideTo(again, named.url), "googlechromes://", named.url);
    // And back.
    await act(async () => {
      fireEvent.click(option(again.view, "safari"));
    });
    expectRide(await rideTo(again, named.url), "x-safari-https://", named.url);
    again.view.unmount();
  });

  it("names the choice for a screen reader", () => {
    const d = open([named], undefined, HOME_SCREEN);
    const g = group(d.view)!;
    expect(g.getAttribute("role")).toBe("group");
    const labelId = g.getAttribute("aria-labelledby") ?? "";
    const label = labelId ? document.getElementById(labelId) : null;
    expect((label?.textContent ?? "").trim().length).toBeGreaterThan(0);
    d.view.unmount();
  });

  // Blocked storage throws on the choice's key only, so the panel keeps
  // working and the test pins the choice's own fallback.
  const blockChoiceStorage = (method: "getItem" | "setItem") =>
    blockStorage(FLOOR_BROWSER_STORAGE_KEY, method);

  it("shows no choice, and asks on a ride, when storage throws on the read", async () => {
    localStorage.setItem(FLOOR_BROWSER_STORAGE_KEY, "chrome");
    const blocked = blockChoiceStorage("getItem");
    try {
      const d = open([named], undefined, HOME_SCREEN);
      expect(blocked.calls.length).toBeGreaterThan(0);
      expect(pressed(d.view)).toEqual([]);
      await rideTo(d, named.url);
      expect([d.opened.length, sheet() !== null]).toEqual([0, true]);
      await act(async () => {
        fireEvent.click(sheet()!.querySelector("[data-open-links-close]")!);
      });
      d.view.unmount();
    } finally {
      blocked.restore();
    }
  });

  it("keeps a choice it cannot save for this open", async () => {
    const blocked = blockChoiceStorage("setItem");
    try {
      const d = open([named], undefined, HOME_SCREEN);
      await act(async () => {
        fireEvent.click(option(d.view, "chrome"));
      });
      expect(blocked.calls.length).toBeGreaterThan(0);
      expectRide(await rideTo(d, named.url), "googlechromes://", named.url);
      d.view.unmount();
    } finally {
      blocked.restore();
    }
    expect(localStorage.getItem(FLOOR_BROWSER_STORAGE_KEY)).toBeNull();
    // A saved choice drops the one held in memory.
    saveFloorBrowser("safari");
  });

  it("shows no choice and opens the plain address off the Home Screen app, on iOS 16, and off iOS, whatever is saved", async () => {
    localStorage.setItem(FLOOR_BROWSER_STORAGE_KEY, "chrome");
    for (const env of [
      { ...HOME_SCREEN, standalone: false },
      { ...HOME_SCREEN, iosMajor: 16 },
      { ios: false, standalone: true, iosMajor: null },
      { ios: false, standalone: false, iosMajor: null },
    ]) {
      const d = open([named], undefined, env);
      expect(group(d.view)).toBeNull();
      expect(option(d.view, "chrome")).toBeNull();
      expectRide(await rideTo(d, named.url), "https://", named.url);
      d.view.unmount();
    }
  });
});
