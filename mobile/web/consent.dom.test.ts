// The consent before the first office opens (mobile/web/consent.ts, task
// fc77b54c): what counts as a yes, and that nothing else does.

import { afterEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../../ui/test-support/dom.ts";

setUpDomTestFile();
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { CONSENT_KEY, CONSENT_VERSION, hasConsent, mountConsent, PRIVACY_URL } =
  await import("./consent.ts");

afterEach(() => document.body.replaceChildren());

function start(over: Partial<Pick<Storage, "getItem" | "setItem">> = {}) {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    ...over,
  };
  const events: string[] = [];
  const root = document.createElement("div");
  document.body.append(root);
  mountConsent(root, {
    storage,
    openOutside: (url) => void events.push(url),
    t: translatorFor("en").t,
    agreed: () =>
      void events.push(hasConsent(storage) ? "agreed" : "agreed, not stored"),
    declined: () => void events.push("declined"),
  });
  // Returns false when the page may follow a link itself.
  const press = (action: string) => {
    const control = root.querySelector(`[data-action="${action}"]`);
    if (!control) throw new Error(`no "${action}"`);
    return !control.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
  };
  return { root, storage, kept, events, press };
}

it("asks, and Agree is remembered before the app goes on", () => {
  const app = start();
  expect(app.root.dataset.step).toBe("consent");
  expect(hasConsent(app.storage)).toBe(false);
  app.press("agree");
  expect(app.events).toEqual(["agreed"]);
  expect(hasConsent(app.storage)).toBe(true);
});

it("remembers nothing when the person says no", () => {
  const app = start();
  app.press("decline");
  expect(app.events).toEqual(["declined"]);
  expect(app.kept.size).toBe(0);
  expect(hasConsent(app.storage)).toBe(false);
});

it("opens the privacy page in the phone's browser and still asks", () => {
  const app = start();
  expect(app.press("privacy")).toBe(true);
  expect(app.events).toEqual([PRIVACY_URL]);
  expect(app.kept.size).toBe(0);
  app.press("agree");
  expect(app.events).toEqual([PRIVACY_URL, "agreed"]);
});

it("counts only this version of the words as a yes", () => {
  const storage = (value: string | null) => ({
    getItem: (key: string) => (key === CONSENT_KEY ? value : null),
  });
  expect(hasConsent(storage(CONSENT_VERSION))).toBe(true);
  for (const value of [
    null,
    "",
    "0",
    "true",
    "yes",
    `${CONSENT_VERSION}0`,
    ` ${CONSENT_VERSION}`,
    `{"v":${CONSENT_VERSION}}`,
  ])
    expect([value, hasConsent(storage(value))]).toEqual([value, false]);
});

it("goes on, and asks again next time, when the phone cannot store it", () => {
  const refuse = () => {
    throw new Error("QuotaExceededError");
  };
  const app = start({ getItem: refuse, setItem: refuse });
  app.press("agree");
  expect(app.events).toEqual(["agreed, not stored"]);
});
