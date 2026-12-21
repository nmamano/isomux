// A computer prompt card in the asks stack (task 1557fc23): the prompt's
// three answers in place of the reply field, no tags or priority, and a tap
// posts the answer at once to the card's own route. Mounted through
// AsksStack, the path every ask list renders.
import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, render, fireEvent, waitFor } =
  await import("@testing-library/react");
const { useEffect } = await import("react");
const { StoreProvider, useDispatch } = await import("../store.tsx");
const { setApiShim } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { AsksStack } = await import("./AsksStack.tsx");
type AskEntry = import("../../shared/types.ts").AskEntry;

const NOW = Date.now();
// The app name is the companion's: untrusted text, drawn as text.
const APP = "Calc <b>ulator</b>";
const CARD: AskEntry = {
  id: "cccc0001",
  agentId: "a 1",
  memberUserId: "u1",
  prompt: "Helper wants to use an app on Laptop.",
  createdAt: NOW - 60_000,
  updatedAt: NOW - 60_000,
  computer: {
    promptId: "p1",
    computerId: "c1",
    computerName: "Laptop",
    app: APP,
    whole: false,
  },
};

setShim(() => {});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
});

let posts: { path: string; body: unknown }[] = [];
beforeEach(() => {
  localStorage.clear();
  posts = [];
  setApiShim(async (method, path, body) => {
    if (method === "POST") posts.push({ path, body });
    return undefined;
  });
});
afterAll(() => setApiShim(null));

const USERS = [{ id: "u1", name: "alice", role: "member" }].map((u) => ({
  ...u,
  avatarColor: "#336699",
  avatarVariant: 0,
  createdAt: 1,
})) as unknown as import("../../shared/types.ts").UserPublicWire[];

function Seed({ children }: { children: React.ReactNode }) {
  const dispatch = useDispatch();
  useEffect(() => {
    dispatch({ type: "users_list", users: USERS });
    dispatch({
      type: "session_context",
      context: {
        userId: "u1",
        username: "alice",
        role: "member",
      } as import("../../shared/types.ts").SessionContext,
    });
    dispatch({ type: "asks_loaded", entries: [CARD], revision: 0 });
  }, [dispatch]);
  return <>{children}</>;
}

async function mount() {
  const view = render(
    <StoreProvider>
      <Seed>
        <AsksStack agentId="a 1" isMobile={false} />
      </Seed>
    </StoreProvider>,
  );
  await waitFor(() =>
    expect(view.container.querySelector('[data-ask="cccc0001"]')).not.toBe(
      null,
    ),
  );
  return view;
}

const card = (view: ReturnType<typeof render>) =>
  view.container.querySelector<HTMLElement>('[data-ask="cccc0001"]')!;
const answerButtons = (view: ReturnType<typeof render>) =>
  [
    ...card(view).querySelectorAll<HTMLButtonElement>(
      "button[data-computer-answer]",
    ),
  ].map((b) => b.dataset.computerAnswer);

it("draws the three answers and the app as text, with no reply field, tags or priority", async () => {
  const view = await mount();
  expect(answerButtons(view)).toEqual(["session", "always", "deny"]);
  const el = card(view);
  expect(el.querySelectorAll("textarea, input, select, form").length).toBe(0);
  expect(el.textContent).toContain(APP);
  expect(el.textContent).toContain("Laptop");
  expect(el.querySelectorAll("b").length).toBe(0);
  view.unmount();
});

it("a tap posts that answer at once, with the version the card showed", async () => {
  for (const answer of ["session", "always", "deny"]) {
    posts = [];
    const view = await mount();
    await act(async () => {
      fireEvent.click(
        card(view).querySelector<HTMLButtonElement>(
          `button[data-computer-answer="${answer}"]`,
        )!,
      );
    });
    expect({ answer, posts }).toEqual({
      answer,
      posts: [
        {
          path: "/api/asks/cccc0001/computer-answer",
          body: { answer, updatedAt: CARD.updatedAt },
        },
      ],
    });
    view.unmount();
  }
});
