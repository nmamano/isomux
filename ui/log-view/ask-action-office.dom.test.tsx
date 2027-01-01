// Action asks, part 5 (task e3d1bc63): the cards of a member's removal,
// restore and delete for good, the office update, and the storage prune and
// compress. One rule picks the clicks for every kind: the card has no Undo,
// so a destructive Apply asks again before it runs (a prune after its
// preview); the others run on the first click. The other kinds'
// cards are in the other ui/log-view/ask-action*.dom.test.tsx files; this
// file keeps those under the DOM time cap.
import { afterAll, beforeEach, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import {
  asData,
  dataChips,
  sentenceValues,
} from "../test-support/data-values.ts";

setUpDomTestFile();

const { act, render, fireEvent, createEvent, waitFor } =
  await import("@testing-library/react");
const { useEffect } = await import("react");
const { StoreProvider, useDispatch } = await import("../store.tsx");
const { setApiShim, ApiError } = await import("../api.ts");
const { missingWarningLines } =
  await import("../test-support/app-public-warning.ts");
const { setShim, connect } = await import("../ws.ts");
const { AsksStack } = await import("./AsksStack.tsx");
const { OWN_CHANGES_POLL_MS } = await import("../components/OwnChanges.tsx");
const { en } = await import("../../shared/i18n/en.ts");
const { freezeLook, frozenLook, liveLook } =
  await import("../test-support/ask-freeze.ts");
type AskEntry = import("../../shared/types.ts").AskEntry;

const NOW = Date.now();
const ASKER = {
  id: "a1",
  name: "Asker",
  roomId: "r1",
  desk: 0,
  access: "standard",
  userId: "u2",
} as never;

setShim(() => {});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
});

let posts: string[] = [];
// The body of each POST, in the order of `posts`.
let postBodies: unknown[] = [];
let answer: (path: string) => Promise<unknown> = async () => undefined;
let read: (path: string) => unknown = () => undefined;
beforeEach(() => {
  posts = [];
  postBodies = [];
  answer = async () => undefined;
  read = () => undefined;
  setApiShim(async (method, path, body) => {
    if (method === "POST") {
      posts.push(path);
      postBodies.push(body);
      return answer(path);
    }
    return read(path);
  });
});
afterAll(() => setApiShim(null));

// Morgan (u1, the member the asks are for) and Dana (u3) are office owners;
// Casey (u2) is the asking agent's manager, in Studio.
const member = (
  id: string,
  name: string,
  role: "owner" | "member",
  allowedRooms: string[] = [],
) =>
  ({
    id,
    name,
    role,
    allowedRooms,
    notifRooms: [],
    pushRooms: [],
    hidden: [],
    order: [],
    tucked: [],
    memberPrompt: null,
    language: "en",
    createdAt: NOW,
    avatarColor: "#336699",
    avatarVariant: "classic",
  }) as never;
const MEMBERS = [
  member("u1", "Morgan", "owner"),
  member("u2", "Casey", "member", ["r1"]),
  member("u3", "Dana", "owner"),
];
const ROOMS = [
  { id: "r1", name: "Studio" },
  { id: "r2", name: "Garden" },
] as never[];

let seeded: ReturnType<typeof useDispatch> = () => {};
function Seed({
  entries,
  children,
}: {
  entries: AskEntry[];
  children: React.ReactNode;
}) {
  const dispatch = useDispatch();
  useEffect(() => {
    seeded = dispatch;
    dispatch({ type: "agent_added", agent: ASKER });
    dispatch({ type: "users_admin_list", users: MEMBERS });
    for (const room of ROOMS) dispatch({ type: "room_created", room });
    dispatch({ type: "all_rooms_list", rooms: ROOMS });
    dispatch({ type: "asks_loaded", entries, revision: 0 });
  }, [dispatch, entries]);
  return <>{children}</>;
}

async function mount(entries: AskEntry[]) {
  const view = render(
    <StoreProvider>
      <Seed entries={entries}>
        <AsksStack agentId="a1" isMobile={false} />
      </Seed>
    </StoreProvider>,
  );
  await waitFor(() =>
    expect(view.container.querySelectorAll("[data-ask]").length).toBe(
      entries.length,
    ),
  );
  const card = (id: string) =>
    view.container.querySelector<HTMLElement>(`[data-ask="${id}"]`)!;
  const block = (id: string) =>
    card(id).querySelector<HTMLElement>("[data-ask-action]");
  const apply = (id: string) =>
    card(id).querySelector<HTMLButtonElement>("[data-ask-action-apply]");
  return { view, card, block, apply };
}

const memberAsk = (id: string, step: Record<string, unknown>): AskEntry =>
  ({
    id,
    agentId: "a1",
    memberUserId: "u1",
    prompt: "Please do this.",
    createdAt: NOW,
    updatedAt: NOW,
    step,
  }) as AskEntry;
const results = (view: { container: HTMLElement }) =>
  [...view.container.querySelectorAll<HTMLElement>("[data-ask-result]")].map(
    (el) => el.dataset.askResult,
  );
