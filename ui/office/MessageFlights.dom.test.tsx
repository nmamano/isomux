// The office view's envelopes (task 57e942cd): a flight is drawn only when
// both of its agents are drawn in this view, only once, never for the sends
// already in the store when the view mounts (opening the office or switching
// room never replays old sends), and not while the tab is hidden. The look
// is Nil's at sign-off; these tests read the agreed marker only:
// data-message-flight="<from>-><to>".

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();
const { act, cleanup, render } = await import("@testing-library/react");
const { MessageFlights } = await import("./MessageFlights.tsx");
const { StateCtx, initialState } = await import("../store.tsx");
type MessageFlight = (typeof initialState.flights)[number];

// element.animate, recorded: the test ends an animation by hand. The view
// may listen through onfinish, the finish event or the finished promise.
type FakeAnimation = { el: Element; finish: () => void };
let animations: FakeAnimation[] = [];
const realAnimate = Element.prototype.animate;
beforeEach(() => {
  animations = [];
  Element.prototype.animate = function (this: Element) {
    let resolve!: () => void;
    const finished = new Promise<void>((r) => (resolve = r));
    const listeners: (() => void)[] = [];
    const anim = {
      onfinish: null as null | (() => void),
      finished,
      addEventListener: (type: string, fn: () => void) => {
        if (type === "finish") listeners.push(fn);
      },
      removeEventListener: () => {},
      cancel: () => {},
      play: () => {},
      pause: () => {},
    };
    animations.push({
      el: this,
      finish: () => {
        anim.onfinish?.();
        for (const fn of listeners) fn();
        resolve();
      },
    });
    return anim as unknown as Animation;
  };
});
afterEach(() => {
  cleanup();
  Element.prototype.animate = realAnimate;
  setHidden(false);
});

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hidden,
  });
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (hidden ? "hidden" : "visible"),
  });
}

const anchors = new Map([
  ["a1", { x: 100, y: 100 }],
  ["a2", { x: 400, y: 160 }],
]);
const f = (id: number, from: string, to: string): MessageFlight => ({
  id,
  from,
  to,
});

function mount(flights: MessageFlight[]) {
  const tree = (list: MessageFlight[]) => (
    <StateCtx.Provider value={{ ...initialState, flights: list }}>
      <div data-scene>
        <MessageFlights anchors={anchors} zIndex={9000} />
      </div>
    </StateCtx.Provider>
  );
  const view = render(tree(flights));
  const drawn = () =>
    [...view.container.querySelectorAll("[data-message-flight]")].map((el) =>
      el.getAttribute("data-message-flight"),
    );
  const update = (list: MessageFlight[]) =>
    act(() => {
      view.rerender(tree(list));
    });
  return { view, drawn, update };
}

describe("MessageFlights", () => {
  it("draws nothing for the sends already in the store at mount", () => {
    const { drawn } = mount([f(1, "a1", "a2"), f(2, "a2", "a1")]);
    expect(drawn()).toEqual([]);
  });

  it("draws a new send between two drawn agents once, as an inert overlay, and removes it when it lands", async () => {
    const first = [f(1, "a1", "a2")];
    const { view, drawn, update } = mount(first);
    const second = [...first, f(2, "a2", "a1")];
    update(second);
    expect(drawn()).toEqual(["a2->a1"]);
    const el = view.container.querySelector<HTMLElement>(
      "[data-message-flight]",
    )!;
    expect(el.style.pointerEvents).toBe("none");
    expect(el.getAttribute("aria-hidden")).toBe("true");
    expect(animations.length).toBe(1);
    // A re-render with the same list draws it again: no.
    update([...second]);
    expect(drawn()).toEqual(["a2->a1"]);
    await act(async () => {
      for (const a of animations) a.finish();
      await Promise.resolve();
    });
    expect(drawn()).toEqual([]);
  });

  it("draws nothing when either agent is not drawn in this view", () => {
    const { drawn, update } = mount([]);
    update([f(1, "a1", "elsewhere"), f(2, "elsewhere", "a2")]);
    expect(drawn()).toEqual([]);
    // A later drawable send still draws: the skipped ones do not block it.
    update([
      f(1, "a1", "elsewhere"),
      f(2, "elsewhere", "a2"),
      f(3, "a1", "a2"),
    ]);
    expect(drawn()).toEqual(["a1->a2"]);
  });

  it("skips a send that arrives while the tab is hidden, also after the tab shows again", () => {
    const { drawn, update } = mount([]);
    setHidden(true);
    update([f(1, "a1", "a2")]);
    expect(drawn()).toEqual([]);
    setHidden(false);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    update([f(1, "a1", "a2")]);
    expect(drawn()).toEqual([]);
    update([f(1, "a1", "a2"), f(2, "a2", "a1")]);
    expect(drawn()).toEqual(["a2->a1"]);
  });
});
