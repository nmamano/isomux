// A time in the reader's own zone (task e293d062).
//
// The server does not know the zone. What it draws, and what the browser draws
// first, must be the same text whatever the zone, or React reports a mismatch
// and the page jumps. The reader's time comes after that.

import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://storefront.example.com/office" });
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import("react");
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { LocalTime } = await import("./local-time");
const { SUPPORTED_LANGUAGES } = await import("../lib/i18n/languages");

const oldZone = process.env.TZ;
const setZone = (zone: string | undefined) => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
};
afterEach(() => setZone(oldZone));
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

// New Year's Eve in UTC, and the next year in India.
const AT = Date.UTC(2030, 11, 31, 21, 21);
const languages = SUPPORTED_LANGUAGES.map((option) => option.code);

test("the first drawing is one unseen UTC text, whatever the zone and the language", () => {
  const drawn = new Set<string>();
  const offsets = new Set<number>();
  for (const zone of ["UTC", "Asia/Kolkata"]) {
    setZone(zone);
    offsets.add(new Date(AT).getTimezoneOffset());
    for (const language of languages)
      drawn.add(renderToString(createElement(LocalTime, { at: AT, language })));
  }
  // The enabling condition: the zone did change.
  expect(offsets.size).toBe(2);
  expect(drawn.size).toBe(1);
  const box = document.createElement("div");
  box.innerHTML = [...drawn][0];
  const time = box.querySelector("time")!;
  expect(time.getAttribute("datetime")).toBe(new Date(AT).toISOString());
  expect(time.textContent).toBe("2030-12-31 21:21 UTC");
  expect(time.style.visibility).toBe("hidden");
});

test.each(languages)(
  "%s: hydration has no mismatch, and then shows the reader's date, time and zone",
  async (language) => {
    setZone("Asia/Kolkata");
    const element = createElement(LocalTime, { at: AT, language });
    const box = document.createElement("div");
    box.innerHTML = renderToString(element);
    document.body.append(box);
    const errors: string[] = [];
    const consoleError = spyOn(console, "error").mockImplementation(
      (...args: unknown[]) => {
        errors.push(args.map(String).join(" "));
      },
    );
    let root: ReturnType<typeof hydrateRoot> | null = null;
    try {
      await act(async () => {
        root = hydrateRoot(box, element, {
          onRecoverableError: (error) => errors.push(String(error)),
        });
      });
      expect(errors).toEqual([]);
      const time = box.querySelector("time")!;
      expect(time.getAttribute("datetime")).toBe(new Date(AT).toISOString());
      expect(time.style.visibility).not.toBe("hidden");
      // 21:21 UTC is 02:51 on the next day, in the next year.
      expect(time.textContent).toContain("2:51");
      expect(time.textContent).toContain("2031");
      expect(time.textContent).toContain("GMT+5:30");
    } finally {
      consoleError.mockRestore();
      await act(async () => {
        root?.unmount();
      });
      box.remove();
    }
  },
);