const REMOVED = {
  members: [
    {
      user: {
        id: "u4",
        name: "Riley",
        role: "member",
        allowedRooms: [],
        createdAt: NOW,
      },
      removedAt: NOW - 86400000,
      expiresAt: NOW + 29 * 86400000,
      removedBy: "Morgan",
      heirId: "u1",
      heirName: "Morgan",
    },
  ],
};
const readRemoved = (path: string) =>
  path === "/api/removed-members" ? REMOVED : undefined;
const PRUNE_STEP = {
  kind: "storage-prune",
  target: "transcripts",
  olderThanDays: 30,
  keepPerAgent: 2,
};
const PREVIEW = {
  plan: {
    target: "transcripts",
    policy: { olderThanDays: 30, keepPerAgent: 2 },
    candidates: [
      { path: "agent-ghost/a.jsonl", agentId: "agent-ghost", bytes: 10 },
      { path: "agent-ghost/b.jsonl", agentId: "agent-ghost", bytes: 20 },
      { path: "agent-ghost/c.jsonl", agentId: "agent-ghost", bytes: 30 },
    ],
    bytes: 60,
    skipped: [],
  },
  applied: null,
};
const isConfirm = (button: HTMLButtonElement | null) =>
  !!button && button.hasAttribute("data-ask-action-confirm");

// Every destructive kind asks again (Nil's UI rule in AGENTS.md,
// 2026-11-05). Each pair is the ask id and its step; the prune is apart, as
// its first click is a preview.
const ASKS_AGAIN = [
  ["con00001", { kind: "member-remove", userId: "u2" }],
  ["con00002", { kind: "member-purge", userId: "u4" }],
  ["con00003", { kind: "member-sessions", userId: "u2" }],
  ["con00004", { kind: "sign-in-links-revoke", userId: "u2" }],
  [
    "con00005",
    { kind: "api-token-revoke", tokenId: "aaaa000000000001", userId: "u1" },
  ],
  // A restart: it cuts every turn in flight, and no way goes back.
  ["con00006", { kind: "office-update", tag: "v2026.11.2" }],
  // Casey out of Studio.
  [
    "con00007",
    { kind: "member-room", userId: "u2", roomId: "r1", grant: false },
  ],
  // Dana, an owner, made a member.
  ["con00008", { kind: "member-role", userId: "u3", role: "member" }],
  // One of Casey's sessions (task 43b67f3a).
  [
    "con00010",
    { kind: "session-revoke", userId: "u2", sessionPrefix: "7Tqn6nKy" },
  ],
  // An app that strangers may open (task 505d8d4f).
  ["con00011", { kind: "app-public", name: "habits", appCreatedAt: 1 }],
] as const;
// The other side of the same kinds: a grant and a promote take nothing away.
const ONE_CLICK = [
  // Casey into Garden.
  [
    "one00001",
    { kind: "member-room", userId: "u2", roomId: "r2", grant: true },
  ],
  // Casey made an owner.
  ["one00002", { kind: "member-role", userId: "u2", role: "owner" }],
] as const;
// The card of each step, in one mount: the DOM time cap.
const mountSteps = (steps: readonly (readonly [string, object])[]) =>
  mount(steps.map(([id, step]) => memberAsk(id, { ...step })));

