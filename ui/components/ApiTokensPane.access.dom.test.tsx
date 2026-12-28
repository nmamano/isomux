// The Access and Rooms choices in the API token mint form and the access and
// rooms lines on each token card (task 23339bea), and the form frozen on a
// minted token until New token (task c9835622). The server's parse and refusal are pinned in
// shared/api-token-limits.test.ts and
// server/test-support/routes-api-tokens-rest.test.ts; this file pins what the
// form sends and what the cards show, an expired token's mark (task f4e49533)
// included.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { ApiTokensPane } = await import("./ApiTokensPane.tsx");
const { setApiShim } = await import("../api.ts");
const { createElement } = await import("react");
const { API_TOKEN_AREAS, API_TOKEN_PRESETS, REPLIES_ONLY_READ_AREAS } =
  await import("../../shared/api-token-limits.ts");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { formatDateTime } = await import("../../shared/i18n/time.ts");
type ApiTokenWire = import("../../shared/contract-shapes.ts").ApiTokenWire;
type RoomWire = import("../../shared/types.ts").RoomWire;

function token(id: string, limits?: ApiTokenWire["limits"]): ApiTokenWire {
  return {
    id,
    name: id,
    tokenPrefix: "isomux_pat_abcdefgh",
    createdAt: 1_000,
    expiresAt: null,
    lastUsedAt: null,
    ...(limits ? { limits } : {}),
  };
}

let listed: ApiTokenWire[] = [];
const minted: unknown[] = [];
const revoked: string[] = [];
// Task c9835622: a refused mint, and a mint held in flight until released.
let refuseMint = false;
let mintGate: Promise<void> = Promise.resolve();
// The member's ordinary rooms, as GET /api/me/rooms lists them.
const ROOMS = [
  { id: "room-a", name: "Alpha" },
  { id: "room-b", name: "Beta" },
];
let served = ROOMS;
setApiShim(async (method, path, body) => {
  if (path === "/api/me/rooms" && method === "GET") return { rooms: served };
  if (path === "/api/me/api-tokens" && method === "GET")
    return { apiTokens: listed };
  if (path === "/api/me/api-tokens" && method === "POST") {
    if (refuseMint) throw new Error("mint refused");
    minted.push(body);
    await mintGate;
    return {
      token: `isomux_pat_new${minted.length}`,
      apiToken: token(`new${minted.length}`),
    };
  }
  if (method === "DELETE" && path.startsWith("/api/me/api-tokens/")) {
    revoked.push(path);
    return undefined;
  }
  return {};
});
afterAll(() => setApiShim(null));

beforeEach(() => {
  served = ROOMS;
  listed = [];
  minted.length = 0;
  revoked.length = 0;
  refuseMint = false;
  mintGate = Promise.resolve();
});

type View = ReturnType<typeof render>;

async function mount(): Promise<View> {
  let view!: View;
  await act(async () => {
    view = render(createElement(ApiTokensPane));
  });
  return view;
}

function el<T extends Element>(view: View, selector: string): T {
  const found = view.container.querySelector<T>(selector);
  expect(found, selector).not.toBeNull();
  return found!;
}

const accessSelect = (view: View) =>
  el<HTMLSelectElement>(view, '[data-testid="api-token-access"]');

async function change(
  target: HTMLSelectElement | HTMLInputElement,
  value: string,
) {
  await act(async () => {
    fireEvent.change(target, { target: { value } });
  });
}

// The areas the form shows, with the level each select holds.
function areaValues(view: View): Record<string, string> {
  return Object.fromEntries(
    [
      ...view.container.querySelectorAll<HTMLSelectElement>(
        "select[data-area]",
      ),
    ].map((select) => [select.getAttribute("data-area"), select.value]),
  );
}

async function mint(view: View) {
  await change(
    el<HTMLInputElement>(view, '[data-testid="api-token-name"]'),
    "Script",
  );
  await act(async () => {
    fireEvent.click(el(view, '[data-testid="api-token-create"]'));
  });
  expect(minted).toHaveLength(1);
  return minted[0] as { name: string; limits?: unknown };
}

