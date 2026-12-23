// One save footer for every Settings part that saves (task f0d50877): the
// sections of the member's own settings that saved through a Save of their
// own - Language (a field of You > General since task 4cbcebd8), Recording
// mode and This device's label. Each uses the footer every part uses
// (ui/test-support/save-footer-contract.ts), and an exit with an unsaved edit
// asks first.

import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const { setApiShim } = await import("./api.ts");
const { selfUserRecord } = await import("./test-support/language-fixture.tsx");
const {
  EDITED,
  expectFooterPlacement,
  expectSaveCycle,
  footer,
  footerButtons,
  footerState,
  mountSettingsAt,
  OPENED,
  SAVED,
  settle,
} = await import("./test-support/save-footer-contract.ts");
const { translatorFor } = await import("../shared/i18n/translate.ts");

const { t } = translatorFor("en");
type UserRecord = import("../shared/types.ts").UserRecord;
type Section = import("./components/UserSettingsView.tsx").SettingsSection;

afterAll(() => setApiShim(null));

const OWNER: UserRecord = {
  ...selfUserRecord(null),
  id: "owner",
  name: "Owner",
  recordingWords: [{ word: "Acme", standIn: "Office 1" }],
};

let writes: { method: string; path: string; body: unknown }[] = [];
beforeEach(() => {
  window.localStorage.clear();
  writes = [];
  setApiShim(async (method, path, body) => {
    if (path.startsWith("/api/memory"))
      return { text: "", version: "v1", size: 0, cap: 5000 };
    if (method === "GET" && path.endsWith("/instructions"))
      return { instructions: "", version: "0" };
    if (method === "GET") return {};
    writes.push({ method, path, body });
    return undefined;
  });
});

function mountSection(section: Section, self: UserRecord = OWNER) {
  return mountSettingsAt(
    { kind: "section", section },
    { users: [self], agents: [] },
  );
}

/** You > General, where the language is. */
const mountGeneral = () =>
  mountSettingsAt(
    { kind: "self", part: "general" },
    { users: [OWNER], agents: [] },
  );

const formBody = (root: HTMLElement) => {
  const all = root.querySelectorAll<HTMLElement>("[data-settings-form-body]");
  if (all.length !== 1)
    throw new Error(`expected one form body, found ${all.length}`);
  return all[0];
};

/** The Settings list's row with the key `key`. */
function sidebarRow(root: HTMLElement, key: string): HTMLButtonElement {
  const row = root.querySelector<HTMLButtonElement>(
    `button[data-sidebar-row="${key}"]`,
  );
  if (!row) throw new Error(`no sidebar row ${key}`);
  return row;
}

/** Leaving with an unsaved edit: the footer asks, the section stays. */
async function expectLeaveAsks(root: HTMLElement, stays: () => unknown) {
  await act(async () => {
    fireEvent.click(sidebarRow(root, "device"));
  });
  await settle();
  expect(stays() ?? null).not.toBeNull();
  const discard = [...footer(root).querySelectorAll("button")].filter(
    (b) => b.textContent === t("common.discard"),
  );
  expect(discard.length).toBe(1);
}

/** Runs `body` with the browser's language set to `language`. */
async function onBrowserLanguage(language: string, body: () => Promise<void>) {
  const own = Object.getOwnPropertyDescriptor(navigator, "language");
  Object.defineProperty(navigator, "language", {
    configurable: true,
    value: language,
  });
  try {
    await body();
  } finally {
    if (own) Object.defineProperty(navigator, "language", own);
    else Reflect.deleteProperty(navigator, "language");
  }
}

const languageSelect = (root: ParentNode) =>
  root.querySelector<HTMLSelectElement>("select[data-member-language]");
async function pickLanguage(root: ParentNode, code: string) {
  await act(async () => {
    fireEvent.change(languageSelect(root)!, { target: { value: code } });
  });
}

// The cycle of expectSaveCycle, by hand: the saved language is the page's
// own, so the footer reads Spanish from the save on.
it("Language: opens with nothing to save, and saves, edits and cancels like every part", async () => {
  const { view, update } = mountGeneral();
  const root = view.container;
  await settle();
  const es = translatorFor("es").t;
  const state = () => ({
    language: languageSelect(root)!.value,
    ...footerState(root),
  });
  expectFooterPlacement(root);
  expect(state()).toEqual({ language: "en", ...OPENED });

  await pickLanguage(root, "es");
  expect(state()).toEqual({ language: "es", ...EDITED });
  await act(async () => {
    fireEvent.click(footerButtons(root).save);
  });
  await update({ users: [{ ...OWNER, language: "es" }] });
  await settle();
  const saved = { language: "es", ...SAVED, label: es("common.saved") };
  expect(state()).toEqual(saved);

  await pickLanguage(root, "ca");
  expect(state()).toEqual({
    language: "ca",
    ...EDITED,
    label: es("common.save"),
  });
  await act(async () => {
    fireEvent.click(footerButtons(root).cancel);
  });
  expect(state()).toEqual(saved);
  expect(writes).toEqual([
    {
      method: "PATCH",
      path: "/api/me/preferences",
      body: { language: "es" },
    },
  ]);
  view.unmount();
});

