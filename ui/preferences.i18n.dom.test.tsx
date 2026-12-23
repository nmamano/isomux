// The language field of You > General (task 4cbcebd8; it was a page of its own)
// in the member's language, split from i18n.dom.test.tsx. Its save cycle is in
// ui/settings-save-footer.me.dom.test.tsx.
import { afterAll, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
import { translationsFor } from "./test-support/i18n.ts";
import { SUPPORTED_LANGUAGES } from "../shared/languages.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { settingsAt } = await import("./test-support/settings-item.tsx");
const { onLanguage } = await import("./test-support/language-fixture.tsx");
const { setApiShim } = await import("./api.ts");

// The language PATCH waits until the test answers it.
let finishSave: () => void = () => {};
setApiShim(async (method, path) => {
  if (path.startsWith("/api/memory"))
    return { text: "", version: "0", size: 0, cap: 4000 };
  if (path.endsWith("/instructions")) return { instructions: "", version: "0" };
  if (method === "PATCH" && path === "/api/me/preferences")
    return new Promise<void>((resolve) => {
      finishSave = resolve;
    });
  return {};
});
afterAll(() => setApiShim(null));

const SAVE = translationsFor("common.save");
const SAVING = translationsFor("common.saving");
const SAVED = translationsFor("common.saved");

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it("names the field in the page's language, lists each language by its own name, and reports the save in the page's language", async () => {
  const page = (language: "ca" | "es" | null) =>
    onLanguage(language, settingsAt({ kind: "self", part: "general" }));
  const view = render(page("ca"));
  await settle();
  const select = () =>
    view.container.querySelector<HTMLSelectElement>(
      "select[data-member-language]",
    )!;
  expect(select()).not.toBeNull();
  // The name assistive tech reads, in each language.
  const names = [labelOf(view.container, select())];
  expect(select().value).toBe("ca");
  expect(
    Array.from(select().querySelectorAll("option"), (o) => o.textContent),
  ).toEqual(SUPPORTED_LANGUAGES.map(({ label }) => label));

  view.rerender(page("es"));
  names.push(labelOf(view.container, select()));
  view.rerender(page(null));
  names.push(labelOf(view.container, select()));
  const FIELD = translationsFor("settings.sidebar.language");
  expect(names).toEqual([FIELD.ca, FIELD.es, FIELD.en]);

  view.rerender(page("ca"));
  await act(async () => {
    fireEvent.change(select(), { target: { value: "es" } });
  });
  const save = () =>
    view.container.querySelector<HTMLButtonElement>("[data-settings-save]")!;
  expect(save().textContent).toBe(SAVE.ca);
  await act(async () => {
    fireEvent.click(save());
  });
  expect(save().textContent).toBe(SAVING.ca);
  await act(async () => finishSave());
  await settle();
  expect(save().textContent).toBe(SAVED.ca);
  view.unmount();
});

/** The control's label text: aria-label, aria-labelledby or its <label>. */
function labelOf(root: HTMLElement, el: HTMLSelectElement): string {
  const by = el.getAttribute("aria-labelledby");
  return (
    el.getAttribute("aria-label") ??
    (by
      ? by
          .split(" ")
          .map((id) => root.ownerDocument.getElementById(id)?.textContent ?? "")
          .join(" ")
      : (
          el.closest("label") ??
          (el.id ? root.querySelector(`label[for="${el.id}"]`) : null)
        )?.textContent) ??
    ""
  ).trim();
}
