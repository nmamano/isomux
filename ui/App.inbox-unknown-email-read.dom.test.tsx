// The typed address of an unknown-email card, read once and kept (task
// cd72cecd; Nil at sign-off: "Fix the jump of the typed address while the
// card loads"). No ask wire carries the address, so the client reads it from
// GET /api/unknown-email-cards/:askId before the card shows: at load the asks
// wait for the reads (capped), and a card that arrives live is read at once,
// wherever the owner is; a reconnect during that wait drops the older
// snapshot. One read per card at a time; a card that mounts
// after it draws the address on its first render. A server refusal is kept;
// a network failure is read again.
// Markers: [data-ask], [data-unknown-email-address],
// select[data-unknown-email-add], button[data-unknown-email-create],
// button[data-ask-dismiss].

import { expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const {
  ask,
  askCards,
  asksGets,
  boot,
  emitFullState,
  inboxButton,
  inboxOpen,
  setAsks,
  setAsksGet,
  setExtraApi,
  setRole,
  setUpInboxTests,
} = await import("./test-support/inbox-fixture.tsx");
const { ApiError } = await import("./api.ts");
const { shimEmit } = await import("./ws.ts");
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
});

const unknownCard = (id: string, t: number): AskMemberWire => ({
  ...officeAsk(id, t),
  prompt: "Someone asked to sign in with an email no member has.",
  office: { feature: "unknown-email", name: "Email sign-in" },
  unknownEmailCard: true,
});

const card = (view: View, id: string) =>
  view.container.querySelector<HTMLElement>(`[data-ask="${id}"]`);

const addressText = (view: View, id: string) =>
  card(view, id)?.querySelector("[data-unknown-email-address]")?.textContent ??
  null;

const createButton = (view: View, id: string) =>
  card(view, id)?.querySelector<HTMLButtonElement>(
    "button[data-unknown-email-create]",
  ) ?? null;

const picker = (view: View, id: string) =>
  card(view, id)?.querySelector<HTMLSelectElement>(
    "select[data-unknown-email-add]",
  ) ?? null;

// Serves the card's address read; records every read.
function serveAddress(answer: (id: string) => Promise<unknown>) {
  const reads: string[] = [];
  setExtraApi((method, path) => {
    const m = /^\/api\/unknown-email-cards\/([^/]+)$/.exec(path);
    if (!m || method !== "GET") return undefined;
    reads.push(m[1]!);
    return answer(m[1]!);
  });
  return reads;
}

