// A menu with a search field, for a list too long for a select: a popover, or
// a sheet on a phone. What a search finds is in ui/search-picker.ts.

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { claimEscape } from "../escape-layer.ts";
import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import { searchPickerSections, type PickerSection } from "../search-picker.ts";
import { useAppState } from "../store.tsx";
import { useVisibleArea } from "../visible-area.ts";
import { FilterChevron } from "./ChevronSelect.tsx";
import { SearchIcon } from "./NavIcons.tsx";
import { Portal } from "./Portal.tsx";

type Close = (focusTrigger: boolean) => void;
// Where the popover goes: the side of the trigger, and its height at most.
type Place = { above: boolean; maxHeight: number };

export function SearchPicker({
  name,
  value,
  sections,
  prompt,
  searchLabel,
  labelledBy,
  disabled,
  onPick,
  style,
}: {
  name: string;
  // An item's value; any other value shows the prompt.
  value: string;
  sections: readonly PickerSection[];
  prompt: string;
  searchLabel: string;
  // The id of the field's label.
  labelledBy: string;
  disabled?: boolean;
  // `query`: the search text at the pick.
  onPick: (value: string, query: string) => void;
  // The box of the closed menu.
  style?: CSSProperties;
}) {
  const { isMobile } = useAppState();
  const valueId = useId();
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // Null: closed.
  const [place, setPlace] = useState<Place | null>(null);
  const open = place !== null;
  const picked = sections
    .flatMap((s) => s.items)
    .find((item) => item.value === value);

  const close = useCallback<Close>((focusTrigger) => {
    if (focusTrigger) trigger.current?.focus();
    setPlace(null);
  }, []);
  const list = (
    <PickerList
      value={value}
      sections={sections}
      searchLabel={searchLabel}
      phone={isMobile}
      close={close}
      onPick={(next, query) => {
        close(true);
        onPick(next, query);
      }}
    />
  );
  return (
    <div ref={box} style={{ position: "relative" }}>
      <button
        ref={trigger}
        type="button"
        data-search-picker={name}
        data-value={value}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={`${labelledBy} ${valueId}`}
        disabled={disabled}
        onClick={() => setPlace(open ? null : placeAt(trigger.current))}
        style={{
          ...style,
          display: "flex",
          alignItems: "center",
          gap: 8,
          textAlign: "start",
          cursor: disabled ? "default" : "pointer",
          opacity: disabled ? 0.5 : 1,
        }}
      >
        <span
          id={valueId}
          style={{ ...ONE_LINE, flex: 1 }}
          {...(picked?.data ? noTranslate() : {})}
        >
          {picked?.label ?? prompt}
        </span>
        <FilterChevron />
      </button>
      {place &&
        (isMobile ? (
          <Portal>
            <Sheet labelledBy={labelledBy} close={close}>
              {list}
            </Sheet>
          </Portal>
        ) : (
          <Popover place={place} box={box} close={close}>
            {list}
          </Popover>
        ))}
    </div>
  );
}

// A press beside the search field leaves the focus where it is, so the keys
// still work after it. In the field it sets the caret.
function keepFocus(e: MouseEvent) {
  if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
}

const POPOVER_GAP = 4;
const POPOVER_MAX = 440;
// With less room than this below the trigger, the side with more room wins.
const POPOVER_ENOUGH = 300;

// The room for the popover inside the pane that scrolls the trigger.
function placeAt(trigger: HTMLElement | null): Place {
  if (!trigger) return { above: false, maxHeight: POPOVER_MAX };
  let top = 0;
  let bottom = window.innerHeight;
  for (let el = trigger.parentElement; el; el = el.parentElement) {
    if (!/auto|scroll|hidden/.test(getComputedStyle(el).overflowY)) continue;
    const pane = el.getBoundingClientRect();
    top = Math.max(top, pane.top);
    bottom = Math.min(bottom, pane.bottom);
  }
  const at = trigger.getBoundingClientRect();
  const margin = 2 * POPOVER_GAP;
  const over = at.top - top - margin;
  const under = bottom - at.bottom - margin;
  const above = under < POPOVER_ENOUGH && over > under;
  return { above, maxHeight: Math.min(POPOVER_MAX, above ? over : under) };
}