describe("API token mint form: access", () => {
  it("defaults to Full access: no area list, and the mint sends no limits", async () => {
    const view = await mount();
    expect(accessSelect(view).value).toBe("full");
    expect(areaValues(view)).toEqual({});
    const body = await mint(view);
    expect(body.name).toBe("Script");
    expect("limits" in body).toBe(false);
  });

  it("a preset fills every area, and the mint sends exactly its areas", async () => {
    const view = await mount();
    await change(accessSelect(view), "readOnly");
    const shown = areaValues(view);
    expect(Object.keys(shown).sort()).toEqual([...API_TOKEN_AREAS].sort());
    for (const area of API_TOKEN_AREAS) {
      expect({ area, level: shown[area] }).toEqual({
        area,
        level: API_TOKEN_PRESETS.readOnly.areas[area] ?? "none",
      });
    }
    expect((await mint(view)).limits).toEqual(API_TOKEN_PRESETS.readOnly);
  });

  it("changing an area switches to Custom, and none leaves the area out", async () => {
    const view = await mount();
    await change(accessSelect(view), "readOnly");
    await change(
      el<HTMLSelectElement>(view, 'select[data-area="tasks"]'),
      "write",
    );
    expect(accessSelect(view).value).toBe("custom");
    await change(
      el<HTMLSelectElement>(view, 'select[data-area="pager"]'),
      "none",
    );
    expect(areaValues(view)).toMatchObject({ tasks: "write", pager: "none" });
    const { pager: _pager, ...rest } = API_TOKEN_PRESETS.readOnly.areas;
    expect((await mint(view)).limits).toEqual({
      areas: { ...rest, tasks: "write" },
    });
  });

  it("marks a write that equals full access, and only that one", async () => {
    const view = await mount();
    await change(accessSelect(view), "readOnly");
    expect(
      view.container.querySelectorAll("[data-full-access-warning]"),
    ).toHaveLength(0);
    // tasks and agents write are not flagged (the pack rule bounds agents
    // write, task 134b8f77); memory write is.
    for (const area of ["tasks", "agents"]) {
      await change(
        el<HTMLSelectElement>(view, `select[data-area="${area}"]`),
        "write",
      );
    }
    expect(
      view.container.querySelectorAll("[data-full-access-warning]"),
    ).toHaveLength(0);
    await change(
      el<HTMLSelectElement>(view, 'select[data-area="memory"]'),
      "write",
    );
    expect(
      [...view.container.querySelectorAll("[data-full-access-warning]")].map(
        (node) => node.getAttribute("data-full-access-warning"),
      ),
    ).toEqual(["memory"]);
    // Back to read: the mark goes.
    await change(
      el<HTMLSelectElement>(view, 'select[data-area="memory"]'),
      "read",
    );
    expect(
      view.container.querySelectorAll("[data-full-access-warning]"),
    ).toHaveLength(0);
  });

  it("Full access again hides the areas and sends no limits", async () => {
    const view = await mount();
    await change(accessSelect(view), "talkToAgents");
    expect(areaValues(view).agents).toBe("write");
    await change(accessSelect(view), "full");
    expect(areaValues(view)).toEqual({});
    expect("limits" in (await mint(view))).toBe(false);
  });
});

describe("API token cards: access", () => {
  it("names the preset a token's limits equal, else Custom", async () => {
    listed = [
      token("full"),
      token("reader", API_TOKEN_PRESETS.readOnly),
      token("talker", API_TOKEN_PRESETS.talkToAgents),
      token("custom", { areas: { tasks: "write" } }),
      token("empty", { areas: {} }),
    ];
    const view = await mount();
    const access = Object.fromEntries(
      [...view.container.querySelectorAll("[data-api-token]")].map((card) => [
        card.getAttribute("data-api-token"),
        card
          .querySelector("[data-token-access]")
          ?.getAttribute("data-token-access"),
      ]),
    );
    expect(access).toEqual({
      full: "full",
      reader: "readOnly",
      talker: "talkToAgents",
      custom: "custom",
      empty: "custom",
    });
  });
});

