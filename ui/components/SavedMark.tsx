// The "Saved" mark beside a setting that saves at once, with no Save button
// (task b2bfd028): green "Saved" for a short time after a save, the reason
// after a failure. The word keeps its space while hidden, so nothing moves.
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import { useI18n } from "../i18n.tsx";

export type SavedMarkState =
  { kind: "idle" } | { kind: "saved" } | { kind: "error"; text: string };

// How long "Saved" shows after a save.
export const SAVED_MARK_MS = 2000;

const IDLE: SavedMarkState = { kind: "idle" };

export function useSavedMark(): {
  state: SavedMarkState;
  saved: () => void;
  failed: (text: string) => void;
  clear: () => void;
} {
  const [state, setState] = useState<SavedMarkState>(IDLE);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A save that settles after the control left the page starts no timer.
  const mounted = useRef(true);
  const stop = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stop();
    };
  }, [stop]);
  const saved = useCallback(() => {
    if (!mounted.current) return;
    stop();
    setState({ kind: "saved" });
    timer.current = setTimeout(() => {
      timer.current = null;
      setState(IDLE);
    }, SAVED_MARK_MS);
  }, [stop]);
  const failed = useCallback(
    (text: string) => {
      stop();
      setState({ kind: "error", text });
    },
    [stop],
  );
  const clear = useCallback(() => {
    stop();
    setState(IDLE);
  }, [stop]);
  return useMemo(
    () => ({ state, saved, failed, clear }),
    [state, saved, failed, clear],
  );
}

export function SavedMark({ state }: { state: SavedMarkState }): ReactElement {
  const { t } = useI18n();
  const error = state.kind === "error";
  return (
    <span
      role="status"
      data-saved-mark={state.kind}
      style={{
        fontSize: 11,
        whiteSpace: error ? "normal" : "nowrap",
        // Never "visible": that shows through a parent held out of sight.
        visibility: state.kind === "idle" ? "hidden" : undefined,
        color: error ? "var(--red-text)" : "var(--green-text)",
      }}
    >
      {error ? state.text : t("common.saved")}
    </span>
  );
}

// A row with a control (children) and its mark. A long error wraps onto its
// own line.
export function SavedMarkRow({
  state,
  children,
  style,
}: {
  state: SavedMarkState;
  children: ReactNode;
  // Spacing of the row in its parent, for example a top margin.
  style?: CSSProperties;
}): ReactElement {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        flexWrap: "wrap",
        ...style,
      }}
    >
      {children}
      <SavedMark state={state} />
    </div>
  );
}
