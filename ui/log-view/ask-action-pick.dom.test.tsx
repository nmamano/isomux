// The ask cards whose target the member's own lists tell (task 557ce78d): a
// chat or place to route, and a device whose push goes off. The card is there
// before the lists are, and the cards below it must not move when they arrive.
//
// What this freezes, for each of the four kinds:
//   - the name line has the menu's height from the first draw, for the member;
//   - several matches are a menu in that line that chooses nothing, one match
//     is plain text, and Apply is the same button all the time;
//   - no match lies over the foot, whose lines and Apply keep their place but
//     cannot be used;
//   - what the office state tells already (the agent is gone, another member's
//     ask) is not hidden by it.
//
// What each choice says and what Apply sends is in the kind's own file. No
// test DOM has a layout: scripts/loading-check.sh is for the pixels.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, waitFor } = await import("@testing-library/react");
const { setApiShim, ApiError } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { resetRouteAskData } = await import("../route-ask-data.ts");
const { memberAsk, mount, seeded } =
  await import("../test-support/ask-action-fixture.tsx");
const { heldFoot, pick, pickMenu, pickValues, shows } =
  await import("../test-support/ask-pick.ts");

setShim(() => {});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
  setApiShim(null);
});

const ID = "pick0001";
const BOT = "1100000000000000001";
const GUILD = "1200000000000000001";
const NAMES = ["Akido A", "Akido B"];
type Answers = Record<string, unknown>;
interface Kind {
  kind: string;
  step: Record<string, unknown>;
  // The lists of a member with `count` targets of the name.
  office: (count: number) => Answers;
  // The value of the choice for the i-th target.
  value: (i: number) => string;
  none: string;
  shell?: string;
}
// t1 is an agent with a shell, so each route card has its warning.
const KINDS: Kind[] = [
  {
    kind: "whatsapp-route",
    step: { chatName: "akido", agentId: "t1" },
    office: (count) => ({
      "/api/whatsapp/routes": [],
      "/api/whatsapp/chats": NAMES.slice(0, count).map((name, i) => ({
        chat: `12036300000000000${i}@g.us`,
        name,
        group: true,
      })),
    }),
    value: (i) => `12036300000000000${i}@g.us`,
    none: "wa-none",
    shell: "wa-shell",
  },
  {
    kind: "discord-route",
    step: { placeName: "akido", agentId: "t1" },
    office: (count) => ({
      "/api/discord/routes": [],
      "/api/discord": [
        {
          id: BOT,
          name: "Bot",
          addedAt: 1,
          status: { state: "connected" },
          inviteUrl: "https://discord.com/oauth2/authorize",
        },
      ],
      [`/api/discord/bots/${BOT}/guilds`]: [
        {
          id: GUILD,
          name: "Server",
          channels: NAMES.slice(0, count).map((name, i) => ({
            id: `130000000000000000${i}`,
            name,
            kind: "text",
            parentId: null,
          })),
        },
      ],
    }),
    value: (i) => `${BOT}:channel:130000000000000000${i}`,
    none: "dc-none",
    shell: "dc-shell",
  },
  {
    kind: "telegram-route",
    step: { chatName: "akido", agentId: "t1" },
    office: (count) => ({
      "/api/telegram/routes": [],
      "/api/telegram/chats": NAMES.slice(0, count).map((title, i) => ({
        chat: `-10010${i}`,
        type: "supergroup",
        title,
        lastAt: 1,
      })),
    }),
    value: (i) => `-10010${i}`,
    none: "tg-none",
    shell: "tg-shell",
  },
  {
    kind: "push-device-off",
    step: { device: "akido" },
    office: (count) => ({
      "/api/users/Morgan/push-devices": {
        publicKey: "k",
        devices: NAMES.slice(0, count).map((label, i) => ({
          id: `dev-${i}`,
          label,
          createdAt: 1,
        })),
      },
    }),
    value: (i) => `dev-${i}`,
    none: "push-none",
  },
];

