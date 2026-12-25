// The elevator panel (shared/elevator-panel.ts) in this browser: the panel a
// ride brought, this office's localStorage copy, and the office names this
// browser asked its server for.

import {
  PANEL_SESSION_KEY,
  arrive,
  encodePanelFragment,
  mergePanels,
  readPanelFragment,
  sanitisePanel,
  type Panel,
  type PanelButton,
} from "../shared/elevator-panel.ts";
import {
  MAX_FLOOR_NAME_CHARS,
  normaliseFloorUrl,
  type Floor,
} from "../shared/floors.ts";
import { RECORDING_STORAGE_KEY, isRecording } from "./recording-mode.ts";
import type { FloorBrowser } from "./safari-link.ts";
import { resetBetweenTestFiles } from "./test-file-resets.ts";

export const PANEL_STORAGE_KEY = "isomux-elevator-panel";
export const PANEL_NAMES_STORAGE_KEY = "isomux-elevator-names";
// How long an answer about a panel office (its name, or that it is locked)
// is kept before the dialog asks again.
export const PANEL_RECHECK_MS = 60 * 60 * 1000;
export const FLOOR_BROWSER_STORAGE_KEY = "isomux-elevator-browser";

function storageGet(storage: Storage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

// False when nothing was kept (full or blocked storage): the panel then lives
// until the next load only.
function storageSet(storage: Storage, key: string, value: string): boolean {
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function storageRemove(storage: Storage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // Blocked storage: nothing was kept there either.
  }
}

// The panel the ride to this page brought, from the address fragment and the
// login page's sessionStorage copy, merged. Strips only the isomux-panel part
// of the address and deletes the copy. Call once, before the first render.
// The departure office is the one the address names, else the copy's.
export function takeArrivingPanel(
  now: number = Date.now(),
): { panel: Panel; from: string | null; recording: boolean } | null {
  const fromHash = readPanelFragment(location.hash);
  if (fromHash) {
    const hash = fromHash.rest ? `#${fromHash.rest}` : "";
    history.replaceState(
      history.state,
      "",
      location.pathname + location.search + hash,
    );
  }
  const copy = storageGet(sessionStorage, PANEL_SESSION_KEY);
  if (copy !== null) storageRemove(sessionStorage, PANEL_SESSION_KEY);
  const fromCopy = copy === null ? null : readPanelFragment(copy);
  if (!fromHash && !fromCopy) return null;
  const panel = mergePanels(
    sanitisePanel(fromHash?.panel, now),
    sanitisePanel(fromCopy?.panel, now),
    now,
  );
  return {
    panel,
    from: fromHash?.from ?? fromCopy?.from ?? null,
    recording: !!(fromHash?.recording || fromCopy?.recording),
  };
}

// The panel the ride to this page brought, until the office sends its floors.
let arriving: { panel: Panel; from: string | null } | null = null;

// Takes the arriving panel off the address before anything else reads it
// (ui/index.tsx), and holds it for syncPanel. True when a ride brought one.
export function holdArrivingPanel(now: number = Date.now()): boolean {
  const taken = takeArrivingPanel(now);
  if (taken) arriving = taken;
  // Recording mode was on where the ride started: on here too, before the
  // boot reads the flag. A ride never turns it off.
  if (taken?.recording) storageSet(localStorage, RECORDING_STORAGE_KEY, "1");
  return taken !== null;
}

// This office's floors arrived (full_state, floors_updated): merges the
// panel a ride brought, once, puts the departure office and this office on
// the panel, and writes this office's snapshot from its live floors.
export function syncPanel(
  ownFloors: readonly Floor[],
  here: string = location.origin,
  now: number = Date.now(),
): Panel {
  const brought = arriving;
  arriving = null;
  return commitPanel(
    (p) =>
      arrive(brought ? mergePanels(p, brought.panel, now) : p, {
        from: brought?.from ?? null,
        here,
        ownFloors: ownFloors.map((f) => f.url),
        now,
      }),
    now,
  );
}

// The fragment of a ride from this office: the stored panel as it is now
// (another tab may have changed it), with this office and its floors on it.
export function rideFragment(
  here: string,
  ownFloors: readonly Floor[],
  now: number = Date.now(),
): string {
  const panel = commitPanel(
    (p) =>
      arrive(p, {
        from: null,
        here,
        ownFloors: ownFloors.map((f) => f.url),
        now,
      }),
    now,
  );
  return encodePanelFragment(panel, here, isRecording());
}

function parseJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// The stored panel, sanitised.
export function readPanel(now: number = Date.now()): Panel {
  return sanitisePanel(
    parseJson(storageGet(localStorage, PANEL_STORAGE_KEY)),
    now,
  );
}

// Reads, changes and writes the stored panel in one synchronous step, so a
// second tab never loses a change. Returns the panel written.
export function commitPanel(
  fn: (panel: Panel) => Panel,
  now: number = Date.now(),
): Panel {
  const next = sanitisePanel(fn(readPanel(now)), now);
  storageSet(localStorage, PANEL_STORAGE_KEY, JSON.stringify(next));
  return next;
}

export interface PanelName {
  name: string | null;
  at: number;
  // The office answered as locked (nobody can enter it): its row is hidden.
  locked?: true;
}

// The names this browser's office server gave for panel origins. A damaged
// entry is dropped; a long name is cut.
export function readNames(): Record<string, PanelName> {
  const raw = parseJson(storageGet(localStorage, PANEL_NAMES_STORAGE_KEY));
  const out: Record<string, PanelName> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [origin, entry] of Object.entries(raw)) {
    if (normaliseFloorUrl(origin) !== origin) continue;
    if (!entry || typeof entry !== "object") continue;
    const { name, at, locked } = entry as Record<string, unknown>;
    if (typeof at !== "number" || !Number.isFinite(at)) continue;
    if (name !== null && typeof name !== "string") continue;
    out[origin] = {
      name: name === null ? null : cutName(name),
      at,
      ...(locked === true ? { locked: true as const } : {}),
    };
  }
  return out;
}

