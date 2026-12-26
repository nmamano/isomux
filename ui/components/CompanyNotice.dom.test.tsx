// The notice of company sign-in for the member who is here (task ab6183d8,
// part 2, slice 4).
//
// What this freezes: each kind says something else and leads to the place that
// helps; closed, it stays closed when the office sends the same kind again, and
// another kind shows.
//
// Who gets which is in server/test-support/company-sign-in-ending.test.ts, and
// that App draws it in ui/App.company-notice.dom.test.tsx.

import { afterEach, expect, it } from "bun:test";
import type { CompanyNoticeWire } from "../../shared/contract-shapes.ts";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { StoreCtxOf } = await import("../test-support/live-store.tsx");
const { CompanyNotice } = await import("./CompanyNotice.tsx");

const AT = Date.UTC(2030, 4, 17, 12);
const ALL: CompanyNoticeWire[] = [
  { kind: "sign-in-again", at: AT },
  { kind: "connect-again", at: AT },
  { kind: "take-new-values", at: AT },
  { kind: "records-damaged" },
];

afterEach(() => window.history.replaceState(null, "", "/"));

function show(first?: CompanyNoticeWire) {
  const opened: string[] = [];
  const store = StoreCtxOf(
    createElement(CompanyNotice, {
      onOpenSettings: (page: string) => void opened.push(page),
    }),
  );
  const view = render(store.tree());
  store.onChange(() => view.rerender(store.tree()));
  const says = (companyNotice?: CompanyNoticeWire) =>
    act(() => store.session({ companyNotice }));
  if (first) says(first);
  const find = <T extends HTMLElement>(name: string) =>
    view.container.querySelector<T>(`[data-company-notice${name}]`);
  return {
    view,
    opened,
    says,
    kind: () => find("")?.dataset.companyNotice ?? null,
    text: () => find("")?.textContent ?? "",
    open: () => find<HTMLAnchorElement>("-open"),
    close: () => act(async () => void fireEvent.click(find("-close")!)),
  };
}

it("says something else for each kind, and the day of the pause", () => {
  const { view, kind, text, says } = show();
  expect(kind()).toBeNull();
  const texts = ALL.map((notice) => {
    says(notice);
    expect(kind()).toBe(notice.kind);
    expect([notice.kind, text().includes("17")]).toEqual([
      notice.kind,
      "at" in notice,
    ]);
    return text();
  });
  expect(new Set(texts).size).toBe(ALL.length);
  says(undefined);
  expect(kind()).toBeNull();
  view.unmount();
});

it("signs in again and comes back to this page", () => {
  window.history.replaceState(null, "", "/agents/a1?tab=files&x=1");
  const { view, open, opened } = show(ALL[0]);
  const href = open()!.getAttribute("href")!;
  const url = new URL(href, "https://office.example.test");
  expect(url.origin + url.pathname).toBe(
    "https://office.example.test/auth/company",
  );
  expect(url.searchParams.get("next")).toBe("/agents/a1?tab=files&x=1");
  expect(opened).toEqual([]);
  view.unmount();
});

it("opens the settings that help with the others", () => {
  for (const [notice, page] of [
    [ALL[1], "account"],
    [ALL[2], "office"],
    [ALL[3], "office"],
  ] as const) {
    const { view, open, opened } = show(notice);
    act(() => void fireEvent.click(open()!));
    expect([notice.kind, opened]).toEqual([notice.kind, [page]]);
    view.unmount();
  }
});

it("stays closed until there is another kind", async () => {
  const { view, kind, says, close } = show(ALL[0]);
  await close();
  expect(kind()).toBeNull();
  // The office sends the context again for other reasons, and with a new time.
  says({ ...ALL[0] });
  says({ kind: "sign-in-again", at: AT + 1 });
  expect(kind()).toBeNull();
  says(ALL[1]);
  expect(kind()).toBe("connect-again");
  view.unmount();
});