// Task 34554088: a member gives the id to an agent, which writes to the token
// first. Copy writes the bare id, with no label around it.
describe("API token card: id", () => {
  it("shows each token's id, and Copy writes only that id", async () => {
    const ids = ["3f9c2a7b1d4e8056", "a01b22c3d4e5f607"];
    listed = [
      { ...token(ids[0]), name: "phone" },
      { ...token(ids[1], { repliesOnly: true }), name: "script" },
    ];
    const written: string[] = [];
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void written.push(text) },
    });
    try {
      const view = await mount();
      for (const id of ids) {
        const card = el<HTMLElement>(view, `[data-api-token="${id}"]`);
        expect(card.textContent).toContain(id);
        const copy = card.querySelectorAll<HTMLElement>(".copy-btn");
        expect(copy.length).toBe(1);
        await act(async () => {
          fireEvent.click(copy[0]);
        });
      }
      expect(written).toEqual(ids);
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });
});

// A token stops working at once when it is revoked, with no Undo (task
// c6589760): Revoke asks first.
describe("API token card: revoke", () => {
  it("the first click arms Revoke and sends nothing; the second revokes that token once", async () => {
    listed = [token("one"), token("two")];
    const view = await mount();
    const revoke = (id: string) => {
      const buttons = view.container.querySelectorAll<HTMLElement>(
        `[data-api-token="${id}"] button:not(.copy-btn)`,
      );
      expect(buttons).toHaveLength(1);
      return buttons[0];
    };
    await act(async () => {
      fireEvent.click(revoke("one"));
    });
    expect(revoked).toEqual([]);
    expect(revoke("one").hasAttribute("data-confirm-armed")).toBe(true);
    expect(revoke("two").hasAttribute("data-confirm-armed")).toBe(false);
    await act(async () => {
      fireEvent.click(revoke("one"));
    });
    expect(revoked).toEqual(["/api/me/api-tokens/one"]);
  });
});

// Task f4e49533: an expired token looks expired. The server's rule
// (server/api-tokens.ts): a token works while expiresAt is later than now. Every
// expiry here is on one day, so a card that compares dates fails.
describe("API token card: expired", () => {
  const NOW = new Date(2026, 5, 15, 12).getTime();
  const MINUTE = 60_000;
  const expiring = (id: string, expiresAt: number | null): ApiTokenWire => ({
    ...token(id),
    expiresAt,
  });
  const card = (view: View, id: string) =>
    el<HTMLElement>(view, `[data-api-token="${id}"]`);

  beforeEach(() => {
    setSystemTime(new Date(NOW));
  });
  afterEach(() => {
    setSystemTime();
  });

  it("marks a token from the moment it expires, and stops saying that it expires then", async () => {
    const past = expiring("past", NOW - MINUTE);
    const atNow = expiring("atNow", NOW);
    const nextMs = expiring("nextMs", NOW + 1);
    const later = expiring("later", NOW + MINUTE);
    const never = expiring("never", null);
    listed = [past, atNow, nextMs, later, never];
    const view = await mount();
    expect(Date.now()).toBe(NOW);

    const en = translatorFor("en");
    const shown = listed.map(({ id, expiresAt }) => {
      const text = card(view, id).textContent!;
      const mark = card(view, id).querySelector("[data-token-expired]");
      const date =
        expiresAt === null ? null : formatDateTime("en", expiresAt, "date");
      return {
        id,
        marked: mark !== null && mark.textContent!.trim() !== "",
        date: date !== null && text.includes(date),
        saysExpires:
          date !== null &&
          text.includes(en.t("settings.apiTokens.expiresOn", { date })),
        saysNever: text.includes(en.t("settings.apiTokens.neverExpires")),
      };
    });
    const expired = {
      marked: true,
      date: true,
      saysExpires: false,
      saysNever: false,
    };
    const active = {
      marked: false,
      date: true,
      saysExpires: true,
      saysNever: false,
    };
    expect(shown).toEqual([
      { id: "past", ...expired },
      { id: "atNow", ...expired },
      { id: "nextMs", ...active },
      { id: "later", ...active },
      {
        id: "never",
        marked: false,
        date: false,
        saysExpires: false,
        saysNever: true,
      },
    ]);
    // An active card carries no trace of the mark, not even an empty one.
    expect(view.container.querySelectorAll("[data-token-expired]").length).toBe(
      2,
    );
  });

  it("an expired token can still be revoked", async () => {
    listed = [expiring("past", NOW - MINUTE)];
    const view = await mount();
    expect(
      card(view, "past").querySelector("[data-token-expired]") !== null,
    ).toBe(true);
    for (let i = 0; i < 2; i++)
      await act(async () => {
        fireEvent.click(
          card(view, "past").querySelector("button:not(.copy-btn)")!,
        );
      });
    expect(revoked).toEqual(["/api/me/api-tokens/past"]);
  });
});

