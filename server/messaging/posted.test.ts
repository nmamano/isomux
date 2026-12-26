// The list of the messages agents posted on Discord and Telegram routes
// (task bf6e1771): it decides which message an agent may edit or delete, and
// it holds the text the member's card shows as the message's text now. A
// real directory; a second store on it reads what a restarted server reads.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  POSTED_PER_ROUTE_MAX,
  createPostedStore,
  removePosted,
  type PostedMessage,
} from "./posted.ts";

const U = "u-alice";
const R = "d_1";

let dir: string;
let routes: Set<string>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "t-bf6e1771-posted-"));
  routes = new Set([R, "d_2"]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const open = () =>
  createPostedStore({
    app: "discord",
    dir: () => dir,
    hasRoute: (_userId, routeId) => routes.has(routeId),
  });
const listFile = (routeId = R) => join(dir, "posted", `${routeId}.json`);

const message = (over: Partial<PostedMessage> = {}): PostedMessage => ({
  routeId: R,
  agentId: "agent-a",
  botId: "bot-1",
  place: "chan-1",
  ids: ["m1"],
  text: "first",
  at: 5,
  ...over,
});
const query = (over: Record<string, string> = {}) => ({
  routeId: R,
  messageId: "m1",
  agentId: "agent-a",
  botId: "bot-1",
  place: "chan-1",
  ...over,
});

// The list file cannot be read or written while `run` runs: a directory with
// a file in it is in its place. It works for every OS user, root too.
function withBrokenList(run: () => void) {
  const file = listFile();
  const kept = `${file}.kept`;
  renameSync(file, kept);
  mkdirSync(join(file, "in-the-way"), { recursive: true });
  try {
    run();
  } finally {
    rmSync(file, { recursive: true });
    renameSync(kept, file);
  }
}

describe("posted messages: which message a query finds", () => {
  it("finds a message only when the route, the agent, the bot, the place and the id all match; a query with no place skips that one", () => {
    const store = open();
    store.add(U, message());
    expect(store.find(U, query())).toEqual(message());
    const { place: _, ...noPlace } = query();
    expect(store.find(U, noPlace)).toEqual(message());
    for (const wrong of <Record<string, string>[]>[
      { routeId: "d_2" },
      { agentId: "agent-b" },
      { botId: "bot-2" },
      { place: "chan-2" },
      { messageId: "m2" },
      { messageId: "" },
    ])
      expect({ wrong, found: store.find(U, query(wrong)) }).toEqual({
        wrong,
        found: null,
      });
  });

  it("finds an album by any of its ids, and an ask's message by its ask", () => {
    const store = open();
    const album = message({ ids: ["7", "8", "9"], files: true, askId: "k1" });
    store.add(U, message());
    store.add(U, album);
    for (const messageId of ["7", "8", "9"])
      expect(store.find(U, query({ messageId }))).toEqual(album);
    expect(store.byAsk(U, R, "k1")).toEqual(album);
    expect(store.byAsk(U, R, "k2")).toBeNull();
    expect(store.byAsk(U, "d_2", "k1")).toBeNull();
  });
});

describe("posted messages: the list on disk", () => {
  it("a restarted server reads the same messages; the file is 0600", () => {
    open().add(U, message({ files: true, askId: "k1" }));
    expect(open().find(U, query())).toEqual(
      message({ files: true, askId: "k1" }),
    );
    expect(statSync(listFile()).mode & 0o777).toBe(0o600);
  });

  it("keeps the newest messages of each route, up to the cap", () => {
    const store = open();
    store.add(U, message({ routeId: "d_2" }));
    for (let i = 0; i <= POSTED_PER_ROUTE_MAX; i++)
      store.add(U, message({ ids: [`n${i}`] }));
    const found = (messageId: string) =>
      open().find(U, query({ messageId })) !== null;
    expect([
      found("n0"),
      found("n1"),
      found(`n${POSTED_PER_ROUTE_MAX}`),
    ]).toEqual([false, true, true]);
    // The other route has its own list.
    expect(open().find(U, query({ routeId: "d_2" }))).not.toBeNull();
  });

  it("adds a message once: the same id again changes nothing", () => {
    const store = open();
    store.add(U, message());
    store.beginEdit(U, R, "m1", "second")!.done();
    store.add(U, message());
    expect(store.find(U, query())?.text).toBe("second");
    store.remove(U, R, "m1");
    expect(store.find(U, query())).toBeNull();
  });

  it("an id that another bot or chat used before names the message posted last", () => {
    const store = open();
    store.add(U, message({ text: "old" }));
    const now = { botId: "bot-2", place: "chan-2" };
    store.add(U, message({ ...now, text: "new" }));
    expect(store.find(U, query(now))?.text).toBe("new");
    expect(store.find(U, query())).toBeNull();
  });

  it("a write that failed leaves no copy of the texts behind when the route is removed", () => {
    const store = open();
    store.add(U, message());
    withBrokenList(() => store.add(U, message({ ids: ["m2"] })));
    routes.delete(R);
    removePosted(dir, R);
    expect(readdirSync(join(dir, "posted"))).toEqual([]);
  });

  it("a removed route takes its list along, and a post or an edit that ends later does not bring it back", () => {
    const store = open();
    store.add(U, message());
    const edit = store.beginEdit(U, R, "m1", "second")!;
    expect(existsSync(listFile())).toBe(true);
    routes.delete(R);
    removePosted(dir, R);
    expect(existsSync(listFile())).toBe(false);
    edit.done();
    edit.refused();
    store.add(U, message({ ids: ["m2"] }));
    expect(existsSync(listFile())).toBe(false);
    // A second removal has nothing to do.
    removePosted(dir, R);
  });

  it("a list it cannot read finds nothing and never throws; one it cannot write loses the message, not the post", () => {
    const store = open();
    store.add(U, message());
    writeFileSync(listFile(), "{not json");
    expect(open().find(U, query())).toBeNull();
    expect(open().byAsk(U, R, "k1")).toBeNull();
    store.add(U, message({ ids: ["m3"] }));
    withBrokenList(() => {
      open().add(U, message({ ids: ["m2"] }));
      open().remove(U, R, "m3");
      expect(open().beginEdit(U, R, "m3", "x")).toBeNull();
    });
    expect(open().find(U, query({ messageId: "m2" }))).toBeNull();
    expect(open().find(U, query({ messageId: "m3" }))).not.toBeNull();
  });
});

// The text of an edit is on disk before the edit goes out, so a lost answer,
// a restart or a failed write leaves the message marked, and no card shows
// an old text as the text now.
describe("posted messages: an edit under way", () => {
  // What a restarted server knows of m1.
  const now = () => {
    const m = open().find(U, query());
    return m && { text: m.text, pending: m.pending ?? [] };
  };

  it("the new text is pending on disk until the edit ends: done makes it the text, refused takes it back", () => {
    const store = open();
    store.add(U, message());
    const first = store.beginEdit(U, R, "m1", "second")!;
    expect(now()).toEqual({ text: "first", pending: ["second"] });
    first.done();
    expect(now()).toEqual({ text: "second", pending: [] });
    const next = store.beginEdit(U, R, "m1", "third")!;
    expect(now()).toEqual({ text: "second", pending: ["third"] });
    next.refused();
    expect(now()).toEqual({ text: "second", pending: [] });
  });

  it("an edit whose end is not known stays pending through a refused one after it, and goes with the next one that is done", () => {
    const store = open();
    store.add(U, message());
    store.beginEdit(U, R, "m1", "lost");
    store.beginEdit(U, R, "m1", "no")!.refused();
    expect(now()).toEqual({ text: "first", pending: ["lost"] });
    // The same text again, refused: the lost one is still pending.
    store.beginEdit(U, R, "m1", "lost")!.refused();
    expect(now()).toEqual({ text: "first", pending: ["lost"] });
    store.beginEdit(U, R, "m1", "yes")!.done();
    expect(now()).toEqual({ text: "yes", pending: [] });
  });

  it("an edit that cannot be saved does not start; one whose end cannot be saved stays pending", () => {
    const store = open();
    store.add(U, message());
    withBrokenList(() =>
      expect(store.beginEdit(U, R, "m1", "second")).toBeNull(),
    );
    expect(now()).toEqual({ text: "first", pending: [] });
    const lost = store.beginEdit(U, R, "m1", "second")!;
    withBrokenList(() => lost.done());
    expect(now()).toEqual({ text: "first", pending: ["second"] });
    const refused = store.beginEdit(U, R, "m1", "third")!;
    withBrokenList(() => refused.refused());
    expect(now()).toEqual({ text: "first", pending: ["second", "third"] });
  });

  it("a message that is not in the list has no edit", () => {
    const store = open();
    store.add(U, message());
    expect(store.beginEdit(U, R, "m2", "x")).toBeNull();
    expect(store.beginEdit(U, "d_2", "m1", "x")).toBeNull();
  });
});
