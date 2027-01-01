// A value of the office on an ask action card, whose length only the read
// tells: one line, cut, and a button that opens the whole text when the cut
// hides some of it. So the card keeps its height when the value arrives (task
// cd2816ed).
//
// Selectors for tests: [data-ask-cut] is the text, [data-ask-cut-toggle] its
// button.

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { filledSecondaryBtn } from "../components/dialog-styles.ts";
import { useI18n } from "../i18n.tsx";
import { ChevronIcon } from "./ask-link.tsx";

// It never looks at the text, so the text cannot change where the line wraps.
export const AFTER_FLEX = "1 1 8em";

export function CutLine({
  children,
  isMobile,
  maxWidth,
  after,
}: {
  children: ReactNode;
  isMobile: boolean;
  // Inside a sentence: the most that the cut text takes of the line.
  maxWidth?: string;
  // In a line that wraps, after other text: closed it takes what is left there,
  // and open a line of its own.
  after?: boolean;
}): ReactNode {
  const { t } = useI18n();
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  // The open text is not cut, so only the closed one is measured.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setCut(el.scrollWidth > el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [children, open]);
  return (
    <span
      style={{
        position: "relative",
        display: maxWidth ? "inline-flex" : "flex",
        maxWidth: open ? "100%" : maxWidth,
        // The line box stays as high as one of text alone.
        verticalAlign: "bottom",
        alignItems: "baseline",
        gap: 4,
        minWidth: 0,
        ...(after ? { flex: open ? "1 1 100%" : AFTER_FLEX } : {}),
      }}
    >
      <span
        ref={ref}
        data-ask-cut=""
        style={{
          minWidth: 0,
          ...(open
            ? { overflowWrap: "anywhere" }
            : {
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }),
        }}
      >
        {children}
      </span>
      {(cut || open) && (
        <button
          type="button"
          data-ask-cut-toggle=""
          aria-expanded={open}
          aria-label={t(
            open ? "cards.toolResult.showLess" : "cards.toolResult.showMore",
          )}
          onClick={() => setOpen((v) => !v)}
          style={{
            ...filledSecondaryBtn,
            boxSizing: "border-box",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
            alignSelf: "flex-start",
            // Lower than the line, so it adds nothing to it.
            width: isMobile ? 22 : 18,
            height: isMobile ? 16 : 14,
            marginTop: 1,
            padding: 0,
            borderRadius: 4,
          }}
        >
          <ChevronIcon open={open} size={isMobile ? 11 : 10} />
          {/* What a finger can hit: the whole cut line, and round the button
              of an open text. Little below it, where the next line can have a
              control of its own. */}
          <span
            aria-hidden="true"
            style={{
              position: "absolute",
              ...(open
                ? { top: -6, right: -8, width: 40, height: 28 }
                : { inset: "-6px -4px -2px 0" }),
            }}
          />
        </button>
      )}
    </span>
  );
}
