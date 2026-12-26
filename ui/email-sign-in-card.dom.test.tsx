import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
import { savedMarkKind, savedMarkOf } from "./test-support/saved-mark.ts";

// The Email sign-in card (task 3be8a01f): one checkbox, the office switch. It
// shows the stored switch, saves at once and has a saved mark (task b2bfd028).
setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { EmailSignInCard } = await import("./components/EmailSignInCard.tsx");
const { onLanguage } = await import("./test-support/language-fixture.tsx");
const { setApiShim, ApiError } = await import("./api.ts");

const puts: unknown[] = [];
let stored = { enabled: true, live: true, blockers: [] };
// When set, a PUT waits for it: it fails with an Error it resolves to.
let gate: Promise<Error | null> | null = null;

beforeEach(() => {
  puts.length = 0;
  gate = null;
  stored = { enabled: true, live: true, blockers: [] };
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

// The card's only checkbox.
function switchBox(root: HTMLElement): HTMLInputElement {
  const boxes = root.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
  expect(boxes.length).toBe(1);
  return boxes[0];
}

it("shows the stored switch, saves a change at once and marks it saved", async () => {
  const view = render(onLanguage("en", createElement(EmailSignInCard), {}));
  await act(async () => {});
  const root = view.container;
  expect(switchBox(root).disabled).toBe(false);
  expect(switchBox(root).checked).toBe(true);
  expect(savedMarkKind(switchBox(root))).toBe("idle");
  await act(async () => fireEvent.click(switchBox(root)));
  await act(async () => {});
  expect(puts).toEqual([{ enabled: false }]);
  expect(switchBox(root).checked).toBe(false);
  expect(savedMarkKind(switchBox(root))).toBe("saved");
});

it("shows a failed save beside the box, and clears it when the next save starts", async () => {
  const view = render(onLanguage("en", createElement(EmailSignInCard), {}));
  await act(async () => {});
  const root = view.container;
  gate = Promise.resolve(new ApiError(500, "internal", "Disk full"));
  await act(async () => fireEvent.click(switchBox(root)));
  await act(async () => {});
  expect(switchBox(root).checked).toBe(true);
  expect(savedMarkKind(switchBox(root))).toBe("error");
  expect(savedMarkOf(switchBox(root)).textContent).toBe("Disk full");

  let release!: (failure: Error | null) => void;
  gate = new Promise((resolve) => (release = resolve));
  await act(async () => fireEvent.click(switchBox(root)));
  // While the new save runs, the old reason is gone.
  expect(puts.length).toBe(2);
  expect(savedMarkKind(switchBox(root))).toBe("idle");
  await act(async () => release(null));
  await act(async () => {});
  expect(switchBox(root).checked).toBe(false);
  expect(savedMarkKind(switchBox(root))).toBe("saved");
});
