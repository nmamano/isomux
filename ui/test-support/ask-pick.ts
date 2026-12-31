// The menu in the name line of an ask action card (ui/log-view/
// ask-action-menu.tsx): what a test reads of it, and a member's pick.
import { expect } from "bun:test";

const { fireEvent } = await import("@testing-library/react");

export const pickMenu = (block: ParentNode | null | undefined) =>
  block?.querySelector<HTMLSelectElement>("select[data-ask-action-pick]") ??
  null;

/** The choices, without the prompt: [value, text] each. Empty: no menu. */
export const pickChoices = (
  block: ParentNode | null | undefined,
): [value: string, text: string][] =>
  [...(pickMenu(block)?.options ?? [])]
    .filter((o) => o.value !== "")
    .map((o) => [o.value, o.textContent ?? ""]);

export const pickValues = (block: ParentNode | null | undefined) =>
  pickChoices(block).map(([value]) => value);

/** The member picks this choice, which the menu has. */
export function pick(block: ParentNode | null | undefined, value: string) {
  expect(pickValues(block)).toContain(value);
  fireEvent.change(pickMenu(block)!, { target: { value } });
}

/** Whether a part of the card is there and hidden with the rest of the foot
 *  that a refusal lies over: it only holds the height. */
export const heldFoot = (el: Element | null | undefined) =>
  el?.closest<HTMLElement>("[data-ask-action-held-foot]") ?? null;
export const shows = (el: Element | null | undefined) =>
  !!el && heldFoot(el) === null;
