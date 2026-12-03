import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

// Task 3be8a01f part 4: the Email sign-in card's second checkbox, "Tell
// owners about unknown emails". It shows the stored setting and saves at
// once with only its own field, so the switch is never written with it.
setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { EmailSignInCard } = await import("./components/EmailSignInCard.tsx");
const { onLanguage } = await import("./test-support/language-fixture.tsx");
const { setApiShim } = await import("./api.ts");

const puts: unknown[] = [];
let stored = { enabled: true, live: true, blockers: [], notifyUnknown: false };

beforeEach(() => {
  puts.length = 0;
  stored = { enabled: true, live: true, blockers: [], notifyUnknown: false };
  setApiShim(async (method, path, body) => {
    if (path !== "/api/email-sign-in") return {};
    if (method === "PUT") {
      puts.push(body);
      stored = { ...stored, ...(body as object) };
    }
    return stored;
  });
});
afterAll(() => setApiShim(null));

function notifyBox(root: HTMLElement): HTMLInputElement | null {
  const el = root.querySelector<HTMLElement>("[data-email-sign-in-notify]");
  if (!el) return null;
  return el instanceof HTMLInputElement
    ? el
    : el.querySelector<HTMLInputElement>("input[type=checkbox]");
}

it("shows the stored setting and saves only its own field at once", async () => {
  const view = render(onLanguage("en", createElement(EmailSignInCard), {}));
  await act(async () => {});
  const box = notifyBox(view.container);
  expect(box).not.toBeNull();
  expect(box!.checked).toBe(false);
  expect(box!.disabled).toBe(false);
  await act(async () => fireEvent.click(box!));
  await act(async () => {});
  expect(puts).toEqual([{ notifyUnknown: true }]);
  expect(notifyBox(view.container)!.checked).toBe(true);
});
