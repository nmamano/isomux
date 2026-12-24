// Step asks, part 6 (task e3d1bc63): the four Integrations steps (a provider
// sign-in, an MCP server sign-in, the browser pairing, a room's GitHub link)
// are done inside the ask card, not on a page the card opens. A control acts
// as the viewer, so a step on the member's own account has no control on
// another member's ask. The way back from an MCP sign-in is in
// ui/App.ask-mcp-sign-in.dom.test.tsx.
import { afterAll, afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";

setUpDomTestFile();

const { act, render, fireEvent, waitFor } =
  await import("@testing-library/react");
const { useEffect } = await import("react");
const { StoreProvider, useDispatch } = await import("../store.tsx");
const { ApiError, setApiShim } = await import("../api.ts");
const { oauthSecretNames } = await import("../../shared/mcp-servers.ts");
const { setShim, connect } = await import("../ws.ts");
const { AsksStack } = await import("./AsksStack.tsx");
const { OfficeLinkOpener } = await import("../office-link.tsx");
const { getGithubLayout, setGithubLayout } =
  await import("../device-settings.ts");
const { notifyConnectionsChanged } = await import("../connections-events.ts");
const { GITHUB_HOST } = await import("../../shared/github-sync.ts");
type AskEntry = import("../../shared/types.ts").AskEntry;

const NOW = Date.now();
const AUTHORIZE = "https://auth.example.test/authorize?state=s1";
const ASKER = {
  id: "a1",
  name: "Asker",
  roomId: "r1",
  desk: 0,
  access: "standard",
  userId: "u1",
} as never;

setShim(() => {});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
});

// Every call that is not a GET, with its body.
let writes: { method: string; path: string; body: unknown }[] = [];
// The path of each GET.
let reads: string[] = [];
let assign: ReturnType<typeof spyOn<Location, "assign">>;
beforeEach(() => {
  writes = [];
  reads = [];
  assign = spyOn(window.location, "assign").mockImplementation(() => {});
  setApiShim(async (method, path, body) => {
    if (method !== "GET") {
      writes.push({ method, path, body });
      if (path.endsWith("/sign-in")) return { authorizationUrl: AUTHORIZE };
      if (path.endsWith("/github-link"))
        return {
          link: {
            roomId: "r9",
            repo: "acme/app",
            labels: [],
            collaboratorsOnly: false,
            secretName: "GH_TOKEN",
            status: { kind: "ok", reason: "" },
          },
        };
      return {};
    }
    reads.push(path);
    if (path === "/api/me/browser")
      return {
        paired: false,
        online: false,
        member: { name: "Morgan" },
        version: "1.0.0",
        browsers: [],
      };
    if (path === "/api/office/secrets")
      return {
        secrets: [{ name: "GH_TOKEN", hosts: [GITHUB_HOST] }],
      };
    if (path.endsWith("/github-link")) return { link: null };
    return undefined;
  });
});
afterEach(() => {
  assign.mockRestore();
  window.localStorage.clear();
});
afterAll(() => setApiShim(null));