function Popover({
  place,
  box,
  close,
  children,
}: {
  place: Place;
  // The menu with its trigger: a press outside it closes the popover.
  box: RefObject<HTMLDivElement | null>;
  close: Close;
  children: ReactNode;
}) {
  useEffect(() => {
    const onPress = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || !box.current?.contains(e.target))
        close(false);
    };
    document.addEventListener("pointerdown", onPress, true);
    return () => document.removeEventListener("pointerdown", onPress, true);
  }, [box, close]);
  return (
    <div
      onMouseDown={keepFocus}
      style={{
        ...POPOVER,
        ...(place.above
          ? { bottom: `calc(100% + ${POPOVER_GAP}px)` }
          : { top: `calc(100% + ${POPOVER_GAP}px)` }),
        maxHeight: place.maxHeight,
      }}
    >
      {children}
    </div>
  );
}

// Over the part of the page that the keyboard leaves free.
function Sheet({
  labelledBy,
  close,
  children,
}: {
  labelledBy: string;
  close: Close;
  children: ReactNode;
}) {
  const visible = useVisibleArea(true);
  const sheet = useRef<HTMLDivElement>(null);
  // Not the search field: the keyboard would cover half of the list.
  useEffect(() => sheet.current?.focus({ preventScroll: true }), []);
  return (
    <div
      data-picker-backdrop=""
      // On the click, not the press: the click would go to the form below.
      onClick={(e) => {
        if (e.target === e.currentTarget) close(true);
      }}
      style={{
        ...BACKDROP,
        top: visible?.top ?? 0,
        bottom: visible ? window.innerHeight - visible.top - visible.height : 0,
      }}
    >
      <div
        ref={sheet}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
        onMouseDown={keepFocus}
        style={SHEET}
      >
        {children}
      </div>
    </div>
  );
}