it("an Apply that destroys something asks again: the first click runs nothing, the second posts the run once", async () => {
  read = readRemoved;
  const { view, apply } = await mountSteps(ASKS_AGAIN);
  for (const [id] of ASKS_AGAIN) {
    await waitFor(() => expect(apply(id), id).not.toBe(null));
    expect([id, isConfirm(apply(id))]).toEqual([id, false]);
    posts = [];
    await act(async () => {
      fireEvent.click(apply(id)!);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(posts, `${id} first click`).toEqual([]);
    expect([id, isConfirm(apply(id))]).toEqual([id, true]);
    await act(async () => {
      fireEvent.click(apply(id)!);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(posts, `${id} second click`).toEqual([`/api/asks/${id}/action`]);
  }
  view.unmount();
});

// Nil's demand (task 505d8d4f): the owner reads the same warning on the card
// as in the dialog of the Apps page (AppsView.public.dom.test.tsx).
// So also what a break-out reaches for an owner with their own OS user (task
// b7fb422c). The ask brings that sentence, so the card draws it at once and
// Apply does not wait (task 1c8c1934).
const publicAsk = (id: string, name: string, appOsUser?: string) => ({
  ...memberAsk(id, { kind: "app-public", name, appCreatedAt: 1 }),
  ...(appOsUser ? { appOsUser } : {}),
});
const reachOf = (block: HTMLElement | null) =>
  block!.querySelector<HTMLElement>("[data-app-public-reach]")?.dataset
    .appPublicReach;
const listed = (name: string, osUser?: string) => ({
  name,
  createdAt: 1,
  ...(osUser ? { osUser } : {}),
});

it("an app-public card names the app, shows the whole warning at once with Apply on, and then follows the apps list", async () => {
  const answers: ((apps: unknown) => void)[] = [];
  read = (path) =>
    path === "/api/apps"
      ? new Promise((resolve) => answers.push(resolve))
      : undefined;
  const { view, block, apply } = await mount([
    publicAsk("pub00001", "habits", "shared"),
    publicAsk("pub00002", "notes", "own"),
    publicAsk("pub00003", "plain"),
  ]);
  const ids = ["pub00001", "pub00002", "pub00003"];
  const reaches = () => ids.map((id) => reachOf(block(id)) ?? "-");
  // Enabling: every card asked for the list, and none has it.
  expect(answers).toHaveLength(3);
  expect(block("pub00001")!.textContent).toContain("habits");
  expect(
    missingWarningLines(
      block("pub00001")!.querySelector<HTMLElement>(
        "[data-app-public-warning]",
      )!,
    ),
  ).toEqual([]);
  expect(reaches()).toEqual(["shared", "own", "-"]);
  expect(ids.map((id) => apply(id)!.disabled)).toEqual([false, false, false]);
  // The owner's OS user changed after the ask came.
  await act(async () => {
    for (const land of answers)
      land([listed("habits", "root"), listed("notes"), listed("plain")]);
  });
  await waitFor(() => expect(reaches()).toEqual(["root", "-", "-"]));
  view.unmount();
});

it("an app-public card keeps the ask's sentence when the apps list fails, and reads the list again when the ask's value changes", async () => {
  let reads = 0;
  let apps: unknown[] | null = null;
  read = (path) => {
    if (path !== "/api/apps") return undefined;
    reads += 1;
    if (!apps) throw new Error("offline");
    return apps;
  };
  const { view, block, apply } = await mount([
    publicAsk("pub00004", "habits", "own"),
  ]);
  await act(async () => {});
  expect([reads, reachOf(block("pub00004"))]).toEqual([1, "own"]);
  expect(apply("pub00004")!.disabled).toBe(false);
  const push = (appOsUser: string) =>
    act(async () =>
      seeded({
        type: "ask_upserted",
        entry: publicAsk("pub00004", "habits", appOsUser) as never,
      }),
    );
  // A member joined the OS user, then it could become root: each time the
  // list the card holds is older than the ask.
  for (const reach of ["shared", "root"]) {
    apps = [listed("habits", reach)];
    await push(reach);
    await waitFor(() => expect(reachOf(block("pub00004"))).toBe(reach));
  }
  expect(reads).toBe(3);
  view.unmount();
});

it("a room grant and a promote run on the first click", async () => {
  const { view, apply } = await mountSteps(ONE_CLICK);
  for (const [id] of ONE_CLICK) {
    expect(apply(id), id).not.toBe(null);
    posts = [];
    await act(async () => {
      fireEvent.click(apply(id)!);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(posts, id).toEqual([`/api/asks/${id}/action`]);
  }
  view.unmount();
});

// As on the page: the second click must follow the first, so a click that
// lands later, after the member moved on, runs nothing for good. The confirm
// takes the focus: a click does not focus a button in every browser (Safari),
// and a prune's button is disabled during its preview, which drops the focus
// with no blur (Chrome, seen with a real mouse). Without the focus, no blur
// ever ends the confirm. The armed button's mousedown keeps that focus:
// Safari clears the focus on a mousedown on a button, and that blur would end
// the confirm before the second click lands (task 418887d8).
it("each confirm takes the focus, keeps it on a mousedown on Apply, and ends when the Apply button loses it: the next click asks again and runs nothing", async () => {
  read = readRemoved;
  answer = async () => PREVIEW;
  const steps = [...ASKS_AGAIN, ["con00009", PRUNE_STEP]] as const;
  const { view, apply } = await mountSteps(steps);
  // Whether the mousedown keeps the focus where it is.
  const keepsFocus = (button: HTMLButtonElement) => {
    const ev = createEvent.mouseDown(button);
    fireEvent(button, ev);
    return ev.defaultPrevented;
  };
  for (const [id] of steps) {
    await waitFor(() => expect(apply(id), id).not.toBe(null));
    // Not armed: the mousedown does what a browser does.
    expect([id, isConfirm(apply(id)), keepsFocus(apply(id)!)]).toEqual([
      id,
      false,
      false,
    ]);
    await act(async () => {
      fireEvent.click(apply(id)!);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect([id, isConfirm(apply(id))]).toEqual([id, true]);
    expect(
      document.activeElement?.closest("[data-ask]")?.getAttribute("data-ask"),
      id,
    ).toBe(id);
    expect(
      document.activeElement?.hasAttribute("data-ask-action-apply"),
      id,
    ).toBe(true);
    expect([id, keepsFocus(apply(id)!), isConfirm(apply(id))]).toEqual([
      id,
      true,
      true,
    ]);
    await act(async () => {
      fireEvent.blur(apply(id)!);
    });
    expect([id, isConfirm(apply(id))]).toEqual([id, false]);
    await act(async () => {
      fireEvent.click(apply(id)!);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(posts, id).not.toContain(`/api/asks/${id}/action`);
    // Leave the card idle for the next one.
    await act(async () => {
      fireEvent.blur(apply(id)!);
    });
  }
  view.unmount();
});

it("a member-remove card of the member the ask is for says Apply removes them; another member's does not", async () => {
  const { view, block } = await mount([
    memberAsk("del00002", { kind: "member-remove", userId: "u1" }),
    memberAsk("del00003", { kind: "member-remove", userId: "u2" }),
  ]);
  expect(
    ["del00002", "del00003"].map((id) =>
      block(id)!.hasAttribute("data-ask-action-self"),
    ),
  ).toEqual([true, false]);
  view.unmount();
});

it("a restore or purge card names the removed member; one no longer in Removed members is marked gone with no Apply", async () => {
  read = readRemoved;
  const { view, block, apply } = await mount([
    memberAsk("del00004", {
      kind: "member-restore",
      userId: "u4",
      agents: true,
    }),
    memberAsk("del00005", { kind: "member-purge", userId: "u4" }),
    memberAsk("del00006", { kind: "member-purge", userId: "u9" }),
  ]);
  await waitFor(() =>
    expect(block("del00004")!.textContent).toContain("Riley"),
  );
  expect(block("del00005")!.textContent).toContain("Riley");
  await waitFor(() =>
    expect(block("del00006")!.hasAttribute("data-ask-action-gone")).toBe(true),
  );
  expect(apply("del00006")).toBe(null);
  expect(apply("del00004")).not.toBe(null);
  // A restore loses nothing: one click runs it.
  await act(async () => {
    fireEvent.click(apply("del00004")!);
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(posts).toEqual(["/api/asks/del00004/action"]);
  view.unmount();
});

// Task 7075171e: the names in a restore card's sentences are data, the
// dates plain. Something passed to the heir, so each restore has its agents
// line: moved back, or kept by the heir.
it("a restore card shows who removed the member and the heir as data", async () => {
  const [entry] = REMOVED.members;
  read = (path) =>
    path === "/api/removed-members"
      ? {
          members: [
            {
              ...entry,
              heirId: "u2",
              heirName: "Casey",
              passed: { agents: 1, apps: 0, schedules: 0, webhooks: 0 },
            },
          ],
        }
      : undefined;
  const { view, block } = await mount([
    memberAsk("res00001", {
      kind: "member-restore",
      userId: "u4",
      agents: true,
    }),
    memberAsk("res00002", {
      kind: "member-restore",
      userId: "u4",
      agents: false,
    }),
  ]);
  await waitFor(() =>
    expect(block("res00002")!.textContent).toContain("Casey"),
  );
  expect(block("res00001")!.textContent).toContain("Casey");
  for (const id of ["res00001", "res00002"])
    expect(dataChips(block(id))).toEqual(["Morgan", "Casey"]);
  view.unmount();
});

it("a storage-prune Apply previews first with the step's policy and no apply, then asks again, and only the second click posts the run", async () => {
  answer = async (path) =>
    path === "/api/storage/prune"
      ? PREVIEW
      : {
          plan: PREVIEW.plan,
          applied: { deleted: 3, bytes: 60, refused: [] },
        };
  const { view, block, apply } = await mount([
    memberAsk("sto00001", PRUNE_STEP),
  ]);
  expect(isConfirm(apply("sto00001"))).toBe(false);
  await act(async () => {
    fireEvent.click(apply("sto00001")!);
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(posts).toEqual(["/api/storage/prune"]);
  expect(postBodies).toEqual([
    { target: "transcripts", olderThanDays: 30, keepPerAgent: 2 },
  ]);
  expect(block("sto00001")!.dataset.askActionPreviewCount).toBe("3");
  expect(isConfirm(apply("sto00001"))).toBe(true);
  await act(async () => {
    fireEvent.click(apply("sto00001")!);
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(posts).toEqual(["/api/storage/prune", "/api/asks/sto00001/action"]);
  view.unmount();
});

it("a refused prune preview shows its message and runs nothing", async () => {
  answer = async () => {
    throw new ApiError(409, "queue_state_unreadable", "The queue is unread.");
  };
  const { view, card, apply } = await mount([
    memberAsk("sto00002", { ...PRUNE_STEP, target: "attachments" }),
  ]);
  await act(async () => {
    fireEvent.click(apply("sto00002")!);
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(posts).toEqual(["/api/storage/prune"]);
  expect(card("sto00002").querySelector("[role=alert]")?.textContent).toContain(
    "The queue is unread.",
  );
  expect(isConfirm(apply("sto00002"))).toBe(false);
  view.unmount();
});

it.each([
  [
    "storage-prune",
    PRUNE_STEP,
    { plan: PREVIEW.plan, applied: { deleted: 3, bytes: 60, refused: [] } },
    2,
  ],
  [
    "storage-compress",
    { kind: "storage-compress", olderThanDays: 30 },
    {
      plan: { olderThanDays: 30, candidates: [], bytes: 0, skipped: [] },
      applied: {
        compressed: 4,
        bytesBefore: 400,
        bytesAfter: 100,
        refused: [],
      },
    },
    1,
  ],
] as const)(
  "a %s run's answer stays on the stack as a result after the ask closes",
  async (_kind, step, applied, clicks) => {
    answer = async (path) =>
      path === "/api/storage/prune" ? PREVIEW : applied;
    const { view, apply } = await mount([memberAsk("sto00003", step)]);
    for (let i = 0; i < clicks; i++)
      await act(async () => {
        fireEvent.click(apply("sto00003")!);
        await new Promise((r) => setTimeout(r, 0));
      });
    expect(posts[posts.length - 1]).toBe("/api/asks/sto00003/action");
    // Compress loses nothing: its first click is the run.
    expect(posts).toHaveLength(clicks);
    await act(async () => {
      seeded({ type: "ask_removed", id: "sto00003" });
    });
    expect(results(view)).toEqual(["sto00003"]);
    view.unmount();
  },
);

it("an office-update card shows the release now and the one asked for; after the confirmed run starts the update it shows started and no Apply", async () => {
  read = (path) =>
    path === "/api/office/update"
      ? { managed: true, serviceKind: "user", busyAgents: 2 }
      : undefined;
  answer = async () => ({ ok: true, via: "user", tag: "v2026.11.2" });
  const { view, block, apply } = await mount([
    memberAsk("upd00001", { kind: "office-update", tag: "v2026.11.2" }),
  ]);
  await act(async () => {
    seeded({
      type: "update_status",
      mode: "release",
      updateAvailable: true,
      current: { release: "v2026.10.1", version: "v2026.10.1" },
      latest: { tag: "v2026.11.2", publishedAt: null, url: null },
      securityUpdate: null,
      apply: { kind: "host" },
    } as never);
  });
  expect(block("upd00001")!.dataset.askActionCurrent).toBe("v2026.10.1");
  expect(block("upd00001")!.dataset.askActionRequested).toBe("v2026.11.2");
  expect(isConfirm(apply("upd00001"))).toBe(false);
  await act(async () => {
    fireEvent.click(apply("upd00001")!);
    await new Promise((r) => setTimeout(r, 0));
  });
  // A restart asks again.
  expect(posts).toEqual([]);
  expect(isConfirm(apply("upd00001"))).toBe(true);
  await act(async () => {
    fireEvent.click(apply("upd00001")!);
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(posts).toEqual(["/api/asks/upd00001/action"]);
  expect(block("upd00001")!.hasAttribute("data-ask-action-started")).toBe(true);
  expect(apply("upd00001")).toBe(null);
  view.unmount();
});

// Task c2cd1f7f: the update page's sentence, where the member decides. The
// first Apply click asks the office again: a commit can be newer than the card.
it("an office-update card says what the update does with own changes, and asks for them again at the confirm", async () => {
  let reads = 0;
  read = (path) => {
    if (path !== "/api/office/update") return undefined;
    reads++;
    return { managed: true, serviceKind: "user", busyAgents: 0 };
  };
  const { view, block, apply } = await mount([
    memberAsk("upd00009", { kind: "office-update", tag: "v2026.11.2" }),
  ]);
  const branch = "before-update-0123abc";
  const show = (ownChanges?: Record<string, unknown>) =>
    act(async () => {
      seeded({
        type: "update_status",
        mode: "release",
        updateAvailable: true,
        current: {
          release: null,
          version: "v2026.10.1-3-gabc1234",
          base: "v2026.10.1",
        },
        latest: { tag: "v2026.11.2", publishedAt: null, url: null },
        securityUpdate: null,
        apply: { kind: "host" },
        ...(ownChanges ? { ownChanges } : {}),
      } as never);
    });
  const said = () =>
    block("upd00009")!.querySelector<HTMLElement>("[data-own-changes]");
  await show({ commits: 0, files: 1, release: "v2026.10.1", branch: null });
  expect(said()?.dataset.ownChanges).toBe("open-files");
  await show({ commits: 3, files: 0, release: "v2026.10.1", branch });
  expect(said()?.dataset.ownChanges).toBe("replaced");
  expect(said()?.textContent).toContain(branch);
  const before = reads;
  await act(async () => {
    fireEvent.click(apply("upd00009")!);
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(isConfirm(apply("upd00009"))).toBe(true);
  expect(posts).toEqual([]);
  expect(reads).toBe(before + 1);
  await show();
  expect(said()).toBeNull();
  view.unmount();
});

// Task 5371cbf1: as on the Updates page (ui/components/OwnChanges.dom.test.tsx).
async function ownCard(
  role: "owner" | "member" = "owner",
  held: Promise<void> | null = null,
) {
  const office = {
    reads: 0,
    // While set, a read waits for it.
    held,
    ownFiles: { files: [{ path: "a.ts", open: true }], more: 0 },
  };
  read = (path) => {
    if (path !== "/api/office/update") return undefined;
    office.reads++;
    const { ownFiles } = office;
    const info = {
      managed: true,
      serviceKind: "user",
      busyAgents: 0,
      ownFiles,
    };
    return office.held ? office.held.then(() => info) : info;
  };
  const m = await mount([
    memberAsk("upd00010", { kind: "office-update", tag: "v2026.11.2" }),
  ]);
  await act(async () => {
    seeded({
      type: "session_context",
      context: {
        userId: role === "owner" ? "u1" : "u2",
        username: role,
        role,
        currentSessionPrefix: "abcd1234",
      } as never,
    });
  });
  return {
    office,
    view: m.view,
    apply: () => m.apply("upd00010"),
    one: (selector: string) =>
      m.block("upd00010")!.querySelector<HTMLElement>(selector),
    show: (commits: number, files: number, progress?: object) =>
      act(async () => {
        seeded({
          type: "update_status",
          mode: "release",
          updateAvailable: true,
          current: { release: "v2026.10.1", version: "v2026.10.1" },
          latest: { tag: "v2026.11.2", publishedAt: null, url: null },
          securityUpdate: null,
          apply: { kind: "host" },
          ownChanges: {
            commits,
            files,
            release: "v2026.10.1",
            branch: files > 0 ? null : "before-update-0123abc",
          },
          ...(progress ? { progress } : {}),
        } as never);
      }),
    click: (el: HTMLElement | null) =>
      act(async () => {
        fireEvent.click(el!);
        for (let i = 0; i < 5; i++) await Promise.resolve();
      }),
  };
}

it("an office-update card with files that are not committed holds Apply back, also in the confirm, and not for those of an update that runs or was cut", async () => {
  const c = await ownCard();
  await c.show(1, 0);
  expect(c.apply()?.disabled).toBe(false);
  await c.click(c.apply());
  expect(isConfirm(c.apply())).toBe(true);
  await c.show(1, 1);
  expect(c.apply()?.disabled).toBe(true);
  // The commit brings it back, but not armed.
  await c.show(2, 0);
  expect(c.apply()?.disabled).toBe(false);
  expect(isConfirm(c.apply())).toBe(false);
  expect(posts).toEqual([]);
  const failed = { attempt: null, phase: "fetch", result: "failed" };
  for (const updaters of [
    { ...failed, cut: true },
    { ...failed, result: "requested" },
    { ...failed, result: "running" },
  ]) {
    await c.show(0, 2, failed);
    expect(c.apply()?.disabled).toBe(true);
    await c.show(0, 2, updaters);
    expect(c.apply()?.disabled).toBe(false);
    expect(c.one("[data-own-changes]")).toBeNull();
  }
  c.view.unmount();
});

it("an office-update card asks the office again while open files hold it back, and its list follows", async () => {
  const c = await ownCard();
  await c.show(1, 0);
  jest.useFakeTimers();
  const wait = (ms: number) =>
    act(async () => {
      jest.advanceTimersByTime(ms);
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
  try {
    let before = c.office.reads;
    await wait(3 * OWN_CHANGES_POLL_MS);
    expect(c.office.reads).toBe(before);
    await c.show(1, 1);
    expect(c.one("[data-own-files]")).toBeNull();
    await c.click(c.one("[data-own-files-toggle]"));
    expect(c.one("[data-own-file]")?.dataset.ownFile).toBe("a.ts");
    before = c.office.reads;
    c.office.ownFiles = { files: [{ path: "b.ts", open: true }], more: 0 };
    await wait(OWN_CHANGES_POLL_MS);
    expect(c.office.reads).toBe(before + 1);
    expect(c.one("[data-own-file]")?.dataset.ownFile).toBe("b.ts");
  } finally {
    jest.useRealTimers();
  }
  c.view.unmount();
});

it("an office-update card asks one read at a time, so a slow answer still arrives", async () => {
  const c = await ownCard();
  jest.useFakeTimers();
  const wait = (ms: number) =>
    act(async () => {
      jest.advanceTimersByTime(ms);
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
  try {
    await c.show(1, 1);
    await c.click(c.one("[data-own-files-toggle]"));
    const before = c.office.reads;
    let answer = () => {};
    c.office.held = new Promise<void>((done) => (answer = done));
    c.office.ownFiles = { files: [{ path: "b.ts", open: true }], more: 0 };
    for (let i = 0; i < 3; i++) await wait(OWN_CHANGES_POLL_MS);
    expect(c.office.reads).toBe(before + 1);
    expect(c.one("[data-own-file]")?.dataset.ownFile).toBe("a.ts");
    answer();
    await wait(0);
    expect(c.one("[data-own-file]")?.dataset.ownFile).toBe("b.ts");
  } finally {
    jest.useRealTimers();
  }
  c.view.unmount();
});

// How many agents the restart stops comes with the read. Its line is there
// before the answer and after a read that failed, so Apply does not move.
it.each(["is answered", "fails"])(
  "an office-update card keeps its lines when its read %s",
  async (end) => {
    let answer = () => {};
    let fail = (_: Error) => {};
    const c = await ownCard(
      "owner",
      new Promise<void>((done, no) => {
        answer = done;
        fail = no;
      }),
    );
    await c.show(1, 1);
    expect(c.office.reads).toBe(1);
    const lines = () =>
      c.one("[data-own-changes]")!.parentElement!.children.length;
    const before = lines();
    await act(async () => {
      if (end === "fails") fail(new Error("no"));
      else answer();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(lines()).toBe(before);
    c.view.unmount();
  },
);

it("an office-update card names no files to a viewer who is no owner", async () => {
  const c = await ownCard("member");
  await c.show(1, 1);
  expect(c.one("[data-own-changes]")).not.toBeNull();
  expect(c.one("[data-own-files-toggle]")).toBeNull();
  c.view.unmount();
});

// Task 8891d32a: the member decides here, so the card says it too. A card for
// another tag than the latest says nothing: the status does not cover it.
it("an office-update card says that the latest release is a security update, and only then", async () => {
  const [LATEST, OTHER] = ["v2026.11.2", "v2026.10.20"];
  const ids = ["upd00003", "upd00004"];
  const { view, block } = await mount([
    memberAsk(ids[0], { kind: "office-update", tag: LATEST }),
    memberAsk(ids[1], { kind: "office-update", tag: OTHER }),
  ]);
  const release = (tag: string) => ({ tag, publishedAt: null, url: null });
  const seen = async (security: string | null) => {
    await act(async () => {
      seeded({
        type: "update_status",
        mode: "release",
        updateAvailable: true,
        current: { release: "v2026.10.1", version: "v2026.10.1" },
        latest: release(LATEST),
        securityUpdate: security && release(security),
        apply: { kind: "host" },
      } as never);
    });
    return ids.map(
      (id) =>
        block(id)!.querySelector("[data-security-update]")?.textContent ?? null,
    );
  };
  const line = en["settings.update.securityLine"];
  expect(await seen(null)).toEqual([null, null]);
  expect(await seen(LATEST)).toEqual([line, null]);
  // An ordinary release that follows a marked one holds its fix.
  expect(await seen("v2026.10.25")).toEqual([line, null]);
  view.unmount();
});

// Task 895baf2a: an action that runs freezes the whole card, as a pending
// Rewrite does. A kind the server closes after its run is frozen only while
// its POST is out: in this file no close comes, and the card must not stay
// stuck. The update is frozen after its 2xx until it is seen to fail.
it("a one-click Apply freezes the whole card while its POST is out; after a refusal, and after a 2xx with no close, the card is live", async () => {
  let settle: (ok: boolean) => void = () => {};
  answer = () =>
    new Promise((resolve, reject) => {
      settle = (ok) =>
        ok
          ? resolve(undefined)
          : reject(new ApiError(409, "conflict", "the stand-in refused"));
    });
  const [id, step] = ONE_CLICK[0];
  const { view, card, block, apply } = await mount([
    memberAsk(id, { ...step }),
  ]);
  expect(freezeLook(card(id))).toEqual(liveLook());
  for (const ok of [false, true]) {
    await act(async () => {
      fireEvent.click(apply(id)!);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(posts.length).toBe(ok ? 2 : 1);
    expect(freezeLook(card(id))).toEqual(frozenLook());
    await act(async () => {
      settle(ok);
      await new Promise((r) => setTimeout(r, 0));
    });
    // The enabling condition of the refusal: its message shows.
    if (!ok) expect(block(id)!.textContent).toContain("the stand-in refused");
    expect(freezeLook(card(id))).toEqual(liveLook());
  }
  view.unmount();
});

it("an office-update card is live while it asks again, and frozen from its confirmed run until the update is seen to fail", async () => {
  read = (path) =>
    path === "/api/office/update"
      ? { managed: true, serviceKind: "user", busyAgents: 2 }
      : undefined;
  answer = async () => ({ ok: true, via: "user", tag: "v2026.11.2" });
  const id = "upd00002";
  const { view, card, block, apply } = await mount([
    memberAsk(id, { kind: "office-update", tag: "v2026.11.2" }),
  ]);
  const status = (progress?: Record<string, unknown>) =>
    act(async () => {
      seeded({
        type: "update_status",
        mode: "release",
        updateAvailable: true,
        current: { release: "v2026.10.1", version: "v2026.10.1" },
        latest: { tag: "v2026.11.2", publishedAt: null, url: null },
        securityUpdate: null,
        apply: { kind: "host" },
        ...(progress ? { progress } : {}),
      } as never);
    });
  await status();
  const press = () =>
    act(async () => {
      fireEvent.click(apply(id)!);
      await new Promise((r) => setTimeout(r, 0));
    });
  await press();
  expect([posts.length, isConfirm(apply(id))]).toEqual([0, true]);
  expect(freezeLook(card(id))).toEqual(liveLook());
  await press();
  // The 2xx came, and no status says the update is requested yet.
  expect(posts).toEqual([`/api/asks/${id}/action`]);
  expect(block(id)!.hasAttribute("data-ask-action-started")).toBe(true);
  expect(freezeLook(card(id))).toEqual(frozenLook());
  await status({ attempt: null, phase: null, result: "requested" });
  expect(freezeLook(card(id))).toEqual(frozenLook());
  const attempt = {
    attempt: "att-895baf2a",
    started: NOW,
    target: "v2026.11.2",
  };
  await status({ ...attempt, phase: "install", result: "running" });
  expect(freezeLook(card(id))).toEqual(frozenLook());
  await status({
    ...attempt,
    phase: "install",
    result: "failed",
    message: "the stand-in failed",
  });
  expect(freezeLook(card(id))).toEqual(liveLook());
  view.unmount();
});

// A sign-in link made for another member is sent to them, not to an invitee
// (Nil, 2026-11-05): the hint under the URL names the member, the title does
// not, and the box keeps the sign-in label. Here, not in
// ask-action.dom.test.tsx, for the DOM time cap. Copy is matched by catalog
// value, never by literal text.
it("a sign-in link result for another member: the hint names them, the title does not, and the box has no invite wording", async () => {
  const url = "https://office.example/i/RAWLINK9";
  answer = async () => ({ url, invite: {} });
  const { view, apply } = await mount([
    memberAsk("sil00001", { kind: "sign-in-link", userId: "u2" }),
  ]);
  await act(async () => {
    fireEvent.click(apply("sil00001")!);
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(posts).toEqual(["/api/asks/sil00001/action"]);
  const card = view.container.querySelector<HTMLElement>(
    '[data-ask-result="sil00001"]',
  )!;
  expect(card.textContent).toContain(url);
  expect(card.hasAttribute("data-ask-result-for-self")).toBe(false);
  const text = card.textContent ?? "";
  expect(text).toContain(en["settings.access.signInUrl"]);
  expect(text).not.toContain(en["settings.access.inviteUrl"]);
  expect(text).not.toContain(en["settings.access.sendUrl"]);
  // Casey, once in the card, and that once in the hint under the URL.
  const hints = [...card.querySelectorAll("p")].filter((p) =>
    p.textContent?.includes("Casey"),
  );
  expect(hints).toHaveLength(1);
  expect(text.split("Casey").length - 1).toBe(1);
  view.unmount();
});

// Task 4860c373: a card that reads the invites or the sessions list asks for
// it again when its GET lands in the same render as session_context (which
// clears the loaded flag), or the card's current value stays loading.
it.each([
  [
    "sign-in-links-revoke",
    "/api/invites",
    { type: "invites_list", invites: [] },
  ],
  [
    "member-sessions",
    "/api/sessions",
    { type: "sessions_active_list", sessions: [] },
  ],
] as const)(
  "a %s card requests %s again after a load lost to session_context",
  async (kind, path, landed) => {
    const gets: string[] = [];
    read = (p) => {
      gets.push(p);
      return new Promise(() => {});
    };
    const { view } = await mount([
      memberAsk("lst00001", { kind, userId: "u2" }),
    ]);
    await act(async () => {});
    expect(gets.filter((p) => p === path)).toHaveLength(1);
    act(() => {
      seeded(landed as never);
      seeded({
        type: "session_context",
        context: {
          userId: "u1",
          username: "Morgan",
          role: "owner",
          currentSessionPrefix: "00000000",
          connectionId: "c2",
        },
      });
    });
    await act(async () => {});
    expect(gets.filter((p) => p === path)).toHaveLength(2);
    view.unmount();
  },
);

// As on the Removed members page: who removed them and the heir are values
// in the card's lines, with or without the move back (AGENTS.md "UI rules").
it("a restore card shows who removed the member and the heir as values", async () => {
  read = (path) =>
    path === "/api/removed-members"
      ? {
          members: [
            {
              ...REMOVED.members[0],
              removedBy: "Avery Remover",
              heirName: "Harper Heir",
              passed: { agents: 1, apps: 0, schedules: 0, webhooks: 0 },
            },
          ],
        }
      : undefined;
  const { view, block } = await mount([
    memberAsk("val00001", {
      kind: "member-restore",
      userId: "u4",
      agents: true,
    }),
    memberAsk("val00002", {
      kind: "member-restore",
      userId: "u4",
      agents: false,
    }),
  ]);
  await waitFor(() =>
    expect(block("val00001")!.textContent).toContain("Harper Heir"),
  );
  await waitFor(() =>
    expect(block("val00002")!.textContent).toContain("Harper Heir"),
  );
  for (const id of ["val00001", "val00002"]) {
    expect([id, sentenceValues(block(id)!, ["Avery Remover"])]).toEqual([
      id,
      asData(["Avery Remover"]),
    ]);
    expect([id, sentenceValues(block(id)!, ["Harper Heir"])]).toEqual([
      id,
      asData(["Harper Heir"]),
    ]);
  }
  view.unmount();
});
