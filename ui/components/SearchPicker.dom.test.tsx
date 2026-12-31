// The searchable menu: what a member can do with it by keyboard, by mouse and
// on a phone, and what it leaves alone (the form it is in, the page's Escape).
// What a search finds is in ui/search-picker.test.ts. No test DOM has a
// layout: the popover's side and the sheet above the keyboard are checked in a
// browser.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { useState } from "react";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { SearchPicker } = await import("./SearchPicker.tsx");
const { stateWithSelfUser } =
  await import("../test-support/language-fixture.tsx");
const { StateCtx, DispatchCtx } = await import("../store.tsx");
const { LanguageProvider } = await import("../i18n.tsx");
const { press, searchPicker } =
  await import("../test-support/search-picker.ts");

type PickerSection = import("../search-picker.ts").PickerSection;

const SECTIONS: PickerSection[] = [
  { id: "self", items: [{ value: "me", label: "Myself" }] },
  {
    id: "other",
    items: [{ value: "#new", label: "Someone new" }],
    always: true,
  },
  {
    id: "groups",
    label: "Groups",
    items: [
      { value: "g1", label: "Choir", data: true },
      { value: "g2", label: "Tennis", data: true },
    ],
  },
  {
    id: "people",
    label: "People",
    items: [
      { value: "p1", label: "Chloe", data: true, detail: "+447700900123" },
      { value: "p2", label: "Tess", data: true },
    ],
  },
];

let picks: [string, string][] = [];
let submits = 0;
beforeEach(() => {
  picks = [];
  submits = 0;
});

function Form({ start, disabled }: { start: string; disabled: boolean }) {
  const [value, setValue] = useState(start);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submits++;
      }}
    >
      <span id="menu-label">Chat</span>
      <SearchPicker
        name="menu"
        value={value}
        sections={SECTIONS}
        prompt="Choose"
        searchLabel="Search here"
        labelledBy="menu-label"
        disabled={disabled}
        onPick={(next, query) => {
          picks.push([next, query]);
          setValue(next);
        }}
      />
      <input data-after="" />
      <button type="submit">Save</button>
    </form>
  );
}

function show({ start = "", disabled = false, phone = false } = {}) {
  const view = render(
    <StateCtx.Provider value={stateWithSelfUser(null, { isMobile: phone })}>
      <DispatchCtx.Provider value={() => {}}>
        <LanguageProvider>
          <Form start={start} disabled={disabled} />
        </LanguageProvider>
      </DispatchCtx.Provider>
    </StateCtx.Provider>,
  );
  return { view, ...searchPicker(view.container, "menu") };
}

// Where the focus is, as a word: a failed toBe on two nodes dumps the DOM.
const focus = () => {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement)) return "nothing";
  if (el.matches("[data-search-picker]")) return "trigger";
  if (el.matches('input[type="search"]')) return "search";
  if (el.matches("[data-after]")) return "after";
  if (el === document.body) return "body";
  return el.querySelector('[role="listbox"]') ? "sheet" : el.tagName;
};

// Sends the key where the focus is. False: the browser's own act is stopped.
async function key(name: string, more: object = {}): Promise<boolean> {
  let goesOn = true;
  await act(async () => {
    goesOn = fireEvent.keyDown(document.activeElement ?? document.body, {
      key: name,
      ...more,
    });
  });
  return goesOn;
}

