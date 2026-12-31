// What the card of a route ask says of the agent's right in the chat (task
// eea114cc): Read only, drafts, or sends by itself, on one row in every app.
// An ask that names no right keeps the right that the picked chat has, and a
// new chat is Read only: until the card knows the chat, it guesses neither.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { render, waitFor } = await import("@testing-library/react");
const { useEffect } = await import("react");
const { StoreProvider, useDispatch } = await import("../store.tsx");
const { setApiShim } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { AsksStack } = await import("./AsksStack.tsx");
const { resetRouteAskData } = await import("../route-ask-data.ts");
const { pick, pickValues } = await import("../test-support/ask-pick.ts");
type AskEntry = import("../../shared/types.ts").AskEntry;

const NOW = Date.now();
const AGENTS = ["a1", "a2"].map(
  (id) =>
    ({
      id,
      name: id,
      roomId: "r1",
      desk: 0,
      access: "office",
      userId: "u1",
    }) as never,
);
const MEMBERS = ["u1", "u2"].map((id) => ({
  id,
  name: `Member ${id}`,
  role: "member",
  avatarColor: "#336699",
  avatarVariant: "classic",
  createdAt: NOW,
})) as never[];

setShim(() => {});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
  setApiShim(null);
});

let answers: Record<string, unknown> = {};
let gets: string[] = [];
beforeEach(() => {
  // The cards' lists are held per process (ui/route-ask-data.ts).
  resetRouteAskData();
  answers = {};
  gets = [];
  setApiShim(async (method, path) => {
    if (method === "GET") gets.push(path);
    return answers[path];
  });
});

function Seed({
  entries,
  children,
}: {
  entries: AskEntry[];
  children: React.ReactNode;
}) {
  const dispatch = useDispatch();
  useEffect(() => {
    dispatch({
      type: "session_context",
      context: {
        userId: "u1",
        username: "Member u1",
        role: "owner",
        currentSessionPrefix: "abcd1234",
      } as never,
    });
    for (const agent of AGENTS) dispatch({ type: "agent_added", agent });
    dispatch({ type: "users_list", users: MEMBERS });
    dispatch({ type: "asks_loaded", entries, revision: 0 });
  }, [dispatch, entries]);
  return <>{children}</>;
}

async function card(step: object, memberUserId = "u1") {
  const entry = {
    id: "ab000001",
    agentId: "a1",
    memberUserId,
    prompt: "Please route it.",
    createdAt: NOW,
    updatedAt: NOW,
    step,
  } as AskEntry;
  const view = render(
    <StoreProvider>
      <Seed entries={[entry]}>
        <AsksStack agentId="a1" isMobile={false} />
      </Seed>
    </StoreProvider>,
  );
  const q = (selector: string) =>
    view.container.querySelector<HTMLElement>(
      `[data-ask="ab000001"] [data-ask-action] ${selector}`,
    );
  await waitFor(() => expect(q("[data-ask-action-key]") !== null).toBe(true));
  // [the right now, the right after Apply, the hint that it needs no Send].
  const rights = () => {
    const row = q('[data-ask-action-key="rights"]');
    return row
      ? [
          row.dataset.askActionCurrent ?? null,
          row.dataset.askActionRequested ?? null,
          row.querySelector("[data-ask-action-hint]") !== null,
        ]
      : null;
  };
  const shows = (want: [string | null, string, boolean]) =>
    waitFor(() => expect(rights()).toEqual(want));
  // A dash for a right that waits for the pick, which must not take two lines.
  const dash = () =>
    q('[data-ask-action-key="rights"]')?.textContent?.endsWith("—");
  return { view, q, rights, shows, dash };
}

type Right = "read" | "draft" | "auto";
const MODE = { read: "read", draft: "ask", auto: "bot" } as const;
const FLAGS = {
  read: { readOnly: true },
  draft: {},
  auto: { sendDirect: true },
} as const;