async function settle() {
  for (let i = 0; i < 3; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

// The owner on the Lobby, with no ask yet.
async function bootElsewhere() {
  setRole("owner");
  setAsks([]);
  const view = await boot();
  expect(inboxOpen(view)).toBe(false);
  return view;
}

async function arriveLive(...entries: AskMemberWire[]) {
  await act(async () => {
    for (const entry of entries)
      shimEmit({ type: "ask_upserted", entry } as never);
  });
  await settle();
}

it("a card that arrives while the owner is elsewhere is read at once; the Inbox then draws its address on the card's first render, with no second read", async () => {
  const view = await bootElsewhere();
  const reads = serveAddress(async () => ({ address: ADDRESS }));
  await arriveLive(unknownCard("q1", 3_000));
  expect(reads).toEqual(["q1"]);
  // A synchronous act: what it leaves is the Inbox's first commit, before any
  // promise (a read, or a kept address handed back as a promise) can settle.
  act(() => {
    fireEvent.click(inboxButton(view)!);
  });
  expect(card(view, "q1")).not.toBeNull();
  expect(addressText(view, "q1")).toContain(ADDRESS);
  expect(createButton(view, "q1")?.disabled).toBe(false);
  expect(picker(view, "q1")?.disabled).toBe(false);
  await settle();
  expect(reads).toEqual(["q1"]);
});

it("a load straight onto the Inbox holds the asks until the card's address is read, then draws the card with it", async () => {
  setRole("owner");
  setAsks([unknownCard("q1", 3_000), officeAsk("q2", 2_000)]);
  let answer!: (v: unknown) => void;
  const reads = serveAddress(() => new Promise((r) => (answer = r)));
  const view = await boot("/inbox/asks");
  await settle();
  expect(inboxOpen(view)).toBe(true);
  expect(reads).toEqual(["q1"]);
  // No card while the read is out, so none draws a placeholder.
  expect(askCards(view)).toBe(0);
  await act(async () => answer({ address: ADDRESS }));
  await settle();
  expect(card(view, "q2")).not.toBeNull();
  expect(addressText(view, "q1")).toContain(ADDRESS);
  expect(createButton(view, "q1")?.disabled).toBe(false);
  expect(reads).toEqual(["q1"]);
});

it("an address read that never answers holds the asks only for a short time", async () => {
  setRole("owner");
  const reads = serveAddress(() => new Promise(() => {}));
  // The asks are held until the clock is fake, so the cap's timer is a fake
  // one (the boot itself does not run under fake timers).
  let releaseAsks!: () => void;
  setAsksGet(
    () =>
      new Promise((resolve) => {
        releaseAsks = () =>
          resolve([unknownCard("q1", 3_000), officeAsk("q2", 2_000)]);
      }),
  );
  const view = await boot("/inbox/asks");
  expect(inboxOpen(view)).toBe(true);
  jest.useFakeTimers();
  try {
    await act(async () => releaseAsks());
    await act(async () => {});
    expect(reads).toEqual(["q1"]);
    expect(askCards(view)).toBe(0);
    // The cap is about 1.5 s.
    await act(async () => {
      jest.advanceTimersByTime(3_000);
    });
    await act(async () => {});
    await act(async () => {});
    expect(card(view, "q2")).not.toBeNull();
    // The card is drawn in place while its read is still out.
    expect(card(view, "q1")).not.toBeNull();
    expect(createButton(view, "q1")?.disabled).toBe(true);
    expect(reads).toEqual(["q1"]);
  } finally {
    jest.useRealTimers();
  }
});

it("a reconnect while the asks wait drops the older snapshot: a card that closed meanwhile does not come back when its read answers", async () => {
  setRole("owner");
  let answer!: (v: unknown) => void;
  const reads = serveAddress(() => new Promise((r) => (answer = r)));
  // The first snapshot has the card; the one after the reconnect does not
  // (it closed while the office was away).
  const snapshots = [
    [unknownCard("q1", 3_000), officeAsk("q2", 2_000)],
    [officeAsk("q2", 2_000)],
  ];
  setAsksGet(async () => snapshots.shift() ?? []);
  const view = await boot("/inbox/asks");
  await settle();
  expect(reads).toEqual(["q1"]);
  expect(askCards(view)).toBe(0);
  await act(async () => emitFullState());
  await settle();
  expect(asksGets.own).toBe(2);
  expect(card(view, "q2")).not.toBeNull();
  expect(card(view, "q1")).toBeNull();
  await act(async () => answer({ address: ADDRESS }));
  await settle();
  expect(card(view, "q2")).not.toBeNull();
  expect(card(view, "q1")).toBeNull();
});

it("a card that mounts while its read is out does not read again; the one answer fills it", async () => {
  const view = await bootElsewhere();
  let answer!: (v: unknown) => void;
  const reads = serveAddress(() => new Promise((r) => (answer = r)));
  await arriveLive(unknownCard("q1", 3_000));
  expect(reads).toEqual(["q1"]);
  await act(async () => fireEvent.click(inboxButton(view)!));
  await settle();
  expect(card(view, "q1")).not.toBeNull();
  expect(createButton(view, "q1")?.disabled).toBe(true);
  expect(reads).toEqual(["q1"]);
  await act(async () => answer({ address: ADDRESS }));
  await settle();
  expect(addressText(view, "q1")).toContain(ADDRESS);
  expect(reads).toEqual(["q1"]);
});

it("a refused read is kept: later changes to the asks and the card's mount do not read again", async () => {
  const view = await bootElsewhere();
  const reads = serveAddress(async () => {
    throw new ApiError(404, "not_found", "Not found.");
  });
  await arriveLive(unknownCard("q1", 3_000));
  expect(reads).toEqual(["q1"]);
  // Another ask arrives and the card is sent again.
  await arriveLive(officeAsk("q2", 2_000), unknownCard("q1", 3_500));
  expect(reads).toEqual(["q1"]);
  await act(async () => fireEvent.click(inboxButton(view)!));
  await settle();
  expect(card(view, "q1")).not.toBeNull();
  expect(addressText(view, "q1")).toBeNull();
  expect(createButton(view, "q1")).toBeNull();
  expect(card(view, "q1")?.querySelector("button[data-ask-dismiss]")).not.toBe(
    null,
  );
  expect(reads).toEqual(["q1"]);
});

it("a read that fails on the network is not kept: the card reads again when it mounts and shows the address", async () => {
  const view = await bootElsewhere();
  let calls = 0;
  const reads = serveAddress(async () => {
    calls++;
    if (calls === 1) throw new TypeError("Failed to fetch");
    return { address: ADDRESS };
  });
  await arriveLive(unknownCard("q1", 3_000));
  expect(reads).toEqual(["q1"]);
  await act(async () => fireEvent.click(inboxButton(view)!));
  await settle();
  expect(reads).toEqual(["q1", "q1"]);
  expect(addressText(view, "q1")).toContain(ADDRESS);
});

// Only a refusal is kept (403: not this owner's; 404: the card closed). A
// server error (or any other status) and a locked office's answer are
// failures of the moment, as a network failure is.
for (const [what, error] of [
  ["a server error", () => new ApiError(503, "unavailable", "Unavailable.")],
  [
    "a locked office's answer",
    () => new ApiError(403, "locked", "Locked.", undefined, true),
  ],
] as const) {
  it(`a read answered with ${what} is not kept: the card reads again when it mounts and shows the address`, async () => {
    const view = await bootElsewhere();
    let calls = 0;
    const reads = serveAddress(async () => {
      calls++;
      if (calls === 1) throw error();
      return { address: ADDRESS };
    });
    await arriveLive(unknownCard("q1", 3_000));
    expect(reads).toEqual(["q1"]);
    await act(async () => fireEvent.click(inboxButton(view)!));
    await settle();
    expect(reads).toEqual(["q1", "q1"]);
    expect(addressText(view, "q1")).toContain(ADDRESS);
  });
}
