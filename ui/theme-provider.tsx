// The theme of the page: the state is ui/theme-state.ts, and this provider
// does what it says. It sets data-theme and data-theme-mode on <html>, saves
// a pick to the member's preferences, and keeps the theme in localStorage for
// the first paint (ui/index.html reads it before any code runs).

import { tellTheme } from "./app-channel.ts";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  type Dispatch,
  type ReactNode,
} from "react";
import { apiFetch, ApiError } from "./api.ts";
import {
  DEFAULT_THEME_ID,
  getThemeById,
  type Theme,
  type ThemeMode,
} from "./themes.ts";
import {
  initialThemeState,
  nextTheme,
  themeReducer,
  type ThemeEvent,
} from "./theme-state.ts";
import type { PreferencesReq } from "../shared/contract-shapes.ts";
import type { ThemeId } from "../shared/theme-ids.ts";
import type { UserRecord } from "../shared/types.ts";

// `theme` is the registered id; `mode` is the resolved 'dark'|'light' from
// the THEMES table and drives the handful of mode-dependent CSS rules (lamp
// glow, neon, diff2html).
interface ThemeContextValue {
  theme: ThemeId;
  mode: ThemeMode;
  setTheme: (id: ThemeId) => void;
  cycleTheme: () => void;
  // Why the last pick was not saved, until the next one: the server's words,
  // or SAVE_FAILED when it gave none. The provider sits outside the
  // language, so the reader words that one.
  saveError: string | null;
}

export const SAVE_FAILED = "save_failed";

const ThemeCtx = createContext<ThemeContextValue>({
  theme: DEFAULT_THEME_ID,
  mode: "dark",
  setTheme: () => {},
  cycleTheme: () => {},
  saveError: null,
});
const ThemeDispatchCtx = createContext<Dispatch<ThemeEvent>>(() => {});

const KEPT_KEY = "isomux-theme";
const LIGHT_QUERY = "(prefers-color-scheme: light)";

function getSystemThemeId(): ThemeId {
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(LIGHT_QUERY).matches
  ) {
    return "light";
  }
  return DEFAULT_THEME_ID;
}

// An id this version does not know reads as the default.
function getKeptThemeId(): ThemeId | null {
  if (typeof localStorage === "undefined") return null;
  const kept = localStorage.getItem(KEPT_KEY);
  return kept ? getThemeById(kept).id : null;
}

// `embedded`: the office is a part of another page, which has only a dark and a
// light look. It shows the plain theme of that look, and the kept theme stays
// the visitor's own.
export function ThemeProvider({
  children,
  embedded = false,
}: {
  children: ReactNode;
  embedded?: boolean;
}) {
  const [state, dispatch] = useReducer(themeReducer, null, () =>
    initialThemeState(getKeptThemeId(), getSystemThemeId()),
  );
  const { picked, save } = state;
  const own = getThemeById(state.shown);
  const resolved: Theme = embedded ? getThemeById(own.mode) : own;

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", resolved.id);
    document.documentElement.setAttribute("data-theme-mode", resolved.mode);
    if (!embedded) {
      if (picked) localStorage.setItem(KEPT_KEY, resolved.id);
      // A refused first pick goes back to following the system.
      else localStorage.removeItem(KEPT_KEY);
    }
    const color = resolved.vars["--bg-base"];
    let meta = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]',
    );
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "theme-color";
      document.head.appendChild(meta);
    }
    meta.content = color;
    tellTheme(color);
  }, [resolved, picked, embedded]);

  // One PATCH per seq. The state holds a second pick until this one lands.
  const seq = save.kind === "saving" ? save.seq : null;
  const sending = save.kind === "saving" ? save.sending : null;
  useEffect(() => {
    if (seq === null || sending === null) return;
    const body: PreferencesReq = { theme: sending };
    apiFetch<void>("PATCH", "/api/me/preferences", body).then(
      () => dispatch({ type: "saved", seq }),
      (e) =>
        dispatch({
          type: "saveFailed",
          seq,
          reason: (e instanceof ApiError && e.message) || SAVE_FAILED,
        }),
    );
  }, [seq, sending]);

  // With no pick the theme follows the system live.
  useEffect(() => {
    if (picked) return;
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia(LIGHT_QUERY);
    const onChange = () =>
      dispatch({ type: "system", theme: getSystemThemeId() });
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [picked]);

  // Cross-window sync. Fires when another window on the same origin writes
  // to our localStorage key - covers the landing's theme toggle updating
  // the offices embedded in it. It saves nothing: that window's pick is its
  // own.
  useEffect(() => {
    if (typeof window === "undefined") return;
    function onStorage(e: StorageEvent) {
      if (e.key !== KEPT_KEY && e.key !== null) return;
      dispatch({
        type: "storage",
        theme: e.newValue ? getThemeById(e.newValue).id : null,
        system: getSystemThemeId(),
      });
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const setTheme = useCallback(
    (theme: ThemeId) => dispatch({ type: "pick", theme }),
    [],
  );
  // The wall window's Easter egg steps through every theme.
  const { shown } = state;
  const cycleTheme = useCallback(
    () => dispatch({ type: "pick", theme: nextTheme(shown) }),
    [shown],
  );

  const saveError = save.kind === "failed" ? save.reason : null;
  const value = useMemo(
    () => ({
      theme: resolved.id,
      mode: resolved.mode,
      setTheme,
      cycleTheme,
      saveError,
    }),
    [resolved, setTheme, cycleTheme, saveError],
  );
  return (
    <ThemeDispatchCtx.Provider value={dispatch}>
      <ThemeCtx.Provider value={value}>{children}</ThemeCtx.Provider>
    </ThemeDispatchCtx.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeCtx);
}

// Hands the member's loaded record to the theme (App calls it, inside the
// store). Null: the record has not loaded, and nothing changes. A layout
// effect, so the page never paints the old theme with the record's data.
export function useFollowMemberTheme(
  self: Pick<UserRecord, "theme"> | null,
): void {
  const dispatch = useContext(ThemeDispatchCtx);
  const loaded = self !== null;
  const theme = self?.theme;
  useLayoutEffect(() => {
    if (loaded) dispatch({ type: "record", theme });
  }, [dispatch, loaded, theme]);
}
