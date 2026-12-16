"use client";

// The callout an app's link opens on a dashboard page (task 9889a8f9): the
// Isomux Cloud MCP gives a billing change as a link with ?confirm=<action>, and
// the page points at the existing button that makes the change. The page
// sends nothing on its own; the person's click on the button is the
// confirmation.

import { useEffect, useState, type RefObject } from "react";

/** Marks the button an app's link points at. */
export function confirmTarget(marked: boolean): {
  "data-confirm-target"?: string;
} {
  return marked ? { "data-confirm-target": "" } : {};
}

/** What an app's link asked for, just above the button that does it, or,
 * with `offered` false, why the page does not offer it now. Focus comes here,
 * never to the button: the button acts on one click, so a focused one would
 * act on a Space or Enter meant to scroll the page. `inline` gives a plain
 * line, for a button that is already in a callout. */
export function AppConfirm({
  action,
  offered,
  text,
  inline = false,
}: {
  action: string;
  offered: boolean;
  text: string;
  inline?: boolean;
}) {
  return (
    <p
      className={inline ? undefined : "callout"}
      data-testid="app-confirm"
      data-action={action}
      data-offered={offered ? "true" : "false"}
      tabIndex={-1}
    >
      {text}
    </p>
  );
}

/**
 * Once, after mount, while `active`: bring the marked button into view and
 * focus the callout. With no marked button and no callout on the page, the
 * action is not offered now: it returns true, and the page then renders its
 * not-offered callout, which gets the focus.
 */
export function useAppConfirm(
  rootRef: RefObject<HTMLElement | null>,
  active: boolean,
): boolean {
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    if (!active) return;
    const root = rootRef.current;
    if (!root) return;
    const target = root.querySelector<HTMLElement>("[data-confirm-target]");
    const callout = root.querySelector<HTMLElement>(
      '[data-testid="app-confirm"]',
    );
    if (target) target.scrollIntoView({ block: "center" });
    if (callout) {
      callout.focus({ preventScroll: target !== null });
      return;
    }
    setMissing(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!missing) return;
    rootRef.current
      ?.querySelector<HTMLElement>('[data-testid="app-confirm"]')
      ?.focus();
  }, [missing, rootRef]);
  return missing;
}
