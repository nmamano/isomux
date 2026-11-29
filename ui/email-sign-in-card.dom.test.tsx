import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
import { savedMarkKind, savedMarkOf } from "./test-support/saved-mark.ts";

// Task 3be8a01f part 4: the Email sign-in card's second checkbox, "Tell
// owners about unknown emails". It shows the stored setting and saves at
// once with only its own field, so the switch is never written with it.
setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { EmailSignInCard } = await import("./components/EmailSignInCard.tsx");
const { onLanguage } = await import("./test-support/language-fixture.tsx");
const { setApiShim, ApiError } = await import("./api.ts");

const puts: unknown[] = [];
let stored = { enabled: true, live: true, blockers: [], notifyUnknown: false };
// When set, a PUT waits for it: it fails with an Error it resolves to.
let gate: Promise<Error | null> | null = null;

beforeEach(() => {
  puts.length = 0;
  gate = null;
  stored = { enabled: true, live: true, blockers: [], notifyUnknown: false };
  setApiShim(async (method, path, body) => {
    if (path !== "/api/email-sign-in") return {};
    if (method === "PUT") {
      puts.push(body);
      const failure = gate ? await gate : null;
      if (failure) throw failure;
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

function enableBox(root: HTMLElement): HTMLInputElement {
  const box = root.querySelector<HTMLInputElement>("input[type=checkbox]");
  expect(box === notifyBox(root)).toBe(false);
  return box!;
}

// Task b2bfd028: each box saves at once and has its own mark.
it("marks only the box that saved", async () => {
  const view = render(onLanguage("en", createElement(EmailSignInCard), {}));
  await act(async () => {});
  const root = view.container;
  expect([
    savedMarkKind(enableBox(root)),
    savedMarkKind(notifyBox(root)!),
  ]).toEqual(["idle", "idle"]);
  await act(async () => fireEvent.click(enableBox(root)));
  await act(async () => {});
  expect(puts).toEqual([{ enabled: false }]);
  expect([
    savedMarkKind(enableBox(root)),
    savedMarkKind(notifyBox(root)!),
  ]).toEqual(["saved", "idle"]);
});

it("shows a failed save beside the box that failed, and clears it when the next save starts", async () => {
  const view = render(onLanguage("en", createElement(EmailSignInCard), {}));
  await act(async () => {});
  const root = view.container;
  gate = Promise.resolve(new ApiError(500, "internal", "Disk full"));
  await act(async () => fireEvent.click(notifyBox(root)!));
  await act(async () => {});
  expect(notifyBox(root)!.checked).toBe(false);
  expect(savedMarkKind(notifyBox(root)!)).toBe("error");
  expect(savedMarkOf(notifyBox(root)!).textContent).toBe("Disk full");
  // Not under the other box.
  expect(savedMarkKind(enableBox(root))).toBe("idle");
  expect(root.textContent?.split("Disk full").length).toBe(2);

  let release!: (failure: Error | null) => void;
  gate = new Promise((resolve) => (release = resolve));
  await act(async () => fireEvent.click(notifyBox(root)!));
  // While the new save runs, the old reason is gone.
  expect(puts.length).toBe(2);
  expect(savedMarkKind(notifyBox(root)!)).toBe("idle");
  await act(async () => release(null));
  await act(async () => {});
  expect(notifyBox(root)!.checked).toBe(true);
  expect(savedMarkKind(notifyBox(root)!)).toBe("saved");
});
