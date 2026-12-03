// An unknown-email card (task 3be8a01f part 4), through the real App and
// store: the card reads its address from GET /api/unknown-email-cards/:askId
// (no ask wire carries it), shows it as plain text, and Create member opens
// Settings on the New member form with only that email filled in.
// Task 1251e31d (Nil at sign-off: "Put Create member and Dismiss in one
// row"): Create member sits in the card's answer row, before Dismiss; the
// card is a normal ask, with no page on its wire.
// Markers: [data-ask], [data-unknown-email-address],
// button[data-unknown-email-create], button[data-ask-dismiss],
// input[data-new-member-email].

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const {
  ask,
  boot,
  inboxButton,
  setAsks,
  setExtraApi,
  setRole,
  setUpInboxTests,
} = await import("./test-support/inbox-fixture.tsx");
const { ApiError } = await import("./api.ts");
type View = import("./test-support/inbox-fixture.tsx").View;
type AskMemberWire = import("../shared/types.ts").AskMemberWire;

setUpInboxTests();

const ADDRESS = "zq7stranger@unlisted.example";

const officeAsk = (id: string, t: number): AskMemberWire => ({
  ...ask(id, ""),
  prompt: "WhatsApp stopped\n\nThe bridge exited.",
  createdAt: t,
  updatedAt: t,
  members: ["member"],
  priority: "P2",
  office: { feature: "whatsapp", name: "WhatsApp" },
  page: { state: "ringing" },
});

// The wire of a card that rings nobody: no page.
const unknownCard = (id: string, t: number): AskMemberWire => {
  const { page: _page, ...rest } = officeAsk(id, t);
  return {
    ...rest,
    prompt: "Someone asked to sign in with an email no member has.",
    office: { feature: "unknown-email", name: "Email sign-in" },
    unknownEmailCard: true,
  };
};

const card = (view: View, id: string) =>
  view.container.querySelector<HTMLElement>(`[data-ask="${id}"]`);

const dismissButton = (view: View, id: string) =>
  card(view, id)?.querySelector<HTMLButtonElement>(
    "button[data-ask-dismiss]",
  ) ?? null;

// The markers of the buttons in the row that holds Dismiss, in order.
function dismissRow(view: View, id: string): string[] {
  const row = dismissButton(view, id)?.parentElement;
  if (!row) throw new Error(`no Dismiss row on ${id}`);
  return Array.from(row.querySelectorAll("button")).map((b) =>
    b.hasAttribute("data-unknown-email-create")
      ? "create"
      : b.hasAttribute("data-ask-dismiss")
        ? "dismiss"
        : (b.textContent ?? "?"),
  );
}

// Serves the card's address read; records every read.
function serveAddress(answer: (id: string) => Promise<unknown>) {
  const reads: string[] = [];
  setExtraApi((method, path) => {
    const m = /^\/api\/unknown-email-cards\/([^/]+)$/.exec(path);
    if (!m || method !== "GET") return undefined;
    reads.push(m[1]);
    return answer(m[1]);
  });
  return reads;
}

async function openInbox() {
  setRole("owner");
  const view = await boot();
  await act(async () => fireEvent.click(inboxButton(view)!));
  await act(async () => {});
  return view;
}

it("shows the card's address as plain text with Create member; another office page has neither", async () => {
  setAsks([unknownCard("q1", 3_000), officeAsk("q2", 2_000)]);
  const reads = serveAddress(async () => ({ address: ADDRESS }));
  const view = await openInbox();
  expect(reads).toEqual(["q1"]);
  const box = card(view, "q1")?.querySelector<HTMLElement>(
    "[data-unknown-email-address]",
  );
  expect(box?.textContent).toContain(ADDRESS);
  // Never a link.
  expect(card(view, "q1")?.querySelector("a[href*='zq7stranger']")).toBeNull();
  expect(box?.closest("a")).toBeNull();
  expect(
    card(view, "q1")?.querySelector("button[data-unknown-email-create]"),
  ).not.toBeNull();
  expect(
    card(view, "q2")?.querySelector("[data-unknown-email-address]"),
  ).toBeNull();
  expect(
    card(view, "q2")?.querySelector("button[data-unknown-email-create]"),
  ).toBeNull();
});

