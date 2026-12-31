// The primary pointer a test runs with: coarse on a phone or tablet, fine with
// a mouse or a trackpad. happy-dom answers (pointer: coarse) from
// navigator.maxTouchPoints, so a test that means a device says so here. Other
// media queries keep happy-dom's answer. Call the returned undo before the
// test ends; stubGlobal puts the real matchMedia back at the end of the file.
import { stubGlobal } from "./dom.ts";

type MatchMedia = typeof window.matchMedia;
const REAL = Symbol("real matchMedia");

export function primaryPointer(coarse: boolean): () => void {
  const current = window.matchMedia as MatchMedia & { [REAL]?: MatchMedia };
  const real = current[REAL] ?? current;
  const stub = ((query: string) =>
    query === "(pointer: coarse)"
      ? ({
          matches: coarse,
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        } as MediaQueryList)
      : real.call(window, query)) as MatchMedia & { [REAL]?: MatchMedia };
  stub[REAL] = real;
  stubGlobal("matchMedia", stub);
  return () => stubGlobal("matchMedia", real);
}

/** One tap of a finger, or of an Apple Pencil, on `target`, with the events in
 *  the order a real iPhone sent them (task 951d0663): the mouse events and the
 *  click come at the end, also after a prevented pointerdown. They go to what
 *  is under the finger by then, so a target that left the page gets none.
 *  Call each step inside act(). */
export function touchPress(
  target: Element,
  pointerType: "touch" | "pen" = "touch",
) {
  const pointer = (type: string) =>
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerType,
      }),
    );
  const touch = (type: string) =>
    target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
  const press = {
    down() {
      pointer("pointerdown");
      touch("touchstart");
    },
    /** The finger leaves the screen: the part of the tap before its click. */
    up() {
      pointer("pointerup");
      touch("touchend");
    },
    click() {
      for (const type of ["mousedown", "mouseup", "click"])
        if (target.isConnected)
          target.dispatchEvent(
            new MouseEvent(type, {
              bubbles: true,
              cancelable: true,
              button: 0,
              detail: 1,
            }),
          );
    },
    lift() {
      press.up();
      press.click();
    },
  };
  return press;
}
