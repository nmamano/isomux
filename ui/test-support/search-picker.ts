// Drives a SearchPicker (ui/components/SearchPicker.tsx) in a DOM test. The
// open list is read from the whole document: on a phone it is a sheet in
// <body>, outside the form.
import { act, fireEvent } from "@testing-library/react";

const one = (root: ParentNode, selector: string): HTMLElement => {
  const all = root.querySelectorAll<HTMLElement>(selector);
  if (all.length !== 1) throw new Error(`${all.length} of ${selector}`);
  return all[0];
};

// A press as the browser sends it: a list that closes on a press outside
// itself sees the pointer first.
export async function press(el: HTMLElement) {
  await act(async () => {
    fireEvent.pointerDown(el);
    fireEvent.mouseDown(el);
  });
  await act(async () => {
    fireEvent.pointerUp(el);
    fireEvent.mouseUp(el);
    fireEvent.click(el);
  });
}

export function searchPicker(root: ParentNode, name: string) {
  const trigger = () =>
    one(root, `[data-search-picker="${name}"]`) as HTMLButtonElement;
  const isOpen = () => trigger().getAttribute("aria-expanded") === "true";
  const open = async () => {
    if (!isOpen()) await press(trigger());
    if (!isOpen()) throw new Error(`the menu ${name} did not open`);
  };
  const list = () => one(document, '[role="listbox"]');
  const field = () =>
    one(document, 'input[type="search"][role="combobox"]') as HTMLInputElement;
  const row = (value: string) => {
    const all = [
      ...list().querySelectorAll<HTMLElement>("[data-picker-option]"),
    ].filter((el) => el.dataset.pickerOption === value);
    if (all.length !== 1) throw new Error(`${all.length} rows of ${value}`);
    return all[0];
  };
  const search = async (query: string) => {
    await open();
    await act(async () => {
      fireEvent.change(field(), { target: { value: query } });
    });
  };
  return {
    trigger,
    isOpen,
    open,
    list,
    field,
    row,
    search,
    value: () => trigger().dataset.value,
    /** The open list: each section's id and the values of its rows. */
    sections: (): [string, string[]][] =>
      [...list().querySelectorAll<HTMLElement>("[data-picker-section]")].map(
        (s) => [
          s.dataset.pickerSection!,
          [...s.querySelectorAll<HTMLElement>("[data-picker-option]")].map(
            (o) => o.dataset.pickerOption!,
          ),
        ],
      ),
    /** The value of the active row, or null. Throws on two. */
    active: () => {
      const all = list().querySelectorAll<HTMLElement>("[data-picker-active]");
      if (all.length > 1) throw new Error(`${all.length} active rows`);
      return all[0]?.dataset.pickerOption ?? null;
    },
    /** Opens the menu when it is closed, and presses the row. */
    pick: async (value: string) => {
      await open();
      await press(row(value));
    },
  };
}