// Every list waits for arrive(). An answer that is an Error is thrown.
let gets: string[] = [];
let posts: unknown[] = [];
let waiting: { path: string; answer: (v: unknown) => void }[] = [];
beforeEach(() => {
  resetRouteAskData();
  gets = [];
  posts = [];
  waiting = [];
  setApiShim(async (method, path, body) => {
    if (method !== "GET") {
      posts.push(body);
      return undefined;
    }
    gets.push(path);
    const value = await new Promise((answer) => waiting.push({ path, answer }));
    if (value instanceof Error) throw value;
    return value;
  });
});
async function arrive(answers: Answers) {
  for (let round = 0; waiting.length > 0 && round < 5; round++) {
    const now = waiting;
    waiting = [];
    await act(async () => {
      for (const { path, answer } of now) answer(answers[path]);
      await new Promise((r) => setTimeout(r, 5));
    });
  }
}

// The card as Morgan (u1) sees it before any list arrives; `memberUserId` is
// who the ask is for.
async function card(k: Kind, over: object = {}, memberUserId = "u1") {
  const step = { kind: k.kind, ...k.step, ...over };
  const m = await mount([{ ...memberAsk(ID, step), memberUserId } as never]);
  await act(async () => {
    seeded({
      type: "session_context",
      context: {
        userId: "u1",
        username: "Morgan",
        role: "owner",
        currentSessionPrefix: "abcd1234",
      },
    } as never);
  });
  const block = () => m.block(ID)!;
  const q = (mark: string) =>
    block().querySelector<HTMLElement>(`[data-ask-action-${mark}]`);
  return { block, q, apply: () => m.apply(ID) };
}
type Card = Awaited<ReturnType<typeof card>>;
const nameLine = (c: Card) => ({
  held: c.q("menu-line") !== null,
  menu: pickMenu(c.block()) !== null,
});
// The foot is there for its height alone: unseen, unread and unusable.
function expectHeldFoot(c: Card, k: Kind, apply: HTMLButtonElement) {
  expect(c.apply() === apply).toBe(true);
  expect(apply.disabled).toBe(true);
  const foot = heldFoot(apply)!;
  expect([foot?.style.visibility, foot?.getAttribute("aria-hidden")]).toEqual([
    "hidden",
    "true",
  ]);
  if (k.shell) expect(foot.contains(c.q(k.shell))).toBe(true);
}

describe.each(KINDS)("$kind", (k) => {
  it("several matches: a menu in the line that was held for it, with nothing chosen, and the same Apply", async () => {
    const c = await card(k);
    expect(nameLine(c)).toEqual({ held: true, menu: false });
    expect(waiting.length).toBeGreaterThan(0);
    const apply = c.apply()!;
    expect([apply.disabled, shows(apply)]).toEqual([true, true]);

    await arrive(k.office(2));
    expect(nameLine(c)).toEqual({ held: true, menu: true });
    const menu = pickMenu(c.block())!;
    expect(c.q("menu-line")!.contains(menu)).toBe(true);
    expect(pickValues(c.block())).toEqual([k.value(0), k.value(1)]);
    // The prompt, which names the menu too and is no choice.
    const [prompt] = menu.options;
    expect([menu.value, prompt.value, prompt.disabled]).toEqual(["", "", true]);
    expect(prompt.textContent!.trim()).not.toBe("");
    expect(menu.getAttribute("aria-label")).toBe(prompt.textContent);
    expect(c.apply() === apply).toBe(true);
    expect([apply.disabled, shows(apply)]).toEqual([true, true]);

    await act(async () => pick(c.block(), k.value(1)));
    expect(menu.value).toBe(k.value(1));
    expect(c.apply() === apply).toBe(true);
    expect(apply.disabled).toBe(false);
  });

  it("one match: its name as text in the same line, and the same Apply, now on", async () => {
    const c = await card(k);
    const apply = c.apply()!;
    await arrive(k.office(1));
    expect(nameLine(c)).toEqual({ held: true, menu: false });
    expect(c.q("menu-line")!.textContent).toContain(NAMES[0]);
    expect(c.apply() === apply).toBe(true);
    expect([apply.disabled, shows(apply)]).toEqual([false, true]);
    if (k.shell) expect(shows(c.q(k.shell))).toBe(true);
    expect(c.q("refusal") === null).toBe(true);
  });

  it("no match: the refusal lies over the foot, which keeps its place", async () => {
    const c = await card(k);
    const apply = c.apply()!;
    await arrive(k.office(0));
    const refusal = c.q("refusal");
    expect(refusal === null).toBe(false);
    expect(shows(refusal)).toBe(true);
    // One line says it, in the look of a blocker.
    expect([
      c.block().querySelectorAll("[data-ask-action-blocker]").length,
      c.q(k.none) !== null,
      c.q("blocker")?.textContent,
    ]).toEqual([1, true, refusal!.textContent!]);
    expect(refusal!.textContent).toContain("akido");
    expect(nameLine(c)).toEqual({ held: true, menu: false });
    expectHeldFoot(c, k, apply);
    fireEvent.click(apply);
    expect(posts).toEqual([]);
  });

  it("another member's ask: no line held for a menu, no refusal and no Apply", async () => {
    const c = await card(k, {}, "u2");
    await act(() => new Promise<void>((r) => setTimeout(r, 10)));
    expect(gets).toEqual([]);
    expect(nameLine(c)).toEqual({ held: false, menu: false });
    expect(c.q("refusal") === null).toBe(true);
    expect(c.apply() === null).toBe(true);
  });
});