describe("SearchPicker", () => {
  it("shows the prompt, then the picked label, and is named by its label and what it shows", async () => {
    const m = show();
    const named = () =>
      (m.trigger().getAttribute("aria-labelledby") ?? "")
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? `no ${id}`)
        .join(" ");
    expect(m.trigger().textContent).toBe("Choose");
    expect(named()).toBe("Chat Choose");
    expect(m.trigger().getAttribute("aria-haspopup")).toBe("listbox");
    await m.pick("p1");
    expect(m.value()).toBe("p1");
    expect(m.trigger().textContent).toBe("Chloe");
    expect(named()).toBe("Chat Chloe");
  });

  it("disabled, it does not open", async () => {
    const m = show({ disabled: true });
    expect(m.trigger().disabled).toBe(true);
    await press(m.trigger());
    expect(m.isOpen()).toBe(false);
    expect(document.querySelectorAll('[role="listbox"]').length).toBe(0);
  });

  it("opens on the whole list with the focus in the search field; a second press closes it", async () => {
    const m = show({ start: "g2" });
    await press(m.trigger());
    expect(m.sections()).toEqual([
      ["self", ["me"]],
      ["other", ["#new"]],
      ["groups", ["g1", "g2"]],
      ["people", ["p1", "p2"]],
    ]);
    expect(focus()).toBe("search");
    expect(m.field().getAttribute("aria-controls")).toBe(m.list().id);
    expect(m.list().id).not.toBe("");
    const selected = m
      .list()
      .querySelectorAll<HTMLElement>('[role="option"][aria-selected="true"]');
    expect([...selected].map((el) => el.dataset.pickerOption)).toEqual(["g2"]);
    await press(m.trigger());
    expect(m.isOpen()).toBe(false);
    expect(picks).toEqual([]);
  });

  it("names each group by its heading, and only the member's data is kept from translation", async () => {
    const m = show({ start: "g1" });
    await m.open();
    const heading = (value: string) => {
      const group = m.row(value).closest('[role="group"]');
      const id = group?.getAttribute("aria-labelledby");
      return id ? document.getElementById(id)?.textContent : null;
    };
    expect([heading("g1"), heading("p1")]).toEqual(["Groups", "People"]);
    expect(m.row("p1").textContent).toContain("+447700900123");

    const kept = (el: HTMLElement) =>
      el.closest('[translate="no"]') !== null ||
      el.querySelector('[translate="no"]') !== null;
    expect([kept(m.row("g1")), kept(m.row("#new"))]).toEqual([true, false]);
    expect(kept(m.trigger())).toBe(true);
    await m.pick("#new");
    expect(kept(m.trigger())).toBe(false);
  });

  it("a press on a row picks it, closes the list and gives the focus back; it never takes the focus from the search field first", async () => {
    const m = show();
    await m.open();
    let goesOn = true;
    await act(async () => {
      goesOn = fireEvent.mouseDown(m.row("p2"));
    });
    expect(goesOn).toBe(false);
    expect(m.row("p2").tabIndex).toBe(-1);
    await m.pick("p2");
    expect(picks).toEqual([["p2", ""]]);
    expect(m.isOpen()).toBe(false);
    expect(focus()).toBe("trigger");
    expect(submits).toBe(0);
  });

  it("a press in the list beside the rows does nothing: the search field keeps the focus, so the keys go on", async () => {
    const m = show();
    await m.search("te");
    const id = m
      .row("g2")
      .closest('[role="group"]')
      ?.getAttribute("aria-labelledby");
    const heading = document.getElementById(id ?? "")!;
    // Under a short list there is empty room: the box that scrolls.
    for (const el of [heading, m.list(), m.list().parentElement!]) {
      // False: the browser does not move the focus.
      let moves = true;
      await act(async () => {
        moves = fireEvent.mouseDown(el);
      });
      expect(moves).toBe(false);
      await press(el);
    }
    expect([m.isOpen(), focus(), m.active()]).toEqual([true, "search", "g2"]);
    expect(picks).toEqual([]);
    // The search field itself is not held: a press sets its caret.
    let moves = false;
    await act(async () => {
      moves = fireEvent.mouseDown(m.field());
    });
    expect(moves).toBe(true);
  });

  it("a press outside closes it and keeps the focus where the member pressed", async () => {
    const m = show();
    await m.open();
    const after = m.view.container.querySelector<HTMLElement>("[data-after]")!;
    await act(async () => {
      fireEvent.pointerDown(after);
      fireEvent.mouseDown(after);
      after.focus();
    });
    await act(async () => {
      fireEvent.pointerUp(after);
      fireEvent.mouseUp(after);
      fireEvent.click(after);
    });
    expect(m.isOpen()).toBe(false);
    expect(focus()).toBe("after");
    expect(picks).toEqual([]);
  });

  describe("by keyboard", () => {
    it("with nothing picked no row is active: Enter picks nothing and does not submit; Down starts at the first row, Up at the last", async () => {
      const m = show();
      await m.open();
      expect(m.active()).toBeNull();
      expect(await key("Enter")).toBe(false);
      expect([picks.length, submits, m.isOpen()]).toEqual([0, 0, true]);
      expect(await key("ArrowDown")).toBe(false);
      expect(m.active()).toBe("me");
      await key("Escape");
      await m.open();
      expect(await key("ArrowUp")).toBe(false);
      expect(m.active()).toBe("p2");
    });

    it("the arrows go through the sections, from the picked row, and the field names the active row", async () => {
      const m = show({ start: "g2" });
      await m.open();
      expect(m.active()).toBe("g2");
      const seen: (string | null)[] = [];
      for (const name of ["ArrowDown", "ArrowDown", "ArrowUp", "ArrowUp"]) {
        await key(name);
        seen.push(m.active());
        expect(focus()).toBe("search");
        const id = m.field().getAttribute("aria-activedescendant") ?? "";
        expect(document.getElementById(id)?.dataset.pickerOption).toBe(
          m.active()!,
        );
      }
      expect(seen).toEqual(["p1", "p2", "p1", "g2"]);
      await key("ArrowUp");
      expect(await key("Enter")).toBe(false);
      expect(picks).toEqual([["g1", ""]]);
      expect([m.isOpen(), focus(), submits]).toEqual([false, "trigger", 0]);
    });

    it("a search starts at its first row, and again after each change; the next open starts with an empty search", async () => {
      const m = show();
      await m.search("te");
      expect(m.sections()).toEqual([
        ["groups", ["g2"]],
        ["people", ["p2"]],
        ["other", ["#new"]],
      ]);
      expect(m.active()).toBe("g2");
      await key("ArrowDown");
      expect(m.active()).toBe("p2");
      await m.search("ch");
      expect(m.active()).toBe("g1");
      await key("ArrowDown");
      await key("Enter");
      expect(picks).toEqual([["p1", "ch"]]);
      await m.open();
      expect(m.field().value).toBe("");
      expect(m.sections().length).toBe(4);
      expect(m.active()).toBe("p1");
    });

    it("with no match it says so, and Enter picks the row that is always there, with the search text", async () => {
      const m = show();
      await m.search("te");
      expect(document.querySelectorAll("[data-picker-none]").length).toBe(0);
      await m.search(" zz ");
      expect(document.querySelectorAll("[data-picker-none]").length).toBe(1);
      expect(m.sections()).toEqual([["other", ["#new"]]]);
      await key("Enter");
      expect(picks).toEqual([["#new", " zz "]]);
    });

    it("a key that belongs to an input method does nothing", async () => {
      const m = show();
      await m.search("ch");
      for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
        await key("ArrowDown", ime);
        await key("Enter", ime);
        expect([m.active(), picks.length, m.isOpen()]).toEqual(["g1", 0, true]);
      }
      // The same keys without it work.
      await key("Enter");
      expect(picks).toEqual([["g1", "ch"]]);
    });

    it("Tab closes it and goes on from the menu's own place in the form", async () => {
      const m = show();
      await m.open();
      expect(await key("Tab")).toBe(true);
      expect([m.isOpen(), focus()]).toEqual([false, "trigger"]);
      expect(picks).toEqual([]);
    });
  });

  describe("Escape", () => {
    // The page under the form closes itself on Escape, from the window.
    let pageSaw = 0;
    const page = (e: KeyboardEvent) => {
      if (e.key === "Escape") pageSaw++;
    };
    beforeEach(() => {
      pageSaw = 0;
      window.addEventListener("keydown", page, true);
    });
    afterEach(() => window.removeEventListener("keydown", page, true));

    it("closes only the list, with or without a search; the next one is the page's", async () => {
      const m = show();
      for (const query of ["", "te"]) {
        await m.search(query);
        await key("Escape");
        expect([m.isOpen(), focus(), pageSaw]).toEqual([false, "trigger", 0]);
      }
      expect(picks).toEqual([]);
      await key("Escape");
      expect(pageSaw).toBe(1);
    });

    it("is the page's again when the form goes away with the list open", async () => {
      const m = show();
      await m.open();
      m.view.unmount();
      await key("Escape");
      expect(pageSaw).toBe(1);
    });
  });

  describe("on a phone", () => {
    it("is a sheet over the page, which keeps the keyboard closed until the member taps the search field", async () => {
      const m = show({ phone: true });
      await m.open();
      expect(m.view.container.contains(m.list())).toBe(false);
      expect(focus()).toBe("sheet");
      expect(m.sections().map(([id]) => id)).toEqual([
        "self",
        "other",
        "groups",
        "people",
      ]);
      // A tap in the sheet beside the rows is not a tap beside the sheet.
      await press(m.list());
      expect(m.isOpen()).toBe(true);
      await act(async () => m.field().focus());
      await m.search("tenn");
      await m.pick("g2");
      expect(picks).toEqual([["g2", "tenn"]]);
      expect([m.isOpen(), focus(), submits]).toEqual([false, "trigger", 0]);
    });

    it("a tap beside the sheet closes it and picks nothing", async () => {
      const m = show({ phone: true });
      await m.open();
      const backdrop = document.querySelector<HTMLElement>(
        "[data-picker-backdrop]",
      );
      if (!backdrop) throw new Error("no backdrop");
      await press(backdrop);
      expect(m.isOpen()).toBe(false);
      expect(picks).toEqual([]);
    });
  });
});
