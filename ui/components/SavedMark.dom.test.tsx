// Task b2bfd028: the mark beside a setting that saves at once. "Saved" shows
// for SAVED_MARK_MS after a save; a failure shows its reason until the next
// change. While idle the word is there but hidden, so the row keeps its width
// and nothing moves when it shows.
import { afterEach, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { SavedMark, SAVED_MARK_MS, useSavedMark } =
  await import("./SavedMark.tsx");
const { onLanguage } = await import("../test-support/language-fixture.tsx");

afterEach(() => jest.useRealTimers());

type Mark = ReturnType<typeof useSavedMark>;

function mount() {
  const ref: { mark: Mark | null } = { mark: null };
  function Probe() {
    const mark = useSavedMark();
    ref.mark = mark;
    return createElement(SavedMark, { state: mark.state });
  }
  const view = render(onLanguage("en", createElement(Probe)));
  const el = () =>
    view.container.querySelector<HTMLElement>("[data-saved-mark]")!;
  const call = (fn: (m: Mark) => void) => act(() => fn(ref.mark!));
  const advance = (ms: number) => act(() => jest.advanceTimersByTime(ms));
  return { view, el, call, advance };
}

it("keeps the hidden word in place while idle, shows it green after a save, and hides it again after SAVED_MARK_MS", () => {
  jest.useFakeTimers();
  const { view, el, call, advance } = mount();
  expect(el().getAttribute("data-saved-mark")).toBe("idle");
  expect(el().getAttribute("role")).toBe("status");
  expect(getComputedStyle(el()).visibility).toBe("hidden");
  const idleText = el().textContent;
  expect(idleText?.trim()).not.toBe("");

  call((m) => m.saved());
  expect(el().getAttribute("data-saved-mark")).toBe("saved");
  expect(getComputedStyle(el()).visibility).not.toBe("hidden");
  expect(el().style.color).toContain("green");
  // The same word as the hidden one: the row's width does not change.
  expect(el().textContent).toBe(idleText);

  advance(SAVED_MARK_MS - 1);
  expect(el().getAttribute("data-saved-mark")).toBe("saved");
  advance(1);
  expect(el().getAttribute("data-saved-mark")).toBe("idle");
  expect(getComputedStyle(el()).visibility).toBe("hidden");
  view.unmount();
});

it("restarts the time on a second save", () => {
  jest.useFakeTimers();
  const { view, el, call, advance } = mount();
  call((m) => m.saved());
  advance(SAVED_MARK_MS - 500);
  call((m) => m.saved());
  advance(SAVED_MARK_MS - 1);
  expect(el().getAttribute("data-saved-mark")).toBe("saved");
  advance(1);
  expect(el().getAttribute("data-saved-mark")).toBe("idle");
  view.unmount();
});

it("shows a failure's reason in red until cleared, and the earlier save's timer does not end it", () => {
  jest.useFakeTimers();
  const { view, el, call, advance } = mount();
  call((m) => m.saved());
  call((m) => m.failed("Disk full"));
  expect(el().getAttribute("data-saved-mark")).toBe("error");
  expect(el().getAttribute("role")).toBe("status");
  expect(el().textContent).toBe("Disk full");
  expect(el().style.color).toContain("red");
  expect(getComputedStyle(el()).visibility).not.toBe("hidden");

  advance(SAVED_MARK_MS * 3);
  expect(el().getAttribute("data-saved-mark")).toBe("error");
  expect(el().textContent).toBe("Disk full");

  call((m) => m.clear());
  expect(el().getAttribute("data-saved-mark")).toBe("idle");
  view.unmount();
});

it("clear() cancels a shown save, and a later failure is not ended by its timer", () => {
  jest.useFakeTimers();
  const { view, el, call, advance } = mount();
  call((m) => m.saved());
  call((m) => m.clear());
  expect(el().getAttribute("data-saved-mark")).toBe("idle");
  call((m) => m.failed("No"));
  advance(SAVED_MARK_MS * 2);
  expect(el().getAttribute("data-saved-mark")).toBe("error");
  view.unmount();
});
