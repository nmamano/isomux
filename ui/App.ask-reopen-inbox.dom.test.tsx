// An ask that closed and opened again (task de3b773c: a taken-back queued
// answer reopens it) takes an Inbox answer like any open ask. The store keeps
// the ids of the asks it saw close, and a held answer to one of them is not
// sent (ui/ask-closed.ts); an ask that comes back, by its push or by the
// reload after a reconnect, must leave that set. Through the real App and
// store. Apart from ui/App.ask-take-back.dom.test.tsx for the 5 s DOM cap.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const { shimEmit } = await import("./ws.ts");
const {
  ask,
  asksGets,
  boot,
  emitFullState,
  inboxButton,
  setAnswerPost,
  setAsks,
  setUpInboxTests,
} = await import("./test-support/inbox-fixture.tsx");

setUpInboxTests();

async function emit(msg: unknown) {
  await act(async () => shimEmit(msg as never));
  await act(async () => {});
}

it("an ask that closed and opened again takes an Inbox answer: the held answer is sent when the member leaves the Inbox", async () => {
  const q1 = ask("q1", "a1");
  const posts: string[] = [];
  setAnswerPost(async (path) => {
    posts.push(path);
    return {};
  });
  setAsks([q1]);
  const view = await boot();
  await act(async () => fireEvent.click(inboxButton(view)!));
  const card = () =>
    view.container.querySelector<HTMLElement>(`[data-ask="${q1.id}"]`);
  expect(card()).not.toBeNull();
  await emit({ type: "ask_removed", id: q1.id });
  expect(card()).toBeNull();
  await emit({ type: "ask_upserted", entry: q1 });
  expect(card()).not.toBeNull();
  await act(async () =>
    fireEvent.change(card()!.querySelector("[data-ask-reply-input]")!, {
      target: { value: "Again" },
    }),
  );
  await act(async () =>
    fireEvent.click(
      card()!.querySelector<HTMLButtonElement>('button[type="submit"]')!,
    ),
  );
  // The enabling state: held in its Undo time, not sent yet.
  expect(card()?.querySelector("[data-ask-undo]")).not.toBeNull();
  expect(posts).toEqual([]);
  await act(async () =>
    fireEvent.click(view.container.querySelector("[data-page-close]")!),
  );
  expect(posts).toEqual([`/api/asks/${q1.id}/reply`]);
});

it("an ask that comes back by the reload after a reconnect, not by its push, also takes an Inbox answer", async () => {
  const q1 = ask("q1", "a1");
  const posts: string[] = [];
  setAnswerPost(async (path) => {
    posts.push(path);
    return {};
  });
  setAsks([q1]);
  const view = await boot();
  await act(async () => fireEvent.click(inboxButton(view)!));
  const card = () =>
    view.container.querySelector<HTMLElement>(`[data-ask="${q1.id}"]`);
  await emit({ type: "ask_removed", id: q1.id });
  expect(card()).toBeNull();
  // The reopen's push was missed; the reconnect reads the asks again.
  const reads = asksGets.own;
  await act(async () => emitFullState());
  await act(async () => {});
  expect(asksGets.own).toBe(reads + 1);
  expect(card()).not.toBeNull();
  await act(async () =>
    fireEvent.change(card()!.querySelector("[data-ask-reply-input]")!, {
      target: { value: "Again" },
    }),
  );
  await act(async () =>
    fireEvent.click(
      card()!.querySelector<HTMLButtonElement>('button[type="submit"]')!,
    ),
  );
  expect(card()?.querySelector("[data-ask-undo]")).not.toBeNull();
  expect(posts).toEqual([]);
  await act(async () =>
    fireEvent.click(view.container.querySelector("[data-page-close]")!),
  );
  expect(posts).toEqual([`/api/asks/${q1.id}/reply`]);
});
