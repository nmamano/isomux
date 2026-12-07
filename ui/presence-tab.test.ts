// presenceTabId (task 38121b5a): the id survives a reload of the same tab and
// nothing else. A "page load" here is a fresh happy-dom Window; what a browser
// carries into it is a copy of the tab's sessionStorage, taken at the moment
// of the reload (same tab) or of the duplicate (a new tab, window.open, or
// "duplicate tab", which copy sessionStorage too).

import { describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { presenceTabId } from "./presence-tab.ts";

type Win = globalThis.Window;

function page(): Window {
  return new Window({ url: "http://office.test/" });
}

// A new page load that starts from a copy of from's sessionStorage now.
function loadFrom(from: Window): Window {
  const next = page();
  for (let i = 0; i < from.sessionStorage.length; i++) {
    const k = from.sessionStorage.key(i)!;
    next.sessionStorage.setItem(k, from.sessionStorage.getItem(k)!);
  }
  return next;
}

function setVisibility(win: Window, state: "hidden" | "visible"): void {
  Object.defineProperty(win.document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  win.document.dispatchEvent(new win.Event("visibilitychange"));
}

const idOf = (win: Window): string => presenceTabId(win as unknown as Win);

describe("presenceTabId", () => {
  it("keeps the id over a reload of the same tab, never for a copy of a live tab", () => {
    const a = page();
    const id = idOf(a);
    expect(id.length).toBeGreaterThan(0);
    expect(id.length).toBeLessThanOrEqual(64); // the server's limit
    expect(idOf(a)).toBe(id);

    // A tab opened from the live, visible page.
    expect(idOf(loadFrom(a))).not.toBe(id);

    // The reload: pagehide comes before the next page loads.
    a.dispatchEvent(new a.Event("pagehide"));
    const reloaded = loadFrom(a);
    expect(idOf(reloaded)).toBe(id);
    // The new page owns the id now: a copy of it while it is live is new.
    expect(idOf(loadFrom(reloaded))).not.toBe(id);
  });

  it("keeps the id after the page goes hidden (a phone freezes or drops it), and drops it again when the page comes back", () => {
    const a = page();
    const id = idOf(a);
    setVisibility(a, "hidden");
    expect(idOf(loadFrom(a))).toBe(id);

    setVisibility(a, "visible");
    expect(idOf(loadFrom(a))).not.toBe(id);

    // Back-forward cache: pagehide, then the same page shows again.
    a.dispatchEvent(new a.Event("pagehide"));
    a.dispatchEvent(new a.Event("pageshow"));
    expect(idOf(loadFrom(a))).not.toBe(id);
    expect(idOf(a)).toBe(id);
  });

  it("gives each fresh page its own id", () => {
    expect(idOf(page())).not.toBe(idOf(page()));
  });

  it("still gives a stable id when sessionStorage throws", () => {
    const a = page();
    Object.defineProperty(a, "sessionStorage", {
      configurable: true,
      get: () => {
        throw new Error("SecurityError");
      },
    });
    const id = idOf(a);
    expect(id.length).toBeGreaterThan(0);
    a.dispatchEvent(new a.Event("pagehide"));
    expect(idOf(a)).toBe(id);
  });

  it("works outside a secure context, where crypto.randomUUID does not exist", () => {
    // A browser leaves randomUUID out of an insecure context (plain http on a
    // LAN or tailnet name). In a browser the window is the global, so take it
    // out of both; happy-dom gives each window its own crypto.
    const real = globalThis.crypto;
    const insecure = { getRandomValues: real.getRandomValues.bind(real) };
    const insecurePage = (): Window => {
      const win = page();
      Object.defineProperty(win, "crypto", {
        configurable: true,
        value: insecure,
      });
      return win;
    };
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      writable: true,
      value: insecure,
    });
    try {
      const a = insecurePage();
      expect("randomUUID" in crypto).toBe(false);
      expect("randomUUID" in a.crypto).toBe(false);
      const id = idOf(a);
      expect(id.length).toBeGreaterThan(0);
      expect(id.length).toBeLessThanOrEqual(64);
      expect(idOf(insecurePage())).not.toBe(id);
    } finally {
      Object.defineProperty(globalThis, "crypto", {
        configurable: true,
        writable: true,
        value: real,
      });
    }
    expect("randomUUID" in crypto).toBe(true);
  });
});
