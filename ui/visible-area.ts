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