const roomsSelect = (view: View) =>
  el<HTMLSelectElement>(view, '[data-testid="api-token-rooms"]');

const roomBoxes = (view: View) => [
  ...view.container.querySelectorAll<HTMLInputElement>("input[data-room]"),
];

async function tick(box: HTMLInputElement) {
  await act(async () => {
    fireEvent.click(box);
  });
}

describe("API token mint form: rooms", () => {
  it("defaults to every room: no room list, and the mint sends no rooms", async () => {
    const view = await mount();
    expect(roomsSelect(view).value).toBe("all");
    expect(roomBoxes(view)).toHaveLength(0);
    expect("limits" in (await mint(view))).toBe(false);
  });

  it("Some rooms lists the member's rooms unchecked, and Full access sends only the rooms picked", async () => {
    const view = await mount();
    await change(roomsSelect(view), "some");
    const boxes = roomBoxes(view);
    expect(
      boxes.map((box) => [box.getAttribute("data-room"), box.checked]),
    ).toEqual([
      ["room-a", false],
      ["room-b", false],
    ]);
    // Each box is labelled with its room's name.
    expect(view.container.textContent).toContain("Alpha");
    expect(view.container.textContent).toContain("Beta");
    await tick(boxes[1]);
    expect((await mint(view)).limits).toEqual({ rooms: ["room-b"] });
  });

  it("rooms combine with an area preset", async () => {
    const view = await mount();
    await change(accessSelect(view), "readOnly");
    await change(roomsSelect(view), "some");
    await tick(el<HTMLInputElement>(view, 'input[data-room="room-a"]'));
    expect((await mint(view)).limits).toEqual({
      ...API_TOKEN_PRESETS.readOnly,
      rooms: ["room-a"],
    });
  });

  it("every room again drops the picked rooms from the mint", async () => {
    const view = await mount();
    await change(accessSelect(view), "readOnly");
    await change(roomsSelect(view), "some");
    await tick(el<HTMLInputElement>(view, 'input[data-room="room-a"]'));
    await change(roomsSelect(view), "all");
    expect(roomBoxes(view)).toHaveLength(0);
    expect((await mint(view)).limits).toEqual(API_TOKEN_PRESETS.readOnly);
  });
});

describe("API token cards: rooms", () => {
  it("marks a token every room or some rooms, and names the rooms it can", async () => {
    listed = [
      token("full"),
      token("reader", API_TOKEN_PRESETS.readOnly),
      token("alpha", { rooms: ["room-a", "room-gone"] }),
      token("nowhere", { ...API_TOKEN_PRESETS.readOnly, rooms: [] }),
    ];
    const view = await mount();
    const card = (id: string) =>
      el<HTMLElement>(view, `[data-api-token="${id}"]`);
    const rooms = (id: string) =>
      card(id)
        .querySelector("[data-token-rooms]")
        ?.getAttribute("data-token-rooms");
    expect({
      full: rooms("full"),
      reader: rooms("reader"),
      alpha: rooms("alpha"),
      nowhere: rooms("nowhere"),
    }).toEqual({
      full: "all",
      reader: "all",
      alpha: "some",
      nowhere: "some",
    });
    const alphaLine = card("alpha").querySelector("[data-token-rooms]")!;
    expect(alphaLine.textContent).toContain("Alpha");
    expect(alphaLine.textContent).not.toContain("Beta");
    // An id the member's rooms cannot name is not shown raw.
    expect(alphaLine.textContent).not.toContain("room-gone");
    // The rooms axis does not change the access line.
    expect(
      card("nowhere")
        .querySelector("[data-token-access]")
        ?.getAttribute("data-token-access"),
    ).toBe("readOnly");
  });
});

