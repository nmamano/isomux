// The member changes an ask's priority on its card (task a3c2da07): the
// priority is a select of P0-P4, a pick posts {priority} to
// /api/asks/<id>/priority and shows at once, the pushed ask brings the
// server's value and the Inbox's priority sort follows it, and a refused
// pick shows the error and the server's priority. The Inbox card is the
// AskCard the chat's stack draws, so one card covers both. Through the real
// App and store. The marker: [data-ask-priority] is the priority control.
// The route: server/test-support/ask-priority.test.ts.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const { shimEmit } = await import("./ws.ts");
const { ApiError } = await import("./api.ts");
const { setAsksSort } = await import("./device-settings.ts");
const { ask, boot, inboxButton, setAsks, setExtraApi, setUpInboxTests } =
  await import("./test-support/inbox-fixture.tsx");
type View = import("./test-support/inbox-fixture.tsx").View;
type AskMemberWire = import("../shared/types.ts").AskMemberWire;
type TaskPriority = import("../shared/types.ts").TaskPriority;

setUpInboxTests();

const entry = (
  id: string,
  t: number,
  priority?: TaskPriority,
): AskMemberWire => ({
  ...ask(id, "a1"),
  createdAt: t,
  updatedAt: t,
  members: ["member"],
  ...(priority ? { priority } : {}),
});

const card = (view: View, id: string) =>
  view.container.querySelector<HTMLElement>(`[data-ask="${id}"]`);
const control = (view: View, id: string) =>
  card(view, id)?.querySelector<HTMLElement>("[data-ask-priority]") ?? null;
const select = (view: View, id: string) => {
  const el = control(view, id);
  expect(el?.tagName).toBe("SELECT");
  return el as HTMLSelectElement;
};
// The asks' ids in the order the Inbox shows them.
const order = (view: View) =>
  [
    ...view.container.querySelectorAll<HTMLElement>("[data-inbox] [data-ask]"),
  ].map((el) => el.dataset.ask);

// Each POST to a priority route, with its body.
type Post = { path: string; body: unknown };
function priorityRoute(answer: () => Promise<unknown>) {
  const posts: Post[] = [];
  setExtraApi((method, path, body) => {
    if (method !== "POST" || !/^\/api\/asks\/[^/]+\/priority$/.test(path))
      return undefined;
    posts.push({ path, body });
    return answer();
  });
  return posts;
}

function deferred() {
  let resolve!: (v: unknown) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function openInbox() {
  const view = await boot();
  await act(async () => fireEvent.click(inboxButton(view)!));
  return view;
}

const pick = (view: View, id: string, value: TaskPriority) =>
  act(async () => {
    fireEvent.change(select(view, id), { target: { value } });
  });

it("the priority on a reply card is a labelled select of P0-P4 at the ask's priority; an ask with none has no control", async () => {
  setAsks([entry("q1", 2_000, "P3"), entry("q2", 1_000)]);
  const view = await openInbox();
  const sel = select(view, "q1");
  expect(sel.value).toBe("P3");
  expect([...sel.options].map((o) => o.value)).toEqual([
    "P0",
    "P1",
    "P2",
    "P3",
    "P4",
  ]);
  expect((sel.getAttribute("aria-label") ?? "").length).toBeGreaterThan(0);
  expect(card(view, "q2")).not.toBeNull();
  expect(control(view, "q2")).toBeNull();
});

it("a pick posts it and shows at once; the pushed ask moves the card in the priority sort", async () => {
  setAsksSort("priority");
  setAsks([entry("q1", 1_000, "P3"), entry("q2", 2_000, "P1")]);
  const held = deferred();
  const posts = priorityRoute(() => held.promise);
  const view = await openInbox();
  expect(order(view)).toEqual(["q2", "q1"]);

  await pick(view, "q1", "P0");
  expect(posts).toEqual([
    { path: "/api/asks/q1/priority", body: { priority: "P0" } },
  ]);
  // Shown while the post is out.
  expect(select(view, "q1").value).toBe("P0");

  const raised = entry("q1", 1_000, "P0");
  await act(async () => {
    held.resolve(raised);
  });
  await act(async () =>
    shimEmit({ type: "ask_upserted", entry: raised } as never),
  );
  expect(order(view)).toEqual(["q1", "q2"]);
  expect(select(view, "q1").value).toBe("P0");
  // Nothing else was posted for the pick.
  expect(posts).toHaveLength(1);
});

it("a refused pick shows the error and the server's priority, not the one before the pick", async () => {
  setAsks([entry("q1", 1_000, "P3")]);
  const held = deferred();
  priorityRoute(() => held.promise);
  const view = await openInbox();
  await pick(view, "q1", "P0");
  expect(select(view, "q1").value).toBe("P0");
  // The agent re-ranks the ask while the pick is out.
  await act(async () =>
    shimEmit({
      type: "ask_upserted",
      entry: entry("q1", 1_000, "P1"),
    } as never),
  );
  await act(async () => {
    held.reject(new ApiError(409, "test_refusal", "Refused for the test"));
  });
  expect(select(view, "q1").value).toBe("P1");
  const alert = card(view, "q1")?.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("Refused for the test");
});
