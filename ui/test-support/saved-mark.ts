// The "Saved" mark of a setting that saves at once (ui/components/SavedMark.tsx,
// task b2bfd028). A control's mark is the one in the nearest container that
// holds both, so two marks never share a row.
export function savedMarkOf(control: Element): HTMLElement {
  for (let el = control.parentElement; el; el = el.parentElement) {
    const mark = el.querySelector<HTMLElement>("[data-saved-mark]");
    if (mark) return mark;
  }
  throw new Error("no saved mark beside this control");
}

// "idle", "saved" or "error".
export function savedMarkKind(control: Element): string | null {
  return savedMarkOf(control).getAttribute("data-saved-mark");
}