// Task 609eb394: GET /api/me/rooms answers in creation order, hidden rooms
// included; the store's rooms are the member's visible ones in their order.
describe("API tokens: the member's room order", () => {
  const wire = (id: string): RoomWire => ({
    id,
    name: id,
    type: "office",
    prompt: null,
    canCloseWhenEmpty: true,
  });
  const pane = (...ids: string[]) =>
    onLanguage("en", createElement(ApiTokensPane), { rooms: ids.map(wire) });
  const boxIds = (view: View) =>
    roomBoxes(view).map((box) => box.getAttribute("data-room"));

  beforeEach(() => {
    served = [
      { id: "room-a", name: "Alpha" },
      { id: "room-h", name: "Hidden" },
      { id: "room-c", name: "Gamma" },
      { id: "room-b", name: "Beta" },
    ];
  });

  it("the picker follows it, with a hidden room last, also after a reorder that keeps the picks", async () => {
    let view!: View;
    await act(async () => {
      view = render(pane("room-c", "room-a", "room-b"));
    });
    await change(roomsSelect(view), "some");
    expect(boxIds(view)).toEqual(["room-c", "room-a", "room-b", "room-h"]);
    await tick(el<HTMLInputElement>(view, 'input[data-room="room-a"]'));

    await act(async () => {
      view.rerender(pane("room-b", "room-c", "room-a"));
    });
    expect(boxIds(view)).toEqual(["room-b", "room-c", "room-a", "room-h"]);
    expect(
      roomBoxes(view)
        .filter((box) => box.checked)
        .map((box) => box.getAttribute("data-room")),
    ).toEqual(["room-a"]);
  });

  it("a card names its rooms in that order, not in the order the token stores, and counts an unknown one last", async () => {
    listed = [
      token("some", { rooms: ["room-gone", "room-h", "room-b", "room-c"] }),
    ];
    let view!: View;
    await act(async () => {
      view = render(pane("room-c", "room-a", "room-b"));
    });
    const text = el<HTMLElement>(view, "[data-token-rooms]").textContent!;
    const others = translatorFor("en").tn("settings.apiTokens.otherRooms", 1);
    const at = ["Gamma", "Beta", "Hidden", others].map((s) => text.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((x, y) => x - y));
  });
});

// Task 23339bea, slice 3: the Replies only pack and the switch under Custom.
const repliesBox = (view: View) =>
  view.container.querySelector<HTMLInputElement>(
    'input[data-testid="api-token-replies-only"]',
  );
const fullAccessWarnings = (view: View) =>
  [...view.container.querySelectorAll("[data-full-access-warning]")].map(
    (node) => node.getAttribute("data-full-access-warning"),
  );

describe("API token mint form: replies only", () => {
  it("the Replies only pack fills Talk to agents, sets the switch, and mints exactly the pack", async () => {
    const view = await mount();
    await change(accessSelect(view), "talkToAgents");
    expect(fullAccessWarnings(view)).toEqual([]);
    await change(accessSelect(view), "repliesOnly");
    expect(areaValues(view)).toEqual(
      Object.fromEntries(
        API_TOKEN_AREAS.map((area) => [
          area,
          API_TOKEN_PRESETS.talkToAgents.areas[area] ?? "none",
        ]),
      ),
    );
    expect(repliesBox(view)?.checked).toBe(true);
    expect(fullAccessWarnings(view)).toEqual([]);
    expect((await mint(view)).limits).toEqual(API_TOKEN_PRESETS.repliesOnly);
  });

  it("under Custom the switch shows only while Agents is Read and write, and sends replies only with it", async () => {
    const view = await mount();
    await change(accessSelect(view), "readOnly");
    expect(repliesBox(view)).toBeNull();
    await change(
      el<HTMLSelectElement>(view, 'select[data-area="tasks"]'),
      "write",
    );
    await change(
      el<HTMLSelectElement>(view, 'select[data-area="agents"]'),
      "write",
    );
    expect(accessSelect(view).value).toBe("custom");
    expect(repliesBox(view)?.checked).toBe(false);
    await tick(repliesBox(view)!);
    expect(repliesBox(view)?.checked).toBe(true);
    expect((await mint(view)).limits).toEqual({
      areas: {
        ...API_TOKEN_PRESETS.readOnly.areas,
        tasks: "write",
        agents: "write",
      },
      repliesOnly: true,
    });
  });

  it("moving Agents off Read and write hides the switch and drops it from the mint", async () => {
    const view = await mount();
    await change(accessSelect(view), "repliesOnly");
    expect(repliesBox(view)?.checked).toBe(true);
    await change(
      el<HTMLSelectElement>(view, 'select[data-area="agents"]'),
      "read",
    );
    expect(repliesBox(view)).toBeNull();
    const body = await mint(view);
    expect(body.limits).toEqual(API_TOKEN_PRESETS.readOnly);
    expect("repliesOnly" in (body.limits as object)).toBe(false);
  });
});

