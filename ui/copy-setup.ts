// The data of the page "Finish the copy" (task 63490736), apart from its
// drawing (ui/components/CopySetupPane.tsx).

import { useCallback, useEffect, useRef, useState } from "react";
import type { CopyRow, CopySetupRes } from "../shared/office-copy.ts";
import { apiFetch } from "./api.ts";
import {
  getCopySetupLayout,
  setCopySetupLayout,
  type CopySetupLayout,
} from "./device-settings.ts";

export interface HeldRow {
  row: CopyRow;
  done: boolean;
}

/** The rows that the page shows: `last` in its order, a row that the newest
 *  answer has no more marked done, and new rows at the end. */
export function heldRows(last: HeldRow[], next: CopyRow[]): HeldRow[] {
  const now = new Map(next.map((row) => [row.id, row]));
  const shown = new Set(last.map((held) => held.row.id));
  return [
    ...last.map(({ row }) => {
      const newest = now.get(row.id);
      return { row: newest ?? row, done: newest === undefined };
    }),
    ...next
      .filter((row) => !shown.has(row.id))
      .map((row) => ({ row, done: false })),
  ];
}

/** The value of these is typed in the row, with nothing else to say. */
export const isTyped = (row: CopyRow): boolean =>
  row.kind === "secret" || row.kind === "variable";

const layoutOf = (res: CopySetupRes): CopySetupLayout => ({
  rows: res.rows.map(isTyped),
  members: res.members.length,
});

const read = async () => {
  const res = await apiFetch<CopySetupRes>("GET", "/api/copy-setup");
  setCopySetupLayout(layoutOf(res));
  return res;
};

/** Whether the Settings menu has the page: from this device's last read until
 *  the answer comes. Read once per visit, so the row stays while the page is
 *  open. */
export function useCopySetupListed(): boolean {
  const [layout, setLayout] = useState(getCopySetupLayout);
  useEffect(() => {
    let alive = true;
    read().then(
      (res) => alive && setLayout(layoutOf(res)),
      // No answer: the menu stays as it is.
      () => {},
    );
    return () => {
      alive = false;
    };
  }, []);
  return layout.rows.length + layout.members > 0;
}

export interface CopySetupState {
  /** null: no answer yet. */
  res: CopySetupRes | null;
  rows: HeldRow[];
  /** The last read failed. */
  error: unknown;
  refresh: () => Promise<void>;
}

export function useCopySetup(): CopySetupState {
  const [state, setState] = useState<Omit<CopySetupState, "refresh">>({
    res: null,
    rows: [],
    error: null,
  });
  const alive = useRef(true);
  const refresh = useCallback(async () => {
    try {
      const res = await read();
      if (alive.current)
        setState((s) => ({
          res,
          rows: heldRows(s.rows, res.rows),
          error: null,
        }));
    } catch (error) {
      if (alive.current) setState((s) => ({ ...s, error }));
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
    };
  }, [refresh]);
  return { ...state, refresh };
}
