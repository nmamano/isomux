// Action asks (task 3be8a01f part 5): the card of a member's sign-in email
// set or removed. It shows the address in full, as data and never as a link,
// with one line by the member's state: a member who never signed in is
// signed in by whoever reads that mail; one who signed in before gets a
// confirmation link. A remove shows neither. The other kinds' cards are in
// the other ui/log-view/ask-action*.dom.test.tsx files.
import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";

setUpDomTestFile();

const { act, fireEvent, render, waitFor } =
  await import("@testing-library/react");
const { useEffect } = await import("react");
const { StoreProvider, useDispatch } = await import("../store.tsx");
const { setApiShim } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { AsksStack } = await import("./AsksStack.tsx");
const { en } = await import("../../shared/i18n/en.ts");
type AskEntry = import("../../shared/types.ts").AskEntry;

const NOW = Date.now();
const LONG = "a.very.long.local.part.for.wrapping.zq7@sub.domain.example.com";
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

const posts: string[] = [];
beforeEach(() => {
  posts.length = 0;
  setApiShim(async (method, path) => {
    if (method !== "GET") posts.push(`${method} ${path}`);
    return undefined;
  });
});
afterAll(() => setApiShim(null));

// Morgan (u1, the member the asks are for) is an office owner; Casey (u2)
// signed in before; Neo (u3) never signed in.
const member = (
  id: string,
  name: string,
  role: "owner" | "member",
  pendingSignIn = false,
) =>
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
    ...(pendingSignIn ? { pendingSignIn: true } : {}),
  }) as never;
const MEMBERS = [
  member("u1", "Morgan", "owner"),
  member("u2", "Casey", "member"),
  member("u3", "Neo", "member", true),
];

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
    dispatch({ type: "asks_loaded", entries, revision: 0 });
    dispatch({
      type: "session_context",
      context: {
        userId: "u1",
        username: "Morgan",
        role: "owner",
        currentSessionPrefix: "HEREhere",
        connectionId: "c1",
      },
    } as never);
  }, [dispatch, entries]);
  return <>{children}</>;
}

const emailAsk = (id: string, userId: string, email: string | null) =>
  ({
    id,
    agentId: "a1",
    memberUserId: "u1",
    prompt: "Set this email?",
    createdAt: NOW,
    updatedAt: NOW,
    step: { kind: "member-email", userId, email },
  }) as AskEntry;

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
  const block = (id: string) =>
    view.container
      .querySelector(`[data-ask="${id}"]`)!
      .querySelector<HTMLElement>("[data-ask-action]")!;
  return { view, block };
}

const address = (b: HTMLElement) =>
  b.querySelector<HTMLElement>("[data-ask-action-member-email]");
const hint = (b: HTMLElement) =>
  b.querySelector<HTMLElement>("[data-ask-action-member-email-hint]");

it("shows the address in full as data, never a link and never cut, with the line for the member's state", async () => {
  const { view, block } = await mount([
    emailAsk("em000001", "u2", LONG),
    emailAsk("em000002", "u3", "neo@example.com"),
    emailAsk("em000003", "u2", null),
  ]);
  const casey = block("em000001");
  expect(address(casey)).not.toBeNull();
  expect(dataChips(address(casey))).toEqual([LONG]);
  expect(casey.querySelector("a")).toBeNull();
  // Not cut: nothing in the block clips the address to one line.
  for (
    let el: HTMLElement | null = address(casey)!.querySelector(
      "[data-integrations-data]",
    );
    el && el !== casey;
    el = el.parentElement
  ) {
    expect(el.style.textOverflow).not.toBe("ellipsis");
    expect(el.style.whiteSpace).not.toBe("nowrap");
  }
  const wraps = [
    address(casey)!,
    ...address(casey)!.querySelectorAll<HTMLElement>("*"),
  ].some((el) => el.style.overflowWrap === "anywhere");
  expect(wraps).toBe(true);

  // The line by state, from the catalog keys.
  expect(hint(casey)?.textContent).toBe(
    en["asks.action.memberEmailHintConfirm"],
  );
  expect(hint(block("em000002"))?.textContent).toBe(
    en["asks.action.memberEmailHintNew"],
  );
  expect(dataChips(address(block("em000002")))).toEqual(["neo@example.com"]);

  // A remove: no address, no line.
  const remove = block("em000003");
  expect(hint(remove)).toBeNull();
  expect(remove.textContent).not.toContain("@");
  view.unmount();
});

it("Apply runs the ask's action", async () => {
  const { view, block } = await mount([
    emailAsk("em000004", "u3", "neo@example.com"),
  ]);
  const apply = block("em000004").querySelector<HTMLButtonElement>(
    "[data-ask-action-apply]",
  );
  expect(apply).not.toBeNull();
  await act(async () => fireEvent.click(apply!));
  expect(posts).toEqual(["POST /api/asks/em000004/action"]);
  view.unmount();
});