// Task 1e0d0e5f: a replies-only token writes no area whose write equals full
// access and manages no agent (REPLIES_ONLY_READ_AREAS), so the form does not
// offer those writes while the switch is on.
const levelsOffered = (view: View, area: string) =>
  [...el<HTMLSelectElement>(view, `select[data-area="${area}"]`).options].map(
    (option) => option.value,
  );
// Each area with whether its select offers a write.
const writeOffered = (view: View) =>
  Object.fromEntries(
    API_TOKEN_AREAS.map((area) => [
      area,
      levelsOffered(view, area).includes("write"),
    ]),
  );
const writeOfferedWithSwitch = (on: boolean) =>
  Object.fromEntries(
    API_TOKEN_AREAS.map((area) => [
      area,
      !(on && REPLIES_ONLY_READ_AREAS.has(area)),
    ]),
  );

describe("API token mint form: replies only and full-access writes", () => {
  it("the switch lowers each full-access and agent management write to read and takes the write option away until it is off", async () => {
    const view = await mount();
    await change(accessSelect(view), "readOnly");
    for (const [area, level] of [
      ["agents", "write"],
      ["agentManagement", "write"],
      ["tasks", "write"],
      ["files", "write"],
      ["memory", "write"],
    ] as const)
      await change(
        el<HTMLSelectElement>(view, `select[data-area="${area}"]`),
        level,
      );
    // The enabling condition: before the switch both writes are set, marked,
    // and offered.
    expect(fullAccessWarnings(view)).toEqual(["files", "memory"]);
    expect(writeOffered(view)).toEqual(writeOfferedWithSwitch(false));
    await tick(repliesBox(view)!);
    expect(areaValues(view)).toMatchObject({
      agents: "write",
      agentManagement: "read",
      tasks: "write",
      files: "read",
      memory: "read",
    });
    expect(fullAccessWarnings(view)).toEqual([]);
    expect(writeOffered(view)).toEqual(writeOfferedWithSwitch(true));
    // Off again: the write is offered, and the lowered level stays.
    await tick(repliesBox(view)!);
    expect(writeOffered(view)).toEqual(writeOfferedWithSwitch(false));
    expect(areaValues(view)).toMatchObject({ files: "read", memory: "read" });
    await tick(repliesBox(view)!);
    expect((await mint(view)).limits).toEqual({
      areas: {
        ...API_TOKEN_PRESETS.readOnly.areas,
        agents: "write",
        tasks: "write",
        files: "read",
      },
      repliesOnly: true,
    });
  });

  it("the Replies only pack offers no full-access write", async () => {
    const view = await mount();
    await change(accessSelect(view), "repliesOnly");
    expect(writeOffered(view)).toEqual(writeOfferedWithSwitch(true));
  });
});

describe("API token cards: replies only", () => {
  it("names the Replies only pack, and keeps Talk to agents apart from it", async () => {
    listed = [
      token("replies", API_TOKEN_PRESETS.repliesOnly),
      token("talker", API_TOKEN_PRESETS.talkToAgents),
      token("roomsReplies", { repliesOnly: true, rooms: ["room-a"] }),
      // Task 1e0d0e5f: a stored full-access write the token cannot use. What
      // it can use is the pack.
      token("storedWrite", {
        areas: {
          ...API_TOKEN_PRESETS.talkToAgents.areas,
          office: "write",
          memory: "write",
        },
        repliesOnly: true,
      }),
    ];
    const view = await mount();
    const access = (id: string) =>
      view.container
        .querySelector(`[data-api-token="${id}"] [data-token-access]`)
        ?.getAttribute("data-token-access");
    expect({
      replies: access("replies"),
      talker: access("talker"),
    }).toEqual({ replies: "repliesOnly", talker: "talkToAgents" });
    // Every area plus the switch is neither the pack nor full access.
    expect(access("roomsReplies")).toBe("custom");
    expect(access("storedWrite")).toBe("repliesOnly");
  });
});