// Morgan (u1) is the viewer and an office owner; Casey (u2) a member.
const member = (id: string, name: string, role: "owner" | "member") =>
  ({
    id,
    name,
    role,
    allowedRooms: [],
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
  member("u2", "Casey", "member"),
];
const ROOMS = [
  { id: "r1", name: "Studio" },
  { id: "r9", name: "Garage" },
] as never[];

function Seed({
  entries,
  children,
}: {
  entries: AskEntry[];
  children: React.ReactNode;
}) {
  const dispatch = useDispatch();
  useEffect(() => {
    dispatch({ type: "agent_added", agent: ASKER });
    dispatch({ type: "users_admin_list", users: MEMBERS });
    dispatch({ type: "users_list", users: MEMBERS });
    dispatch({
      type: "session_context",
      context: {
        userId: "u1",
        username: "Morgan",
        role: "owner",
      } as import("../../shared/types.ts").SessionContext,
    });
    for (const room of ROOMS) dispatch({ type: "room_created", room });
    dispatch({ type: "all_rooms_list", rooms: ROOMS });
    dispatch({ type: "asks_loaded", entries, revision: 0 });
  }, [dispatch, entries]);
  return <>{children}</>;
}

async function mount(entries: AskEntry[]) {
  const tree = (shown: AskEntry[]) => (
    // An opener, as App gives one: without it no ask draws its link, and
    // every "no link" check below would pass for want of it.
    <OfficeLinkOpener.Provider value={() => {}}>
      <StoreProvider>
        <Seed entries={shown}>
          <AsksStack agentId="a1" isMobile={false} />
        </Seed>
      </StoreProvider>
    </OfficeLinkOpener.Provider>
  );
  const view = render(tree(entries));
  await waitFor(() =>
    expect(view.container.querySelectorAll("[data-ask]").length).toBe(
      entries.length,
    ),
  );
  const card = (id: string) =>
    view.container.querySelector<HTMLElement>(`[data-ask="${id}"]`)!;
  // An element of the step's control, inside its own card only; null when
  // the card has no such control.
  const inStep = <E extends Element = HTMLElement>(
    id: string,
    kind: string,
    selector: string,
  ) => card(id).querySelector<E>(`[data-ask-step="${kind}"] ${selector}`);
  // The server sends the asks again, as after an agent's edit.
  const reseed = (next: AskEntry[]) => view.rerender(tree(next));
  // The repo input of a link form the member can use: null while the form is
  // held for its reads (inert, which happy-dom does not enforce).
  const liveRepo = (id: string) => {
    const repo = inStep<HTMLInputElement>(
      id,
      "github-link",
      "[data-github-link-repo]",
    );
    return repo?.closest("[inert]") ? null : repo;
  };
  return { view, card, inStep, liveRepo, reseed };
}

// An ask as the server sends it: the step and its Integrations link, which
// older clients still open. `forOther` makes it Casey's ask, which the owner
// sees on the Inbox.
const stepAsk = (
  id: string,
  step: Record<string, unknown>,
  link: string,
  forOther = false,
): AskEntry =>
  ({
    id,
    agentId: "a1",
    memberUserId: forOther ? "u2" : "u1",
    ...(forOther ? { member: "Casey" } : {}),
    prompt: "Please do this step.",
    createdAt: NOW,
    updatedAt: NOW,
    step,
    link,
  }) as AskEntry;

it("draws each of the four steps' controls in the card, with no button to the Integrations page", async () => {
  const { view, card, inStep } = await mount([
    stepAsk(
      "0000aa01",
      { kind: "provider-sign-in", provider: "codex", scope: "office" },
      "/integrations/providers",
    ),
    stepAsk(
      "0000aa02",
      { kind: "mcp-sign-in", name: "mail", scope: "office" },
      "/integrations/mcp",
    ),
    stepAsk("0000aa03", { kind: "browser-pairing" }, "/integrations/browser"),
    stepAsk(
      "0000aa04",
      { kind: "github-link", roomId: "r9" },
      "/integrations/github",
    ),
  ]);
  // The provider of the step, at the scope of the step only.
  const provider = inStep(
    "0000aa01",
    "provider-sign-in",
    "[data-provider-card]",
  );
  expect(provider?.getAttribute("data-provider-card") ?? null).toBe("codex");
  expect(
    [...provider!.querySelectorAll("[data-sign-in-scope]")].map((el) =>
      el.getAttribute("data-sign-in-scope"),
    ),
  ).toEqual(["office"]);
  expect(
    inStep("0000aa02", "mcp-sign-in", "[data-ask-mcp-sign-in]"),
  ).not.toBeNull();
  await waitFor(() =>
    expect(
      inStep("0000aa03", "browser-pairing", '[data-testid="browser-pair"]'),
    ).not.toBeNull(),
  );
  await waitFor(() =>
    expect(
      inStep("0000aa04", "github-link", "[data-github-link-repo]"),
    ).not.toBeNull(),
  );
  for (const id of ["0000aa01", "0000aa02", "0000aa03", "0000aa04"])
    expect(card(id).querySelector("[data-ask-office-link]")).toBeNull();
  view.unmount();
});

it("signs in to an MCP server from the card with the ask's id, for the scope the step names", async () => {
  const { view, inStep } = await mount([
    stepAsk(
      "0000bb01",
      { kind: "mcp-sign-in", name: "mail", scope: "office" },
      "/integrations/mcp",
    ),
    // Casey's server: the owner signs it in for her.
    stepAsk(
      "0000bb02",
      {
        kind: "mcp-sign-in",
        name: "notes",
        scope: "personal",
        ownerUserId: "u2",
      },
      "/integrations/mcp",
      true,
    ),
    // The viewer's own server.
    stepAsk(
      "0000bb03",
      {
        kind: "mcp-sign-in",
        name: "drive",
        scope: "personal",
        ownerUserId: "u1",
      },
      "/integrations/mcp",
    ),
  ]);
  const click = async (id: string) => {
    const button = inStep(id, "mcp-sign-in", "[data-ask-mcp-sign-in]");
    expect(button).not.toBeNull();
    await act(async () => fireEvent.click(button!));
  };
  await click("0000bb01");
  await click("0000bb02");
  await click("0000bb03");
  await waitFor(() => expect(assign).toHaveBeenCalledTimes(3));
  expect(writes).toEqual([
    {
      method: "POST",
      path: "/api/office/mcp-servers/mail/sign-in",
      body: { askId: "0000bb01" },
    },
    {
      method: "POST",
      path: "/api/users/Casey/mcp-servers/notes/sign-in",
      body: { askId: "0000bb02" },
    },
    {
      method: "POST",
      path: "/api/users/Morgan/mcp-servers/drive/sign-in",
      body: { askId: "0000bb03" },
    },
  ]);
  // Same tab: the browser leaves for the authorization server.
  expect(assign).toHaveBeenCalledWith(AUTHORIZE);
  view.unmount();
});

// AGENTS.md "UI rules" (task ea76bd44): a refused sign-in names the secret
// in its way as Data, with the look it has on the Integrations page.
it("names the secret in the way of a refused MCP sign-in as data", async () => {
  setApiShim(async (method) => {
    if (method !== "GET")
      throw new ApiError(502, "sign_in_failed", "x", {
        reason: "secret_exists",
      });
    return undefined;
  });
  const { view, card } = await mount([
    stepAsk(
      "0000bb04",
      { kind: "mcp-sign-in", name: "mail", scope: "office" },
      "/integrations/mcp",
    ),
  ]);
  await act(async () =>
    fireEvent.click(
      card("0000bb04").querySelector(
        '[data-ask-step="mcp-sign-in"] [data-ask-mcp-sign-in]',
      )!,
    ),
  );
  const alert = card("0000bb04").querySelector('[role="alert"]')!;
  expect(dataChips(alert)).toEqual([oauthSecretNames("mail").refreshToken]);
  view.unmount();
});

it("links the room the step names, not the asking agent's room", async () => {
  const { view, inStep, liveRepo } = await mount([
    stepAsk(
      "0000cc01",
      { kind: "github-link", roomId: "r9" },
      "/integrations/github",
    ),
  ]);
  await waitFor(() => expect(liveRepo("0000cc01") !== null).toBe(true));
  await act(async () =>
    fireEvent.change(liveRepo("0000cc01")!, { target: { value: "acme/app" } }),
  );
  const save = inStep<HTMLButtonElement>(
    "0000cc01",
    "github-link",
    "[data-github-link-save]",
  )!;
  expect(save.disabled).toBe(false);
  await act(async () => fireEvent.click(save));
  await waitFor(() => expect(writes.length).toBe(1));
  expect(writes[0]).toMatchObject({
    method: "PUT",
    path: "/api/rooms/r9/github-link",
    body: { repo: "acme/app", secretName: "GH_TOKEN" },
  });
  view.unmount();
});

// Task 8ca4fefc: the form mounts again when its reads answer, so a member who
// could type before that lost the text. Each read is the last one out once.
it.each(["/api/office/secrets", "/api/rooms/r9/github-link"])(
  "holds the link form until %s answers, then keeps what the member types",
  async (last) => {
    // This device last saw a secret the sync can use, so the held form has
    // the live form's secret select and the card keeps its height.
    setGithubLayout({ linked: false, secret: true });
    const answers: Record<string, () => void> = {};
    setApiShim(async (method, path) => {
      if (method !== "GET") return {};
      if (path === "/api/office/secrets") {
        await new Promise<void>((done) => (answers[path] = done));
        return { secrets: [{ name: "GH_TOKEN", hosts: [GITHUB_HOST] }] };
      }
      if (path === "/api/rooms/r9/github-link") {
        await new Promise<void>((done) => (answers[path] = done));
        return { link: null };
      }
      return undefined;
    });
    const { view, inStep, liveRepo } = await mount([
      stepAsk(
        "0000cc02",
        { kind: "github-link", roomId: "r9" },
        "/integrations/github",
      ),
    ]);
    const has = (selector: string) =>
      inStep("0000cc02", "github-link", selector) !== null;
    const held = () => {
      expect(has("[inert] [data-github-link-repo]")).toBe(true);
      expect(liveRepo("0000cc02") === null).toBe(true);
      expect(has("[inert] select[data-github-link-secret]")).toBe(true);
    };
    await waitFor(() => expect(Object.keys(answers).length).toBe(2));
    held();
    const first = Object.keys(answers).find((path) => path !== last)!;
    await act(async () => answers[first]());
    held();
    await act(async () => answers[last]());
    expect(has("[inert]")).toBe(false);
    const repo = () => liveRepo("0000cc02")!;
    expect(repo() !== null).toBe(true);
    await act(async () =>
      fireEvent.change(repo(), { target: { value: "acme/app" } }),
    );
    expect(repo().value).toBe("acme/app");
    expect(
      inStep<HTMLButtonElement>(
        "0000cc02",
        "github-link",
        "[data-github-link-save]",
      )!.disabled,
    ).toBe(false);
    view.unmount();
  },
);

// Task 9e06bca8: the card remembers whether the office has a secret the sync
// can use, so the next load holds the form it ends with and does not grow.
// The remembered `linked` is about the room the Integrations page opens on:
// the card, which knows one room (not linked here), leaves it.
it.each([
  { stored: null, before: false, after: true },
  { stored: { linked: true, secret: true }, before: true, after: false },
])(
  "remembers the office secret for the next load of the link form: $before, then $after",
  async ({ stored, before, after }) => {
    if (stored) setGithubLayout(stored);
    let has = before;
    let hold: Promise<void> | null = null;
    setApiShim(async (method, path) => {
      if (method !== "GET") return {};
      if (path === "/api/office/secrets") {
        const secrets = has ? [{ name: "GH_TOKEN", hosts: [GITHUB_HOST] }] : [];
        await hold;
        return { secrets };
      }
      if (path === "/api/rooms/r9/github-link") return { link: null };
      return undefined;
    });
    const open = () =>
      mount([
        stepAsk(
          "0000cc04",
          { kind: "github-link", roomId: "r9" },
          "/integrations/github",
        ),
      ]);
    type Opened = Awaited<ReturnType<typeof open>>;
    // The form's secret part: the select, or the line that there is none.
    const part = ({ inStep }: Opened, scope = "") => ({
      select:
        inStep(
          "0000cc04",
          "github-link",
          `${scope}select[data-github-link-secret]`,
        ) !== null,
      line:
        inStep(
          "0000cc04",
          "github-link",
          `${scope}[data-github-link-no-secret]`,
        ) !== null,
    });
    const form = (secret: boolean) => ({ select: secret, line: !secret });

    // The secrets change while the card is open, as from the Secrets tab.
    const first = await open();
    await waitFor(() => expect(first.liveRepo("0000cc04") !== null).toBe(true));
    expect(part(first)).toEqual(form(before));
    has = after;
    await act(async () => notifyConnectionsChanged());
    await waitFor(() => expect(part(first)).toEqual(form(after)));
    first.view.unmount();

    let release = () => {};
    hold = new Promise<void>((done) => (release = done));
    const next = await open();
    await act(async () => {});
    expect(part(next, "[inert] ")).toEqual(form(after));
    await act(async () => release());
    expect(next.liveRepo("0000cc04") !== null).toBe(true);
    expect(part(next)).toEqual(form(after));
    expect(getGithubLayout().linked).toBe(stored?.linked ?? false);
    next.view.unmount();
  },
);

// An agent may edit a step ask to another room while its card is open: the
// text typed for the first room must not be saved to the second.
it("starts a new link form when the step's room changes", async () => {
  const ask = (roomId: string) =>
    stepAsk(
      "0000cc03",
      { kind: "github-link", roomId },
      "/integrations/github",
    );
  const { view, liveRepo, reseed } = await mount([ask("r9")]);
  const repo = () => liveRepo("0000cc03");
  await waitFor(() => expect(repo() !== null).toBe(true));
  await act(async () =>
    fireEvent.change(repo()!, { target: { value: "acme/garage" } }),
  );
  expect(repo()!.value).toBe("acme/garage");
  await act(async () => reseed([ask("r1")]));
  await waitFor(() =>
    expect(reads.includes("/api/rooms/r1/github-link")).toBe(true),
  );
  await waitFor(() => expect(repo()?.value ?? null).toBe(""));
  view.unmount();
});

it("draws no control on another member's ask for a step on that member's own account", async () => {
  const { view, card, inStep } = await mount([
    stepAsk(
      "0000dd01",
      { kind: "provider-sign-in", provider: "claude", scope: "personal" },
      "/integrations/providers",
      true,
    ),
    stepAsk(
      "0000dd02",
      { kind: "browser-pairing" },
      "/integrations/browser",
      true,
    ),
    // The viewer's own: the control is there, so the case above is not
    // empty for want of a mount.
    stepAsk(
      "0000dd03",
      { kind: "provider-sign-in", provider: "claude", scope: "personal" },
      "/integrations/providers",
    ),
  ]);
  expect(
    inStep("0000dd03", "provider-sign-in", '[data-provider-card="claude"]'),
  ).not.toBeNull();
  // Let the browser status read land, as on the viewer's own ask.
  await act(async () => {});
  for (const id of ["0000dd01", "0000dd02"]) {
    expect(card(id).querySelector("[data-provider-card]")).toBeNull();
    expect(card(id).querySelector('[data-testid="browser-pair"]')).toBeNull();
    expect(card(id).querySelector('[data-testid="browser-name"]')).toBeNull();
    expect(card(id).querySelector("[data-ask-office-link]")).toBeNull();
    // The step names its member as data (task 7075171e).
    expect(dataChips(card(id).querySelector("[data-ask-step-others]"))).toEqual(
      ["Casey"],
    );
  }
  // Nothing read the viewer's own browser for Casey's pairing.
  expect(reads).not.toContain("/api/me/browser");
  expect(writes).toEqual([]);
  view.unmount();
});

it("keeps the Integrations link of a step the card cannot draw: a later release's kind, a server of a member it does not know", async () => {
  const { view, card } = await mount([
    stepAsk("0000ff01", { kind: "vault-sign-in" }, "/integrations/mcp"),
    stepAsk(
      "0000ff02",
      {
        kind: "mcp-sign-in",
        name: "notes",
        scope: "personal",
        ownerUserId: "u7",
      },
      "/integrations/mcp",
    ),
    // A step the card draws: no link, so the two above are not a link
    // drawn on every step.
    stepAsk(
      "0000ff03",
      { kind: "mcp-sign-in", name: "mail", scope: "office" },
      "/integrations/mcp",
    ),
  ]);
  expect(card("0000ff03").querySelector("[data-ask-step]")).not.toBeNull();
  expect(card("0000ff03").querySelector("[data-ask-office-link]")).toBeNull();
  for (const id of ["0000ff01", "0000ff02"]) {
    expect(card(id).querySelector("[data-ask-step] button")).toBeNull();
    expect(
      card(id)
        .querySelector("[data-ask-office-link]")
        ?.getAttribute("data-ask-office-link") ?? null,
    ).toBe("/integrations/mcp");
  }
  view.unmount();
});