// The search field and the rows. Mounted per open, so each open starts with an
// empty search.
function PickerList({
  value,
  sections,
  searchLabel,
  phone,
  close,
  onPick,
}: {
  value: string;
  sections: readonly PickerSection[];
  searchLabel: string;
  phone: boolean;
  close: Close;
  onPick: (value: string, query: string) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const listId = `${id}-list`;
  const field = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  // The value of the active row.
  const [active, setActive] = useState<string | null>(value);
  // The height of the whole list, which the list keeps during a search: a
  // shorter list would move the search field of a list that stands on its
  // bottom edge.
  const [fullHeight, setFullHeight] = useState(0);
  const searching = query.trim() !== "";
  const shown = searchPickerSections(sections, query);
  const rows = shown.flatMap((s) => s.items);
  // -1: none. With nothing picked, Enter picks nothing.
  const activeAt = rows.findIndex((row) => row.value === active);

  useEffect(() => claimEscape(() => close(true)), [close]);
  useEffect(() => {
    if (!phone) field.current?.focus({ preventScroll: true });
  }, [phone]);
  useEffect(() => {
    scroller.current
      ?.querySelector("[data-picker-active]")
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeAt, query]);

  const search = (next: string) => {
    if (scroller.current) {
      if (!searching) setFullHeight(scroller.current.scrollHeight);
      scroller.current.scrollTop = 0;
    }
    setQuery(next);
    setActive(
      next.trim() === ""
        ? value
        : (searchPickerSections(sections, next)[0]?.items[0]?.value ?? null),
    );
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // A key that picks an input method's candidate is not ours (Safari sends
    // the confirming Enter after compositionend, with keyCode 229).
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === "Tab") {
      // The browser moves on from the trigger, not from a field that is gone.
      close(true);
    } else if (e.key === "Enter") {
      // Never the form's Enter.
      e.preventDefault();
      if (activeAt !== -1) onPick(rows[activeAt].value, query);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const last = rows.length - 1;
      const next =
        e.key === "ArrowDown"
          ? Math.min(last, activeAt + 1)
          : activeAt === -1
            ? last
            : Math.max(0, activeAt - 1);
      setActive(rows[next]?.value ?? null);
    }
  };

  const rowId = (at: number) => `${id}-row-${at}`;
  return (
    <div onKeyDown={onKeyDown} style={BODY}>
      <label style={{ ...SEARCH, minHeight: phone ? 44 : 34 }}>
        {SearchIcon}
        <input
          ref={field}
          type="search"
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={activeAt === -1 ? undefined : rowId(activeAt)}
          value={query}
          onChange={(e) => search(e.currentTarget.value)}
          placeholder={searchLabel}
          aria-label={searchLabel}
          autoComplete="off"
          spellCheck={false}
          style={{
            ...FIELD,
            // A smaller one makes the iPhone zoom in.
            fontSize: phone ? 16 : 12.5,
          }}
        />
      </label>
      <div
        ref={scroller}
        style={
          searching ? { ...SCROLLER, flex: `0 1 ${fullHeight}px` } : SCROLLER
        }
      >
        {shown.every((s) => s.always) && searching && (
          <p data-picker-none="" role="status" style={NONE}>
            {t("sidebar.searchNone")}
          </p>
        )}
        <div id={listId} role="listbox" aria-label={searchLabel}>
          {shown.map((section) => {
            const headingId = section.label && `${id}-${section.id}`;
            return (
              <div
                key={section.id}
                data-picker-section={section.id}
                role={headingId ? "group" : undefined}
                aria-labelledby={headingId}
                style={{ paddingBottom: headingId ? 6 : 0 }}
              >
                {headingId && (
                  <div id={headingId} style={HEADING}>
                    {section.label}
                  </div>
                )}
                {section.items.map((item) => {
                  const at = rows.indexOf(item);
                  const selected = item.value === value;
                  return (
                    <button
                      key={item.value}
                      id={rowId(at)}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      tabIndex={-1}
                      className="search-picker-row"
                      data-picker-option={item.value}
                      data-picker-active={at === activeAt ? "" : undefined}
                      onClick={() => onPick(item.value, query)}
                      style={{
                        ...ROW,
                        minHeight: phone ? 44 : 32,
                        fontSize: phone ? 15 : 12.5,
                        fontWeight: selected ? 650 : 400,
                      }}
                    >
                      <span
                        style={{ flex: 1, minWidth: 0 }}
                        {...(item.data ? noTranslate() : {})}
                      >
                        {item.label}
                      </span>
                      {item.detail && (
                        <span style={DETAIL} {...noTranslate()}>
                          {item.detail}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const ONE_LINE: CSSProperties = {
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const POPOVER: CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  zIndex: 20,
  display: "flex",
  flexDirection: "column",
  boxSizing: "border-box",
  padding: 8,
  borderRadius: 10,
  border: "1px solid var(--border-light)",
  background: "var(--bg-overlay-solid)",
  boxShadow: "0 12px 32px var(--shadow-heavy)",
};

const BACKDROP: CSSProperties = {
  position: "fixed",
  left: 0,
  right: 0,
  // Above the phone's top bar (10000).
  zIndex: 10001,
  background: "rgba(0,0,0,0.45)",
  display: "flex",
  alignItems: "flex-end",
};

const SHEET: CSSProperties = {
  width: "100%",
  maxHeight: "85%",
  display: "flex",
  flexDirection: "column",
  boxSizing: "border-box",
  padding: "14px 14px max(14px, env(safe-area-inset-bottom))",
  borderRadius: "14px 14px 0 0",
  borderTop: "1px solid var(--border-light)",
  background: "var(--bg-overlay-solid)",
  boxShadow: "0 -12px 32px var(--shadow-heavy)",
  fontFamily: "var(--font-ui)",
  color: "var(--text-primary)",
  outline: "none",
};

const BODY: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  minHeight: 0,
};

const SEARCH: CSSProperties = {
  flex: "none",
  display: "flex",
  alignItems: "center",
  gap: 7,
  boxSizing: "border-box",
  padding: "0 10px",
  borderRadius: 8,
  border: "1px solid var(--border)",
  background: "var(--bg-input)",
  color: "var(--text-muted)",
};

const FIELD: CSSProperties = {
  flex: 1,
  minWidth: 0,
  border: "none",
  outline: "none",
  background: "transparent",
  color: "var(--text-primary)",
  fontFamily: "inherit",
};

const SCROLLER: CSSProperties = {
  minHeight: 0,
  overflowY: "auto",
  overscrollBehavior: "contain",
};

const HEADING_HEIGHT = 26;

const HEADING: CSSProperties = {
  position: "sticky",
  top: 0,
  zIndex: 1,
  height: HEADING_HEIGHT,
  lineHeight: `${HEADING_HEIGHT}px`,
  padding: "0 10px",
  fontSize: 12,
  fontWeight: 650,
  color: "var(--text-dim)",
  background: "var(--bg-overlay-solid)",
};

const ROW: CSSProperties = {
  width: "100%",
  display: "flex",
  alignItems: "center",
  gap: 10,
  boxSizing: "border-box",
  marginBottom: 2,
  padding: "5px 10px",
  border: "none",
  borderRadius: 7,
  color: "var(--text-primary)",
  fontFamily: "inherit",
  textAlign: "start",
  overflowWrap: "anywhere",
  cursor: "pointer",
  // A row that scrolls into view stops under the heading, not behind it.
  scrollMarginTop: HEADING_HEIGHT,
};

const DETAIL: CSSProperties = {
  flex: "none",
  fontSize: 12,
  fontWeight: 400,
  color: "var(--text-dim)",
};

const NONE: CSSProperties = {
  margin: 0,
  padding: "8px 10px",
  fontSize: 12.5,
  color: "var(--text-dim)",
};