// Task c9835622: once a token is minted, the form shows what was minted and
// takes no edit (an edit would not change that token) until New token.
const nameInput = (view: View) =>
  el<HTMLInputElement>(view, '[data-testid="api-token-name"]');
const createButton = (view: View) =>
  view.container.querySelector<HTMLButtonElement>(
    '[data-testid="api-token-create"]',
  );
const newTokenButton = (view: View) =>
  view.container.querySelector<HTMLButtonElement>(
    '[data-testid="api-token-new"]',
  );
// The expiry select is the only select with a "never" option.
const expirySelect = (view: View) =>
  el<HTMLOptionElement>(view, 'select option[value="never"]')
    .parentElement as HTMLSelectElement;
// The shown-once secrets on the page (the how-to block uses <pre>, not <code>).
const secrets = (view: View) =>
  [...view.container.querySelectorAll("code")]
    .map((node) => node.textContent ?? "")
    .filter((text) => text.startsWith("isomux_pat_new"));
// Every form control, each with whether it is disabled.
function formControls(view: View): [string, boolean][] {
  const controls: [string, HTMLInputElement | HTMLSelectElement][] = [
    ["name", nameInput(view)],
    ["expiry", expirySelect(view)],
    ["access", accessSelect(view)],
    ["rooms", roomsSelect(view)],
    ...[
      ...view.container.querySelectorAll<HTMLSelectElement>(
        "select[data-area]",
      ),
    ].map(
      (node) =>
        [`area:${node.getAttribute("data-area")}`, node] as [
          string,
          HTMLSelectElement,
        ],
    ),
    ...roomBoxes(view).map(
      (node) =>
        [`room:${node.getAttribute("data-room")}`, node] as [
          string,
          HTMLInputElement,
        ],
    ),
  ];
  const replies = repliesBox(view);
  if (replies) controls.push(["repliesOnly", replies]);
  return controls.map(([key, node]) => [key, node.disabled]);
}
const allDisabled = (view: View) =>
  formControls(view).every(([, disabled]) => disabled);
const noneDisabled = (view: View) =>
  formControls(view).every(([, disabled]) => !disabled);

async function click(target: Element) {
  await act(async () => {
    fireEvent.click(target);
  });
}

// Mint the Replies only pack, 365 days, room-a only: a choice off every
// default, so a reset that misses one field shows.
async function mintOffDefaults(view: View) {
  await change(nameInput(view), "Warden");
  await change(expirySelect(view), "365");
  await change(accessSelect(view), "repliesOnly");
  await change(roomsSelect(view), "some");
  await tick(el<HTMLInputElement>(view, 'input[data-room="room-a"]'));
  await click(createButton(view)!);
}