const GUILD = "1200000000000000001";
const BOT = "1100000000000000001";
const channel = (n: number) => `130000000000000000${n}`;
const APPS = [
  {
    app: "whatsapp",
    // The chats that the card can offer, and the route of the first one.
    office: (chats: number, right: Right | null) => ({
      "/api/whatsapp/chats": Array.from({ length: chats }, (_, i) => ({
        chat: `12036300000000000${i}@g.us`,
        name: `Akido ${i}`,
        group: true,
      })),
      "/api/whatsapp/routes": right
        ? [
            {
              id: "r_1",
              chat: "120363000000000000@g.us",
              group: true,
              name: "Akido",
              agentId: "a2",
              trigger: "mention",
              createdAt: 1,
              ...FLAGS[right],
            },
          ]
        : [],
    }),
    step: { kind: "whatsapp-route", chatName: "akido", agentId: "a1" },
    right: (r: Right): object => FLAGS[r],
  },
  {
    app: "discord",
    office: (places: number, right: Right | null) => ({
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
          channels: Array.from({ length: places }, (_, i) => ({
            id: channel(i),
            name: `akido-${i}`,
            kind: "text",
            parentId: null,
          })),
        },
      ],
      "/api/discord/routes": right
        ? [
            {
              id: "d_1",
              botId: BOT,
              guildId: GUILD,
              scope: "channel",
              targetId: channel(0),
              name: "akido-0",
              agentId: "a2",
              trigger: "mention",
              replyMode: MODE[right],
              createdAt: 1,
            },
          ]
        : [],
    }),
    step: { kind: "discord-route", placeName: "akido", agentId: "a1" },
    right: (r: Right): object => ({ replyMode: MODE[r] }),
  },
  {
    app: "telegram",
    office: (chats: number, right: Right | null) => ({
      "/api/telegram/chats": Array.from({ length: chats }, (_, i) => ({
        chat: `-10010${i}`,
        type: "supergroup",
        title: `Akido ${i}`,
        lastAt: 1,
      })),
      "/api/telegram/routes": right
        ? [
            {
              id: "t_1",
              chat: "-100100",
              name: "Akido",
              agentId: "a2",
              replyMode: MODE[right],
              createdAt: 1,
            },
          ]
        : [],
    }),
    step: { kind: "telegram-route", chatName: "akido", agentId: "a1" },
    right: (r: Right): object => ({ replyMode: MODE[r] }),
  },
];
const RIGHTS = ["read", "draft", "auto"] as const;

for (const { app, office, step, right } of APPS)
  describe(`${app}-route: the right`, () => {
    it("one that the ask names, beside the right that the chat has now", async () => {
      // Drafts on WhatsApp is the step with no field at all, which is also how
      // a step from before Read only looks.
      for (const [now, next] of [
        [null, "read"],
        [null, "auto"],
        ["read", "draft"],
        ["draft", "auto"],
        ["auto", "read"],
      ] as const) {
        resetRouteAskData();
        answers = office(1, now);
        const c = await card({ ...step, ...right(next) });
        await c.shows([now, next, next === "auto"]);
        c.view.unmount();
      }
    });

    it("one from before Read only, with no right and no mark, means drafts", async () => {
      answers = office(1, "auto");
      const c = await card(step);
      await c.shows(["auto", "draft", false]);
    });

    it("none named: the chat keeps its own, and a new chat is Read only", async () => {
      for (const now of RIGHTS) {
        resetRouteAskData();
        answers = office(1, now);
        const c = await card({ ...step, keepRight: true });
        // The member sees that the other agent gets it too.
        await c.shows([now, now, now === "auto"]);
        c.view.unmount();
      }
      resetRouteAskData();
      answers = office(1, null);
      const c = await card({ ...step, keepRight: true });
      await c.shows([null, "read", false]);
    });

    it("none named and no chat picked yet: a dash, until the pick", async () => {
      answers = office(2, "auto");
      const c = await card({ ...step, keepRight: true });
      await waitFor(() => expect(pickValues(c.view.container)).toHaveLength(2));
      expect(c.rights()).toEqual([null, "keep", false]);
      expect(c.dash()).toBe(true);
      const [first, second] = pickValues(c.view.container);
      pick(c.view.container, second);
      await c.shows([null, "read", false]);
      expect(c.dash()).toBe(false);
      pick(c.view.container, first);
      await c.shows(["auto", "auto", true]);
    });

    it("none named, for a viewer who is not its member: it says that the right stays, and no read of the member's chats", async () => {
      answers = office(1, "auto");
      const c = await card({ ...step, keepRight: true }, "u2");
      await c.shows([null, "keep", false]);
      expect(c.dash()).toBe(false);
      expect(gets.filter((path) => path.startsWith(`/api/${app}`))).toEqual([]);
    });
  });

// A change of one route: WhatsApp has two fields for the one right.
describe("messaging-route: the right", () => {
  const ROUTE = {
    whatsapp: "r_1",
    discord: "d_1",
    telegram: "t_1",
  } as Record<string, string>;

  for (const { app, office } of APPS)
    it(`${app}: one row, with what the route has after Apply`, async () => {
      const sets: [Right, object, Right][] =
        app === "whatsapp"
          ? [
              ["read", { readOnly: false }, "draft"],
              ["read", { readOnly: false, sendDirect: false }, "draft"],
              ["read", { sendDirect: true }, "auto"],
              ["auto", { sendDirect: false }, "draft"],
              ["auto", { readOnly: true }, "read"],
            ]
          : [
              ["read", { replyMode: "ask" }, "draft"],
              ["draft", { replyMode: "bot" }, "auto"],
              ["auto", { replyMode: "read" }, "read"],
            ];
      for (const [now, set, next] of sets) {
        resetRouteAskData();
        answers = office(1, now);
        const c = await card({
          kind: "messaging-route",
          app,
          routeId: ROUTE[app],
          set,
        });
        await c.shows([now, next, next === "auto"]);
        for (const key of ["replyMode", "sendDirect", "readOnly"])
          expect([key, c.q(`[data-ask-action-key="${key}"]`) !== null]).toEqual(
            [key, false],
          );
        c.view.unmount();
      }
    });
});