// At most MAX_FLOOR_NAME_CHARS UTF-16 units, never half a surrogate pair.
function cutName(name: string): string | null {
  let cut = name.slice(0, MAX_FLOOR_NAME_CHARS);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return cut.trim() || null;
}

// `keep` lists the origins still on the panel; the others are pruned.
// `locked`: the office answered as locked, so its row is hidden. Returns the
// entry as readNames gives it back, also when storage keeps nothing.
export function rememberName(
  origin: string,
  name: string | null,
  keep: readonly string[],
  now: number = Date.now(),
  locked: boolean = false,
): PanelName {
  const names = readNames();
  const shown = name === null ? null : cutName(name);
  names[origin] = locked
    ? { name: shown, at: now, locked: true }
    : { name: shown, at: now };
  const kept = new Set(keep);
  const next: Record<string, PanelName> = {};
  for (const [o, entry] of Object.entries(names))
    if (kept.has(o)) next[o] = entry;
  storageSet(localStorage, PANEL_NAMES_STORAGE_KEY, JSON.stringify(next));
  return names[origin];
}

// The panel buttons without the offices whose kept entry says locked, at any
// age: a stale lock stays hidden until a new answer replaces it.
export function hideLocked(
  buttons: PanelButton[],
  names: Record<string, PanelName>,
): PanelButton[] {
  return buttons.filter((b) => b.kind === "here" || !names[b.url]?.locked);
}

// One button of the panel and whether it still waits for its first answer.
export interface PanelSlot {
  button: PanelButton;
  waiting: boolean;
}

// Every button, in panel order, marked waiting when it has no answer to show
// yet: no kept entry (any age) and no lookup of this open that ended without
// one (`settled`). This office never waits.
export function markUnanswered(
  buttons: PanelButton[],
  names: Record<string, PanelName>,
  settled: ReadonlySet<string>,
): PanelSlot[] {
  return buttons.map((button) => ({
    button,
    waiting:
      button.kind !== "here" &&
      names[button.url] === undefined &&
      !settled.has(button.url),
  }));
}

// The browser that outside links and the elevator's rides open in from the iOS
// Home Screen app (ui/open-in-browser.ts), or null until the member chose one
// on this device.
export function readFloorBrowser(): FloorBrowser | null {
  if (refusedBrowser !== null) return refusedBrowser;
  const stored = storageGet(localStorage, FLOOR_BROWSER_STORAGE_KEY);
  return stored === "chrome" || stored === "safari" ? stored : null;
}

// A choice that storage refused. It holds until the next load, over an older
// stored one, and ends with the next choice that storage keeps.
let refusedBrowser: FloorBrowser | null = null;
const browserListeners = new Set<() => void>();

export function saveFloorBrowser(browser: FloorBrowser): void {
  const kept = storageSet(localStorage, FLOOR_BROWSER_STORAGE_KEY, browser);
  refusedBrowser = kept ? null : browser;
  for (const listener of browserListeners) listener();
}

export function subscribeFloorBrowser(listener: () => void): () => void {
  browserListeners.add(listener);
  return () => void browserListeners.delete(listener);
}

resetBetweenTestFiles(() => {
  refusedBrowser = null;
});