describe("API token mint form: frozen after a mint", () => {
  it("shows what was minted with every control disabled, the secret, and no Create", async () => {
    const view = await mount();
    await mintOffDefaults(view);
    expect(minted).toEqual([
      {
        name: "Warden",
        expiresInDays: 365,
        limits: { ...API_TOKEN_PRESETS.repliesOnly, rooms: ["room-a"] },
      },
    ]);
    // The frozen form still shows the minted choices, name included.
    expect(nameInput(view).value).toBe("Warden");
    expect(expirySelect(view).value).toBe("365");
    expect(accessSelect(view).value).toBe("repliesOnly");
    expect(repliesBox(view)?.checked).toBe(true);
    expect(roomsSelect(view).value).toBe("some");
    expect(
      roomBoxes(view).map((box) => [
        box.getAttribute("data-room"),
        box.checked,
      ]),
    ).toEqual([
      ["room-a", true],
      ["room-b", false],
    ]);
    // Every control, the area grid, the switch and each room box included.
    expect(formControls(view).map(([key]) => key)).toEqual([
      "name",
      "expiry",
      "access",
      "rooms",
      ...API_TOKEN_AREAS.map((area) => `area:${area}`),
      "room:room-a",
      "room:room-b",
      "repliesOnly",
    ]);
    expect(formControls(view).filter(([, disabled]) => !disabled)).toEqual([]);
    // No second mint from this form: Create is gone until New token.
    expect(createButton(view)).toBeNull();
    expect(secrets(view)).toEqual(["isomux_pat_new1"]);
    // The secret sits above the step that clears it.
    const secret = [...view.container.querySelectorAll("code")].find((node) =>
      node.textContent?.startsWith("isomux_pat_new"),
    )!;
    expect(newTokenButton(view)).not.toBeNull();
    expect(
      secret.compareDocumentPosition(newTokenButton(view)!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("freezes while the mint is in flight, not only after it", async () => {
    let release!: () => void;
    mintGate = new Promise((resolve) => (release = resolve));
    const view = await mount();
    await change(nameInput(view), "Script");
    await change(accessSelect(view), "readOnly");
    await click(createButton(view)!);
    expect(minted).toHaveLength(1);
    expect(secrets(view)).toEqual([]);
    expect(formControls(view).filter(([, disabled]) => !disabled)).toEqual([]);
    await act(async () => {
      release();
      await mintGate;
    });
    expect(secrets(view)).toEqual(["isomux_pat_new1"]);
    expect(allDisabled(view)).toBe(true);
  });

  it("New token asks first, then clears the secret and resets every field, and the next mint sends the new choices", async () => {
    const view = await mount();
    await mintOffDefaults(view);
    expect(newTokenButton(view)).not.toBeNull();
    // The secret is shown once: the first click only arms the step.
    await click(newTokenButton(view)!);
    expect(newTokenButton(view)?.hasAttribute("data-confirm-armed")).toBe(true);
    expect(secrets(view)).toEqual(["isomux_pat_new1"]);
    expect(allDisabled(view)).toBe(true);
    await click(newTokenButton(view)!);
    expect(secrets(view)).toEqual([]);
    expect(newTokenButton(view)).toBeNull();
    expect(createButton(view)).not.toBeNull();
    expect(noneDisabled(view)).toBe(true);
    // The defaults: empty name, 30 days, Full access, every room.
    expect(nameInput(view).value).toBe("");
    expect(expirySelect(view).value).toBe("30");
    expect(accessSelect(view).value).toBe("full");
    expect(roomsSelect(view).value).toBe("all");
    expect(roomBoxes(view)).toHaveLength(0);
    // No areas and replies only off: Custom starts from an empty grid, and
    // Agents at Read and write shows the switch unticked.
    await change(accessSelect(view), "custom");
    expect(
      Object.values(areaValues(view)).filter((level) => level !== "none"),
    ).toEqual([]);
    await change(
      el<HTMLSelectElement>(view, 'select[data-area="agents"]'),
      "write",
    );
    expect(repliesBox(view)?.checked).toBe(false);
    // No picked rooms carried over.
    await change(roomsSelect(view), "some");
    expect(roomBoxes(view).filter((box) => box.checked)).toHaveLength(0);
    await tick(el<HTMLInputElement>(view, 'input[data-room="room-b"]'));
    await change(nameInput(view), "Second");
    await click(createButton(view)!);
    expect(minted).toHaveLength(2);
    expect(minted[1]).toEqual({
      name: "Second",
      expiresInDays: 30,
      limits: { areas: { agents: "write" }, rooms: ["room-b"] },
    });
    expect(secrets(view)).toEqual(["isomux_pat_new2"]);
    expect(allDisabled(view)).toBe(true);
  });

  it("a refused mint does not freeze: the form stays editable and Create mints again", async () => {
    refuseMint = true;
    const view = await mount();
    await change(nameInput(view), "Script");
    await change(accessSelect(view), "readOnly");
    await click(createButton(view)!);
    expect(minted).toEqual([]);
    expect(secrets(view)).toEqual([]);
    expect(newTokenButton(view)).toBeNull();
    expect(noneDisabled(view)).toBe(true);
    expect(nameInput(view).value).toBe("Script");
    refuseMint = false;
    await change(accessSelect(view), "talkToAgents");
    await click(createButton(view)!);
    expect(minted).toEqual([
      {
        name: "Script",
        expiresInDays: 30,
        limits: API_TOKEN_PRESETS.talkToAgents,
      },
    ]);
  });
});