it("Language: a never-chosen language counts as unsaved only when the browser's is one to store", async () => {
  // An English browser: a record with no language already acts as English.
  await onBrowserLanguage("en-US", async () => {
    const { view } = mountGeneral();
    await settle();
    expect(languageSelect(view.container)!.value).toBe("en");
    expect(footerState(view.container)).toEqual(OPENED);
    view.unmount();
  });
  // A Spanish browser: the picker shows Spanish, which the server does not
  // hold yet, so Save can store it. The browser's language takes effect
  // before a save, so the page reads Spanish.
  await onBrowserLanguage("es-ES", async () => {
    const { view } = mountGeneral();
    await settle();
    expect(languageSelect(view.container)!.value).toBe("es");
    // It is not an edit of the member's: no dot on General, and leaving does
    // not ask.
    const general = sidebarRow(view.container, "self:general");
    expect(general.getAttribute("aria-current")).toBe("true");
    expect(general.hasAttribute("data-settings-part-dirty")).toBe(false);
    const { save, label } = footerState(view.container);
    expect([save, label]).toEqual([
      "enabled",
      translatorFor("es").t("common.save"),
    ]);
    await act(async () => {
      fireEvent.click(sidebarRow(view.container, "device"));
    });
    await settle();
    expect(
      sidebarRow(view.container, "device").getAttribute("aria-current"),
    ).toBe("true");
    expect(writes).toEqual([]);
    view.unmount();
  });
});

it("Language: leaving with an unsaved edit asks first", async () => {
  const { view } = mountGeneral();
  await settle();
  await pickLanguage(view.container, "es");
  expect(
    sidebarRow(view.container, "self:general").hasAttribute(
      "data-settings-part-dirty",
    ),
  ).toBe(true);
  await expectLeaveAsks(view.container, () => languageSelect(view.container));
  view.unmount();
});

it("Recording mode: opens with nothing to save, and saves, edits and cancels like every part", async () => {
  const { view, update } = mountSection("recording");
  await settle();
  const word = () =>
    formBody(view.container).querySelector<HTMLInputElement>(
      "[data-recording-word-row] input",
    )!;
  expect(word().value).toBe("Acme");
  expectFooterPlacement(view.container);
  await expectSaveCycle({
    root: view.container,
    value: () => word().value,
    edit: async (step) => {
      await act(async () => {
        fireEvent.change(word(), { target: { value: `Acme ${step}` } });
      });
    },
    broadcast: () =>
      update({
        users: [
          {
            ...OWNER,
            recordingWords: [{ word: "Acme 1", standIn: "Office 1" }],
          },
        ],
      }),
  });
  expect(writes.map((w) => w.body)).toEqual([
    { recordingWords: [{ word: "Acme 1", standIn: "Office 1" }] },
  ]);
  view.unmount();
});

it("Recording mode: a list Save refuses says why in the footer, and leaving with an edit asks first", async () => {
  const { view } = mountSection("recording");
  await settle();
  const standIn = () =>
    view.container.querySelectorAll<HTMLInputElement>(
      "[data-recording-word-row] input",
    )[1];
  // A word with no stand-in cannot be saved.
  await act(async () => {
    fireEvent.change(standIn(), { target: { value: "" } });
  });
  expect(footerState(view.container)).toEqual({
    save: "disabled",
    cancel: "enabled",
    label: t("common.save"),
  });
  expect(footer(view.container).querySelectorAll('[role="alert"]').length).toBe(
    1,
  );
  await expectLeaveAsks(view.container, standIn);
  view.unmount();
});

it("This device: opens with nothing to save, saves, edits and cancels like every part; Enter saves only an edit", async () => {
  const { view } = mountSection("device");
  await settle();
  const label = () =>
    formBody(view.container).querySelector<HTMLInputElement>("input")!;
  expectFooterPlacement(view.container);
  // Enter on a form with nothing changed saves nothing.
  await act(async () => {
    fireEvent.keyDown(label(), { key: "Enter" });
  });
  expect(footerState(view.container)).toEqual(OPENED);
  await expectSaveCycle({
    root: view.container,
    value: () => label().value,
    edit: async (step) => {
      await act(async () => {
        fireEvent.change(label(), { target: { value: `Laptop ${step}` } });
      });
    },
  });
  // Enter saves an edit, as the Save button does.
  await act(async () => {
    fireEvent.change(label(), { target: { value: "Phone" } });
  });
  await act(async () => {
    fireEvent.keyDown(label(), { key: "Enter" });
  });
  expect(footerState(view.container).label).toBe(t("common.saved"));
  view.unmount();
});