// MUTANT: a refusal that wins over `gone` tells the member to look for the
// chat, when it is the agent that is out of reach.
it.each(KINDS.filter((k) => k.shell))(
  "$kind to an agent out of reach says so before and after the read, whatever matches",
  async (k) => {
    for (const count of [0, 1, 2]) {
      resetRouteAskData();
      const c = await card(k, { agentId: "ghost" });
      const state = () => ({
        gone: c.block().hasAttribute("data-ask-action-gone"),
        blockers: c.block().querySelectorAll("[data-ask-action-blocker]")
          .length,
        refusal: c.q("refusal") !== null,
        apply: c.apply() !== null,
      });
      const outOfReach = {
        gone: true,
        blockers: 1,
        refusal: false,
        apply: false,
      };
      expect(state()).toEqual(outOfReach);
      await arrive(k.office(count));
      expect(state()).toEqual(outOfReach);
      const { cleanup } = await import("@testing-library/react");
      cleanup();
    }
  },
);

const [WHATSAPP, , , PUSH] = KINDS;

it("push off shows the loading dots in the name's place until its devices are read, also when they cannot be", async () => {
  const dots = (c: Card) =>
    c.q("menu-line")!.querySelector("[data-loading-dots]") !== null;
  const c = await card(PUSH);
  expect(dots(c)).toBe(true);
  const apply = c.apply()!;
  await arrive({
    "/api/users/Morgan/push-devices": new ApiError(500, "internal", "No."),
  });
  expect(dots(c)).toBe(false);
  // Not "none of your devices": nobody knows.
  expect([shows(c.q("refusal")), c.q(PUSH.none) === null]).toEqual([
    true,
    true,
  ]);
  expectHeldFoot(c, PUSH, apply);
});

