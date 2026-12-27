import { useEffect, useLayoutEffect, useState } from "react";

export interface VisibleArea {
  top: number;
  height: number;
}

// The part of the window the visual viewport shows, held inside the window:
// on iOS the keyboard shrinks the visual viewport, and WebKit can report an
// offsetTop the window cannot hold.
export function visibleArea(
  layoutHeight: number,
  vv: { height: number; offsetTop: number },
): VisibleArea {
  const height = Math.min(vv.height, layoutHeight);
  const top = Math.min(Math.max(0, vv.offsetTop), layoutHeight - height);
  return { top, height };
}

// iOS can set the visible height after its event, or with no event at all
// (WebKit bug 265578), and the message field is then behind the keyboard. So
// for this long after anything that can go with a keyboard change, the values
// are read again.
const SETTLE_READS = 16;
const SETTLE_EVERY_MS = 100;

// Calls `update` now and at each change of the visible area. Returns the stop.
// A focus change or a key alone does not call it: `update` can undo the page's
// scroll, and while the area is the same, that scroll can be what keeps the
// field in view.
export function followVisibleArea(update: () => void): () => void {
  const vv = window.visualViewport;
  if (!vv) return () => {};
  const read = () => [window.innerHeight, vv.height, vv.offsetTop];
  let last: number[] = [];
  let readsLeft = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  const stopReads = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  const settle = () => {
    readsLeft = SETTLE_READS;
    timer ??= setInterval(() => {
      if (--readsLeft <= 0) stopReads();
      if (read().some((value, i) => value !== last[i])) changed();
    }, SETTLE_EVERY_MS);
  };
  const changed = () => {
    last = read();
    update();
    settle();
  };
  const shown = () => {
    if (document.visibilityState === "visible") settle();
  };
  changed();
  // Capture: a stopPropagation in a component does not hide these.
  const typing = ["focusin", "focusout", "input"];
  vv.addEventListener("resize", changed);
  vv.addEventListener("scroll", changed);
  window.addEventListener("resize", changed);
  window.addEventListener("pageshow", settle);
  document.addEventListener("visibilitychange", shown);
  for (const type of typing) document.addEventListener(type, settle, true);
  return () => {
    stopReads();
    vv.removeEventListener("resize", changed);
    vv.removeEventListener("scroll", changed);
    window.removeEventListener("resize", changed);
    window.removeEventListener("pageshow", settle);
    document.removeEventListener("visibilitychange", shown);
    for (const type of typing) document.removeEventListener(type, settle, true);
  };
}

// The visible area while `active`, kept live through keyboard opens and
// closes, with the page scroll iOS adds undone. Null when inactive or without
// visualViewport.
export function useVisibleArea(active: boolean): VisibleArea | null {
  const [area, setArea] = useState<VisibleArea | null>(null);
  // Before paint, so the box never shows at the old area.
  useLayoutEffect(() => {
    const vv = window.visualViewport;
    if (!active || !vv) return;
    const update = () => {
      if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
      setArea(visibleArea(window.innerHeight, vv));
    };
    return followVisibleArea(update);
  }, [active]);
  return active ? area : null;
}

// While `active` (a phone Inbox), the page scroll iOS leaves after the
// keyboard closes is undone, so the in-flow header is never under the
// phone's top bar, which takes the tap (task 795c3626). While a text field
// has focus the keyboard is up and iOS's scroll keeps the field in view, so
// it stays.
export function usePageScrollUndo(active: boolean): void {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!active || !vv) return;
    const update = () => {
      if (editableFocused()) return;
      if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
    };
    // The page can already be scrolled when the Inbox opens.
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [active]);
}

// A focused element that takes typing, so the keyboard is up.
function editableFocused(): boolean {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement)) return false;
  return el.matches("input, textarea, select") || el.isContentEditable;
}