it("Create member and Dismiss are one row, Create member first; the address line is above it; another office page keeps Dismiss alone", async () => {
  setAsks([unknownCard("q1", 3_000), officeAsk("q2", 2_000)]);
  serveAddress(async () => ({ address: ADDRESS }));
  const view = await openInbox();
  expect(card(view, "q1")?.textContent).toContain(ADDRESS);
  expect(dismissRow(view, "q1")).toEqual(["create", "dismiss"]);
  // The row is not the address line's box.
  const line = card(view, "q1")?.querySelector("[data-unknown-email-address]");
  expect(line).not.toBeNull();
  expect(line?.contains(dismissButton(view, "q1"))).toBe(false);
  expect(dismissButton(view, "q1")?.parentElement?.contains(line ?? null)).toBe(
    false,
  );
  // Each card has one Create member.
  expect(
    card(view, "q1")?.querySelectorAll("button[data-unknown-email-create]")
      .length,
  ).toBe(1);
  expect(dismissRow(view, "q2")).toEqual(["dismiss"]);
});

it("while the address is read, the line and a disabled Create member are already in place", async () => {
  setAsks([unknownCard("q1", 3_000)]);
  let answer!: (v: unknown) => void;
  const reads = serveAddress(() => new Promise((r) => (answer = r)));
  const view = await openInbox();
  expect(reads).toEqual(["q1"]);
  const button = () =>
    card(view, "q1")?.querySelector<HTMLButtonElement>(
      "button[data-unknown-email-create]",
    ) ?? null;
  expect(
    card(view, "q1")?.querySelector("[data-unknown-email-address]"),
  ).not.toBeNull();
  expect(button()?.disabled).toBe(true);
  // Already in the Dismiss row, so the row does not change when it loads.
  expect(dismissRow(view, "q1")).toEqual(["create", "dismiss"]);
  expect(card(view, "q1")?.textContent).not.toContain("zq7stranger");
  await act(async () => answer({ address: ADDRESS }));
  expect(
    card(view, "q1")?.querySelector("[data-unknown-email-address]")
      ?.textContent,
  ).toContain(ADDRESS);
  expect(button()?.disabled).toBe(false);
  expect(dismissRow(view, "q1")).toEqual(["create", "dismiss"]);
});

it("with the address refused (the card closed), it shows no address and no Create member, and keeps Dismiss", async () => {
  setAsks([unknownCard("q1", 3_000)]);
  const reads = serveAddress(async () => {
    throw new ApiError(404, "not_found", "Not found.");
  });
  const view = await openInbox();
  expect(card(view, "q1")).not.toBeNull();
  // The card asked (the case is live).
  expect(reads).toEqual(["q1"]);
  expect(card(view, "q1")?.textContent).not.toContain("zq7stranger");
  expect(
    card(view, "q1")?.querySelector("button[data-unknown-email-create]"),
  ).toBeNull();
  expect(
    card(view, "q1")?.querySelector("[data-unknown-email-address]"),
  ).toBeNull();
  expect(dismissRow(view, "q1")).toEqual(["dismiss"]);
  expect(dismissButton(view, "q1")?.disabled).toBe(false);
});

it("Create member opens the New member form with only the email filled in", async () => {
  setAsks([unknownCard("q1", 3_000)]);
  serveAddress(async () => ({ address: ADDRESS }));
  const view = await openInbox();
  const create = card(view, "q1")?.querySelector<HTMLButtonElement>(
    "button[data-unknown-email-create]",
  );
  expect(create).not.toBeNull();
  await act(async () => fireEvent.click(create!));
  await act(async () => {});
  const field = view.container.querySelector<HTMLInputElement>(
    "input[data-new-member-email]",
  );
  expect(field?.value).toBe(ADDRESS);
  // The name is not taken from the card.
  const content = view.getByTestId("settings-content");
  expect(content.querySelector<HTMLInputElement>("input")?.value).toBe("");
});