// A direct chat gives the agent every message, whatever its ask or its row
// says (server/whatsapp/inbound.ts), so the row of the trigger is there for
// every chat, and before the card knows which one it is.
describe("whatsapp-route: whose messages the agent gets", () => {
  const chat = (i: number, group: boolean) => ({
    chat: group
      ? `12036300000000000${i}@g.us`
      : `44770090012${i}@s.whatsapp.net`,
    name: `Akido ${i}`,
    group,
  });
  const rowOf = (c: ReturnType<typeof chat>, trigger?: string) => ({
    id: "r1",
    ...c,
    agentId: "a1",
    ...(trigger ? { trigger } : {}),
    createdAt: 1,
  });
  const GROUP = chat(1, true);
  const DIRECT = chat(2, false);
  const row = (c: Card) =>
    c.block().querySelector<HTMLElement>('[data-ask-action-key="trigger"]');
  const values = (c: Card) => [
    row(c)?.dataset.askActionCurrent ?? null,
    row(c)?.dataset.askActionRequested ?? null,
  ];

  it.each<
    [
      what: string,
      trigger: string | undefined,
      chats: ReturnType<typeof chat>[],
      rows: object[],
      requested: string,
      // What the card may show as the value of now.
      current: (string | null)[],
    ]
  >([
    ["a group", undefined, [GROUP], [], "mention", [null]],
    ["a group, all named", "all", [GROUP], [], "all", [null]],
    [
      "a group with a row",
      undefined,
      [GROUP],
      [rowOf(GROUP, "all")],
      "mention",
      ["all"],
    ],
    ["a direct chat", undefined, [DIRECT], [], "all", [null]],
    ["a direct chat, mentions named", "mention", [DIRECT], [], "all", [null]],
    [
      "a direct chat with a row",
      undefined,
      [DIRECT],
      [rowOf(DIRECT)],
      "all",
      [null, "all"],
    ],
    ["groups alone", undefined, [GROUP, chat(3, true)], [], "mention", [null]],
    [
      "direct chats alone",
      undefined,
      [DIRECT, chat(4, false)],
      [],
      "all",
      [null],
    ],
  ])("%s", async (_what, trigger, chats, rows, requested, current) => {
    const c = await card(WHATSAPP, trigger ? { trigger } : {});
    // The row holds its place while nobody knows, and says no value that the
    // read can take back.
    expect(row(c) === null).toBe(false);
    expect(row(c)!.querySelector("[data-ask-action-loading]") !== null).toBe(
      true,
    );
    await arrive({
      "/api/whatsapp/chats": chats,
      "/api/whatsapp/routes": rows,
    });
    expect(row(c)!.querySelector("[data-ask-action-loading]") === null).toBe(
      true,
    );
    const [now, next] = values(c);
    expect(next).toBe(requested);
    expect(current).toContain(now);
  });

  it("a group and a direct chat: neither value, until the pick", async () => {
    const c = await card(WHATSAPP);
    await arrive({
      "/api/whatsapp/chats": [GROUP, DIRECT],
      "/api/whatsapp/routes": [],
    });
    expect(row(c) === null).toBe(false);
    expect(["all", "mention"]).not.toContain(values(c)[1]);
    await act(async () => pick(c.block(), DIRECT.chat));
    expect(values(c)).toEqual([null, "all"]);
    await act(async () => pick(c.block(), GROUP.chat));
    expect(values(c)).toEqual([null, "mention"]);
  });

  it("no match: the row stays", async () => {
    const c = await card(WHATSAPP);
    await arrive({ "/api/whatsapp/chats": [], "/api/whatsapp/routes": [] });
    expect(c.q("refusal") === null).toBe(false);
    expect(row(c) === null).toBe(false);
  });
});

// A chat can leave the list while the card is open: the next read is of
// another card's mount.
it("a pick that a later read no longer has is no pick", async () => {
  const c = await card(WHATSAPP);
  await arrive(WHATSAPP.office(2));
  await act(async () => pick(c.block(), WHATSAPP.value(0)));
  expect(c.apply()!.disabled).toBe(false);
  const { loadWhatsAppRouteData } = await import("../route-ask-data.ts");
  await act(async () => loadWhatsAppRouteData("u1"));
  const other = (i: number) => ({
    chat: `12036300000000001${i}@g.us`,
    name: `Akido new ${i}`,
    group: true,
  });
  await arrive({
    "/api/whatsapp/chats": [other(0), other(1)],
    "/api/whatsapp/routes": [],
  });
  await waitFor(() =>
    expect(pickValues(c.block())).toEqual([other(0).chat, other(1).chat]),
  );
  expect(pickMenu(c.block())!.value).toBe("");
  expect(c.apply()!.disabled).toBe(true);
});
