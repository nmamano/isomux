// The members chat store against a temp directory: month files, folding,
// paging across a month boundary, edits and deletes landing in the target's
// month, the read pointer, and the attachment guards. Pure T1: real temp FS,
// no server, no LLM.

import { describe, it, expect, beforeEach, afterEach, spyOn } from "bun:test";
import * as fs from "fs";
import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  createMembersChatStore,
  MembersChatError,
  MEMBERS_CHAT_MAX_CHARS,
  MEMBERS_CHAT_MAX_PAGE,
  MEMBERS_CHAT_UNREAD_CAP,
  type MembersChatStore,
} from "./members-chat.ts";
import { outcome, whileUnreadable } from "./test-support/unreadable.ts";

const AUG = Date.UTC(2026, 7, 15, 12, 0, 0); // 2026-08
const SEP = Date.UTC(2026, 8, 5, 9, 0, 0); // 2026-09

let dir: string;
let clock = AUG;
let store: MembersChatStore;

const nil = { userId: "u-nil", userName: "Nil" };
const pau = { userId: "u-pau", userName: "Pau", device: "Phone" };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "members-chat-"));
  clock = AUG;
  store = createMembersChatStore(dir, { now: () => clock });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function postN(n: number, author = nil): string[] {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    ids.push(store.post({ ...author, content: `m${ids.length}` }).id);
    clock += 1000;
  }
  return ids;
}

describe("month files", () => {
  it("writes one file per month and nothing else in the stream dir", () => {
    postN(2);
    clock = SEP;
    postN(1);
    expect(readdirSync(dir).sort()).toEqual(["2026-08.jsonl", "2026-09.jsonl"]);
  });
});

describe("post and fold", () => {
  it("keeps the author snapshot, device, time and attachments", () => {
    const att = {
      filename: "a.png",
      originalName: "a.png",
      mediaType: "image/png",
      size: 3,
    };
    const m = store.post({ ...pau, content: "look", attachments: [att] });
    expect(m).toEqual({
      id: m.id,
      kind: "user",
      userId: "u-pau",
      userName: "Pau",
      device: "Phone",
      timestamp: AUG,
      content: "look",
      attachments: [att],
    });
    // A fresh store folds the same message back from disk.
    const again = createMembersChatStore(dir);
    expect(again.get(m.id)).toEqual(m);
  });

  it("rejects empty text without a file, and text over the cap", () => {
    expect(() => store.post({ ...nil, content: "   " })).toThrow(
      MembersChatError,
    );
    try {
      store.post({ ...nil, content: "x".repeat(MEMBERS_CHAT_MAX_CHARS + 1) });
      throw new Error("unreachable");
    } catch (e) {
      expect((e as MembersChatError).code).toBe("too_long");
    }
    expect(
      store.post({ ...nil, content: "x".repeat(MEMBERS_CHAT_MAX_CHARS) })
        .content.length,
    ).toBe(MEMBERS_CHAT_MAX_CHARS);
    // A file alone is a message.
    const only = store.post({
      ...nil,
      content: "",
      attachments: [
        { filename: "f", originalName: "f", mediaType: "text/plain", size: 1 },
      ],
    });
    expect(only.content).toBe("");
  });

  it("skips a torn last line instead of losing the month", () => {
    const [a] = postN(1);
    const file = join(dir, "2026-08.jsonl");
    // Simulate a process dying mid-append.
    appendFileSync(file, '{"op":"post","id":"2026');
    const fresh = createMembersChatStore(dir);
    expect(fresh.get(a)).not.toBeNull();
    expect(fresh.page().messages.map((m) => m.id)).toEqual([a]);
  });

  it("keeps the whole posts of a torn line", () => {
    const [a] = postN(1);
    const file = join(dir, "2026-08.jsonl");
    // A cut write; the next post lands on the same line.
    appendFileSync(file, '{"op":"post","id":"2026');
    // The store folds its own append back, so the cut line also decides
    // whether this post returns its message.
    const b = store.post({ ...nil, content: "after the cut" })?.id;
    expect(b).toEqual(expect.any(String));
    clock += 1000;
    // A lost newline: the last two posts end up on one line.
    const [c, d] = postN(2);
    const text = readFileSync(file, "utf8");
    const glued = text.replace(/\n(?=[^\n]*\n$)/, "");
    writeFileSync(file, glued);
    expect(glued.split("\n").filter(Boolean)).toHaveLength(3);
    const fresh = createMembersChatStore(dir);
    expect(fresh.page().messages.map((m) => m.id)).toEqual([a, b, c, d]);
  });
});

describe("edit and delete", () => {
  it("edits in place and marks editedAt; a refused edit leaves the message alone", () => {
    const m = store.post({ ...nil, content: "draft" });
    clock += 5000;
    const edited = store.edit(m.id, "final");
    expect(edited?.content).toBe("final");
    expect(edited?.editedAt).toBe(AUG + 5000);
    expect(edited?.timestamp).toBe(AUG);
    // An edit is refused like a post: nothing, or over the cap.
    expect(() => store.edit(m.id, "   ")).toThrow(MembersChatError);
    expect(() =>
      store.edit(m.id, "x".repeat(MEMBERS_CHAT_MAX_CHARS + 1)),
    ).toThrow(MembersChatError);
    expect(createMembersChatStore(dir).get(m.id)?.content).toBe("final");
  });

  it("appends the edit and the delete to the month that holds the target", () => {
    const [old] = postN(1);
    clock = SEP;
    postN(1);
    store.edit(old, "changed later");
    const before = store.delete(old);
    expect(before?.content).toBe("changed later");
    const aug = readFileSync(join(dir, "2026-08.jsonl"), "utf-8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l).op);
    expect(aug).toEqual(["post", "edit", "delete"]);
    const sep = readFileSync(join(dir, "2026-09.jsonl"), "utf-8")
      .trim()
      .split("\n").length;
    expect(sep).toBe(1);
    expect(store.get(old)).toBeNull();
    // Second delete and edit-after-delete are no-ops.
    expect(store.delete(old)).toBeNull();
    expect(store.edit(old, "zombie")).toBeNull();
  });

  it("refuses a malformed id without touching the disk", () => {
    postN(1);
    const filesBefore = readdirSync(dir);
    expect(store.edit("nope", "x")).toBeNull();
    expect(store.delete("../2026-08")).toBeNull();
    expect(store.get("202608-zzzzzzzz")).toBeNull();
    expect(readdirSync(dir)).toEqual(filesBefore);
  });
});

describe("paging", () => {
  it("crosses a month boundary inside one page", () => {
    const aug = postN(2);
    clock = SEP;
    const sep = postN(2);
    const p = store.page({ limit: 3 });
    expect(p.messages.map((m) => m.id)).toEqual([aug[1], ...sep]);
    expect(p.hasMore).toBe(true);
    const rest = store.page({ limit: 3, before: aug[1] });
    expect(rest.messages.map((m) => m.id)).toEqual([aug[0]]);
    expect(rest.hasMore).toBe(false);
  });

  it("hasMore is false when the page ends exactly on the oldest message", () => {
    const ids = postN(3);
    const p = store.page({ limit: 3 });
    expect(p.messages.map((m) => m.id)).toEqual(ids);
    expect(p.hasMore).toBe(false);
  });

  it("skips deleted messages and still resolves a deleted cursor", () => {
    const ids = postN(5);
    store.delete(ids[2]);
    const p1 = store.page({ limit: 2 });
    expect(p1.messages.map((m) => m.id)).toEqual([ids[3], ids[4]]);
    store.delete(ids[3]);
    const p2 = store.page({ limit: 2, before: ids[3] });
    expect(p2.messages.map((m) => m.id)).toEqual([ids[0], ids[1]]);
    expect(p2.hasMore).toBe(false);
  });

  it("an unknown cursor pages from the top, and an empty store pages empty", () => {
    expect(store.page()).toEqual({ messages: [], hasMore: false, pinned: [] });
    const ids = postN(2);
    const p = store.page({ before: "202601-00000000" });
    expect(p.messages.map((m) => m.id)).toEqual(ids);
  });

  it("clamps the limit", () => {
    const ids = postN(MEMBERS_CHAT_MAX_PAGE + 1);
    expect(store.page({ limit: 0 }).messages.map((m) => m.id)).toEqual(
      ids.slice(-1),
    );
    const most = store.page({ limit: 10_000 });
    expect(most.messages.map((m) => m.id)).toEqual(ids.slice(1));
    expect(most.hasMore).toBe(true);
  });
});

describe("read pointer and unread count", () => {
  it("counts everything with no pointer, then only what is newer", () => {
    const ids = postN(4);
    expect(store.getReadPointer("u-pau")).toBeNull();
    expect(store.unreadCount("u-pau")).toBe(4);
    expect(store.setReadPointer("u-pau", ids[1])).toBe(ids[1]);
    expect(store.unreadCount("u-pau")).toBe(2);
    expect(store.setReadPointer("u-pau", ids[3])).toBe(ids[3]);
    expect(store.unreadCount("u-pau")).toBe(0);
    postN(1);
    expect(store.unreadCount("u-pau")).toBe(1);
  });

  it("never moves the pointer backward and ignores an unknown id", () => {
    const ids = postN(3);
    store.setReadPointer("u-pau", ids[2]);
    expect(store.setReadPointer("u-pau", ids[0])).toBe(ids[2]);
    expect(store.setReadPointer("u-pau", "202608-ffffffff")).toBe(ids[2]);
    expect(store.getReadPointer("u-pau")).toBe(ids[2]);
    // Persisted: a fresh store reads the same pointer.
    expect(createMembersChatStore(dir).getReadPointer("u-pau")).toBe(ids[2]);
  });

  it("counts across months, ignores deleted messages, and caps", () => {
    const aug = postN(2);
    clock = SEP;
    postN(3);
    store.setReadPointer("u-pau", aug[0]);
    expect(store.unreadCount("u-pau")).toBe(4);
    store.delete(aug[1]);
    expect(store.unreadCount("u-pau")).toBe(3);
    postN(MEMBERS_CHAT_UNREAD_CAP + 5);
    expect(store.unreadCount("u-pau")).toBe(MEMBERS_CHAT_UNREAD_CAP);
  });

  it("a deleted pointer target still anchors the count", () => {
    const ids = postN(3);
    store.setReadPointer("u-pau", ids[1]);
    store.delete(ids[1]);
    expect(store.unreadCount("u-pau")).toBe(1);
  });

  it("summary counts live messages after the pointer across months and caps the count", () => {
    const aug = postN(2);
    clock = SEP;
    const [sep] = postN(1);
    store.setReadPointer("u-pau", aug[0]);
    expect(store.summary("u-pau")).toEqual({
      readPointer: aug[0],
      unread: 2,
    });
    // A deleted message is not unread.
    store.delete(sep);
    expect(store.summary("u-pau")).toEqual({
      readPointer: aug[0],
      unread: 1,
    });
    postN(MEMBERS_CHAT_UNREAD_CAP + 5);
    expect(store.summary("u-nil")).toEqual({
      readPointer: null,
      unread: MEMBERS_CHAT_UNREAD_CAP,
    });
  });
});

// No usable pointer (none, or one that names no post) means "read up to the
// moment the reader joined": a new member does not open a chat with every old
// post unread (task 8b8b6001). A resolved pointer wins over the join time.
describe("unread floor at the join time", () => {
  const floored = (joined: Record<string, number>) =>
    createMembersChatStore(dir, {
      now: () => clock,
      joinedAt: (id) => joined[id] ?? null,
    });

  it("with no pointer counts only posts at or after the join time", () => {
    postN(2); // an older month
    clock = SEP;
    postN(2); // the join month, before the join
    const joined = clock;
    postN(3); // the first lands at the join time itself
    const s = floored({ "u-pau": joined });
    expect(s.getReadPointer("u-pau")).toBeNull();
    expect(s.unreadCount("u-pau")).toBe(3);
    expect(s.summary("u-pau")).toEqual({ readPointer: null, unread: 3 });
    // A reader with no join time keeps the full count.
    expect(s.unreadCount("u-zed")).toBe(7);
  });

  it("a resolved pointer ignores the join time", () => {
    const ids = postN(4);
    const s = floored({ "u-pau": clock + 60_000 });
    s.setReadPointer("u-pau", ids[0]);
    expect(s.unreadCount("u-pau")).toBe(3);
    expect(s.summary("u-pau")).toEqual({ readPointer: ids[0], unread: 3 });
  });

  it("a stored pointer that names no post falls back to the join time", () => {
    postN(3);
    const joined = clock;
    postN(2);
    const ghost = "202608-ffffffff";
    fs.writeFileSync(
      join(dir, "reads.json"),
      JSON.stringify({ "u-pau": ghost }) + "\n",
    );
    const s = floored({ "u-pau": joined });
    expect(s.getReadPointer("u-pau")).toBe(ghost);
    expect(s.unreadCount("u-pau")).toBe(2);
    expect(s.summary("u-pau")).toEqual({ readPointer: ghost, unread: 2 });
    // Without the option, the same pointer counts every post, as before.
    expect(createMembersChatStore(dir).unreadCount("u-pau")).toBe(5);
  });
});

describe("attachments", () => {
  it("saves under files/, dedupes identical uploads, suffixes different ones", () => {
    const a = store.saveAttachment(Buffer.from("one"), "text/plain", "n.txt");
    const same = store.saveAttachment(
      Buffer.from("one"),
      "text/plain",
      "n.txt",
    );
    const other = store.saveAttachment(
      Buffer.from("two"),
      "text/plain",
      "../n.txt",
    );
    expect(a?.filename).toBe("n.txt");
    expect(same?.filename).toBe("n.txt");
    expect(other?.filename).toBe("n_2.txt");
    expect(readdirSync(join(dir, "files")).sort()).toEqual([
      "n.txt",
      "n_2.txt",
    ]);
    expect(store.attachmentPath("n.txt")).toBe(join(dir, "files", "n.txt"));
  });

  it("refuses traversal and unknown names", () => {
    store.saveAttachment(Buffer.from("x"), "text/plain", "x.txt");
    expect(store.attachmentPath("x.txt")).toBe(join(dir, "files", "x.txt"));
    // reads.json exists, one level above files/.
    const [id] = postN(1);
    store.setReadPointer("u-pau", id);
    expect(readdirSync(dir)).toContain("reads.json");
    expect(store.attachmentPath("../reads.json")).toBeNull();
    expect(store.attachmentPath("..")).toBeNull();
    expect(store.attachmentPath("missing.txt")).toBeNull();
  });
});

it("folds idempotent reactions in the target month without moving any reader", () => {
  const message = store.post({ ...nil, content: "August" });
  store.setReadPointer(nil.userId, message.id);
  clock = SEP;
  const reactor = { ...pau, kind: "api" as const };
  expect(store.setThumbsUp(message.id, reactor, true)?.thumbsUp).toEqual([
    reactor,
  ]);
  const path = join(dir, "2026-08.jsonl");
  const saved = readFileSync(path, "utf8");
  store.setThumbsUp(message.id, reactor, true);
  expect(readFileSync(path, "utf8")).toBe(saved);
  // Replaying the same desired-state line is safe.
  const reactLine = saved.trim().split("\n").at(-1)!;
  appendFileSync(path, reactLine + "\n");
  store = createMembersChatStore(dir);
  expect(store.get(message.id)?.thumbsUp).toEqual([reactor]);
  expect([
    store.unreadCount(nil.userId),
    store.unreadCount(pau.userId),
  ]).toEqual([0, 1]);
  expect(store.page().messages.map((m) => m.id)).toEqual([message.id]);
  expect(store.setThumbsUp(message.id, reactor, false)?.thumbsUp).toEqual([]);
  store.delete(message.id);
  appendFileSync(
    path,
    reactLine +
      "\n" +
      JSON.stringify({
        op: "react",
        id: "202608-00000000",
        reactor,
        active: true,
      }) +
      "\n",
  );
  store = createMembersChatStore(dir);
  expect(store.page().messages).toEqual([]);
  expect(store.setThumbsUp(message.id, reactor, true)).toBeNull();
  expect(store.setThumbsUp("202608-00000000", reactor, true)).toBeNull();
});

describe("reply snapshots", () => {
  it("keeps a raw code-point snapshot across target edits, deletion and a process reload", () => {
    const target = store.post({
      ...nil,
      content: "**raw** " + "😀".repeat(210),
    });
    clock = SEP;
    const reply = store.post({ ...pau, content: "reply", replyTo: target.id });
    expect(reply.replyTo).toEqual({
      id: target.id,
      userName: "Nil",
      excerpt: "**raw** " + "😀".repeat(192),
    });
    expect(Array.from(reply.replyTo!.excerpt).length).toBe(200);
    store.edit(target.id, "changed");
    store.delete(target.id);
    const reopened = createMembersChatStore(dir);
    expect(reopened.get(reply.id)?.replyTo).toEqual(reply.replyTo);
    const direct = reopened.post({
      ...nil,
      content: "reply to reply",
      replyTo: reply.id,
    });
    expect(direct.replyTo).toEqual({
      id: reply.id,
      userName: "Pau",
      excerpt: "reply",
    });
    expect(() =>
      reopened.post({ ...nil, content: "late", replyTo: target.id }),
    ).toThrow(MembersChatError);
  });

  it("snapshots a file-only target by its file name", () => {
    const target = store.post({
      ...nil,
      content: "",
      attachments: [
        {
          filename: "a.pdf",
          originalName: "Report.pdf",
          mediaType: "application/pdf",
          size: 1,
        },
      ],
    });
    const reply = store.post({ ...pau, content: "thanks", replyTo: target.id });
    expect(reply.replyTo?.excerpt).toBe("Report.pdf");
  });
});

describe("pinned history index", () => {
  it("keeps pins across months and updates the cached list on edit, reaction, unpin and delete", () => {
    const old = store.post({ ...nil, content: "old month" });
    store.setPinned(old.id, true);
    clock = SEP;
    const latest = store.post({ ...pau, content: "new month" });
    store.setPinned(latest.id, true);
    expect(
      store.page({ limit: 1 }).pinned.map((message) => message.id),
    ).toEqual([latest.id, old.id]);
    expect(
      store.page({ limit: 1 }).messages.map((message) => message.id),
    ).toEqual([latest.id]);
    // full_state's count (task 133710db) is the page's pinned length, not the
    // loaded messages': one message on the page, two pins.
    expect(store.pinCount()).toBe(2);
    store.edit(old.id, "updated pin");
    expect(store.page().pinned[1].content).toBe("updated pin");
    store.setThumbsUp(old.id, { ...pau, kind: "user" }, true);
    expect(store.page().pinned[1].thumbsUp?.[0].userName).toBe("Pau");
    expect(
      createMembersChatStore(dir)
        .page()
        .pinned.map((message) => message.id),
    ).toEqual([latest.id, old.id]);
    // A cold store counts from the history scan.
    expect(createMembersChatStore(dir).pinCount()).toBe(2);
    store.setPinned(latest.id, false);
    expect(store.page().pinned.map((message) => message.id)).toEqual([old.id]);
    expect(store.pinCount()).toBe(1);
    store.delete(old.id);
    expect(store.page().pinned).toEqual([]);
    expect(store.pinCount()).toBe(0);
    expect(createMembersChatStore(dir).page().pinned).toEqual([]);
    expect(createMembersChatStore(dir).pinCount()).toBe(0);
  });

  it("serves 21 as a sentinel, permits more pins, and keeps repeated desired state idempotent", () => {
    const ids = postN(22);
    for (const id of ids) {
      clock++;
      store.setPinned(id, true);
    }
    const pins = store.page().pinned;
    expect(pins).toHaveLength(21);
    // The count is capped like the list, so the strip reads "20+" either way.
    expect(store.pinCount()).toBe(21);
    expect(pins.map((message) => message.id)).toEqual(ids.slice(1).reverse());
    const before = readFileSync(join(dir, "2026-08.jsonl"), "utf8");
    clock++;
    expect(store.setPinned(ids[21], true)?.pinnedAt).toBe(pins[0].pinnedAt);
    expect(readFileSync(join(dir, "2026-08.jsonl"), "utf8")).toBe(before);
    store.setPinned(ids[21], false);
    expect(store.page().pinned).toHaveLength(21);
    expect(store.page().pinned.at(-1)?.id).toBe(ids[0]);
    store.setPinned(ids[20], false);
    expect(store.page().pinned).toHaveLength(20);
    expect(store.pinCount()).toBe(20);
    expect(store.setPinned("unknown", true)).toBeNull();
  });
});

it("folds cold pin history once and does not reread old months on warm pages", () => {
  const old = store.post({ ...nil, content: "old" });
  store.setPinned(old.id, true);
  clock = SEP;
  store.post({ ...nil, content: "new" });
  const reopened = createMembersChatStore(dir);
  const read = spyOn(fs, "readFileSync");
  try {
    expect(reopened.page({ limit: 1 }).pinned[0].id).toBe(old.id);
    const coldReads = read.mock.calls.length;
    expect(coldReads).toBe(2);
    reopened.page({ limit: 1 });
    expect(read.mock.calls.length).toBe(coldReads);
    reopened.edit(old.id, "updated");
    const mutationReads = read.mock.calls.length;
    expect(reopened.page({ limit: 1 }).pinned[0].content).toBe("updated");
    expect(read.mock.calls.length).toBe(mutationReads);
  } finally {
    read.mockRestore();
  }
});

// A file that only deleted posts name is no longer served: attachmentPath is
// the lookup of the file routes and of a new post's attachments. The bytes
// stay on disk (docs/data-retention.md).
describe("files of deleted posts", () => {
  const save = (bytes: string, name: string) =>
    store.saveAttachment(Buffer.from(bytes), "text/plain", name)!;
  const postWith = (file: { filename: string }) =>
    store.post({
      ...nil,
      content: "",
      attachments: [
        {
          filename: file.filename,
          originalName: file.filename,
          mediaType: "text/plain",
          size: 1,
        },
      ],
    });

  it("a file only a deleted post names is not served, and stays on disk", () => {
    const file = save("one", "a.txt");
    const m = postWith(file);
    // The enabling condition: served while its post is live.
    expect(store.attachmentPath("a.txt")).toBe(join(dir, "files", "a.txt"));
    store.delete(m.id);
    expect(store.attachmentPath("a.txt")).toBeNull();
    expect(readdirSync(join(dir, "files"))).toContain("a.txt");
  });

  it("a file two live posts name stays served until both are deleted", () => {
    const first = save("same", "s.txt");
    const a = postWith(first);
    // The index is built here, before the second post: post() keeps it in step.
    expect(store.attachmentPath("s.txt")).not.toBeNull();
    const second = save("same", "s.txt");
    // The enabling condition: identical bytes reuse the one name.
    expect(second.filename).toBe(first.filename);
    const b = postWith(second);
    store.delete(a.id);
    expect(store.attachmentPath("s.txt")).not.toBeNull();
    store.delete(b.id);
    expect(store.attachmentPath("s.txt")).toBeNull();
  });

  it("an identical upload after the delete gets a new name; the old name stays dead", () => {
    const old = save("pic", "p.png");
    store.delete(postWith(old).id);
    expect(store.attachmentPath(old.filename)).toBeNull();
    const again = save("pic", "p.png");
    expect(again.filename).not.toBe(old.filename);
    expect(readFileSync(join(dir, "files", again.filename), "utf-8")).toBe(
      "pic",
    );
    // Served before its post (the composer posts after the upload) and after.
    expect(store.attachmentPath(again.filename)).not.toBeNull();
    postWith(again);
    expect(store.attachmentPath(again.filename)).not.toBeNull();
    expect(store.attachmentPath(old.filename)).toBeNull();
  });

  it("an uploaded file no post names yet is served", () => {
    store.delete(postWith(save("gone", "g.txt")).id);
    expect(store.attachmentPath("g.txt")).toBeNull();
    const staged = save("new", "n.txt");
    expect(store.attachmentPath(staged.filename)).toBe(
      join(dir, "files", "n.txt"),
    );
  });

  it("a new store on the same directory sees the same dead names", () => {
    const old = postWith(save("aug", "aug.txt"));
    const kept = postWith(save("both", "both.txt"));
    clock = SEP;
    postWith(save("sep", "sep.txt"));
    // Shared across months: the September post keeps both.txt served.
    postWith(save("both", "both.txt"));
    // Deleted in September; the delete line lands in the post's month.
    store.delete(old.id);
    store.delete(kept.id);
    const reopened = createMembersChatStore(dir, { now: () => clock });
    expect(reopened.attachmentPath("aug.txt")).toBeNull();
    expect(reopened.attachmentPath("both.txt")).not.toBeNull();
    expect(reopened.attachmentPath("sep.txt")).not.toBeNull();
  });

  it("folds history once: a second lookup reads no month file", () => {
    store.delete(postWith(save("x", "x.txt")).id);
    clock = SEP;
    postWith(save("y", "y.txt"));
    const reopened = createMembersChatStore(dir);
    const read = spyOn(fs, "readFileSync");
    const monthReads = () =>
      read.mock.calls.filter((c) => String(c[0]).endsWith(".jsonl")).length;
    try {
      expect(reopened.attachmentPath("x.txt")).toBeNull();
      // The enabling condition: the first lookup read history.
      const cold = monthReads();
      expect(cold).toBeGreaterThan(0);
      expect(reopened.attachmentPath("y.txt")).not.toBeNull();
      expect(reopened.attachmentPath("x.txt")).toBeNull();
      expect(monthReads()).toBe(cold);
    } finally {
      read.mockRestore();
    }
  });
});

// Only a missing file is an empty one (task df9949fa). Every other failed
// read throws, is not kept in memory, and nothing is written after it.
describe("a read that fails", () => {
  const month = () => join(dir, "2026-08.jsonl");
  const reads = () => join(dir, "reads.json");
  const text = (path: string) => readFileSync(path, "utf-8");
  const reopen = () => createMembersChatStore(dir, { now: () => clock });
  const attach = (filename: string) => ({
    filename,
    originalName: filename,
    mediaType: "text/plain",
    size: 1,
  });
  const save = (name: string) =>
    store.saveAttachment(Buffer.from(name), "text/plain", name)!;
  // One live post and one deleted post, each with a file of its own.
  function liveAndDeleted() {
    save("live.txt");
    save("dead.txt");
    const live = store.post({
      ...nil,
      content: "live",
      attachments: [attach("live.txt")],
    });
    const dead = store.post({
      ...nil,
      content: "dead",
      attachments: [attach("dead.txt")],
    });
    store.delete(dead.id);
    return { live, dead };
  }
  const served = (s: MembersChatStore) => ({
    live: s.attachmentPath("live.txt") !== null,
    dead: s.attachmentPath("dead.txt") !== null,
  });

  it("of reads.json keeps every member's mark, and the next mark read works", () => {
    const [first, second] = postN(2);
    store.setReadPointer("ana", first);
    store.setReadPointer("ben", first);
    const before = text(reads());
    const during = whileUnreadable(reads(), () => ({
      mark: outcome(() => store.setReadPointer("ana", second)),
      pointer: outcome(() => store.getReadPointer("ben")),
      unread: outcome(() => store.unreadCount("ben")),
    }));
    expect({ during, file: text(reads()) }).toEqual({
      during: { mark: "throws", pointer: "throws", unread: "throws" },
      file: before,
    });
    expect(store.setReadPointer("ana", second)).toBe(second);
    expect([store.getReadPointer("ana"), store.getReadPointer("ben")]).toEqual([
      second,
      first,
    ]);
  });

  it("of the month a mark points at moves no mark", () => {
    const [old] = postN(1);
    clock = SEP;
    const [next] = postN(1);
    store.setReadPointer("ana", old);
    const before = text(reads());
    const s = reopen();
    const mark = whileUnreadable(month(), () =>
      outcome(() => s.setReadPointer("ana", next)),
    );
    expect({ mark, file: text(reads()) }).toEqual({
      mark: "throws",
      file: before,
    });
    expect(s.setReadPointer("ana", next)).toBe(next);
  });

  // The two ways to an empty history: the month file, and the folder list.
  for (const [what, path] of [
    ["a month", month],
    ["the folder list", () => dir],
  ] as const) {
    it(`of ${what} hides no post and serves no deleted post's file afterwards`, () => {
      const { live } = liveAndDeleted();
      const calls: Record<string, (s: MembersChatStore) => unknown> = {
        page: (s) => s.page(),
        attachmentPath: (s) => s.attachmentPath("dead.txt"),
        pinCount: (s) => s.pinCount(),
        summary: (s) => s.summary("ana"),
        newestId: (s) => s.newestId(),
      };
      for (const [call, run] of Object.entries(calls)) {
        // A store that has read nothing yet, as after a restart.
        const s = reopen();
        const during = whileUnreadable(path(), () => outcome(() => run(s)));
        expect({
          call,
          during,
          page: s.page().messages.map((m) => m.id),
          served: served(s),
        }).toEqual({
          call,
          during: "throws",
          page: [live.id],
          served: { live: true, dead: false },
        });
      }
    });
  }

  it("of the month refuses every change to it and writes nothing; the same change then works", () => {
    const { live } = liveAndDeleted();
    const changes: Record<string, (s: MembersChatStore) => unknown> = {
      post: (s) => s.post({ ...nil, content: "again" }),
      edit: (s) => s.edit(live.id, "edited"),
      pin: (s) => s.setPinned(live.id, true),
      thumbsUp: (s) =>
        s.setThumbsUp(
          live.id,
          { kind: "user", userId: "u-pau", userName: "Pau" },
          true,
        ),
      delete: (s) => s.delete(live.id),
    };
    for (const [change, run] of Object.entries(changes)) {
      const s = reopen();
      const before = text(month());
      const during = whileUnreadable(month(), () => outcome(() => run(s)));
      expect({ change, during, wrote: text(month()) !== before }).toEqual({
        change,
        during: "throws",
        wrote: false,
      });
      const after = outcome(() => run(s));
      expect({
        change,
        done: after !== "throws" && after.value !== null,
        wrote: text(month()) !== before,
      }).toEqual({ change, done: true, wrote: true });
    }
  });

  it("of a reply's target is not a target that does not exist, and posts nothing", () => {
    const [target] = postN(1);
    clock = SEP;
    const s = reopen();
    const during = whileUnreadable(month(), () => {
      try {
        s.post({ ...nil, content: "reply", replyTo: target });
        return "posted";
      } catch (err) {
        return err instanceof MembersChatError ? err.code : "failed";
      }
    });
    expect({ during, files: readdirSync(dir) }).toEqual({
      during: "failed",
      files: ["2026-08.jsonl"],
    });
  });

  it("after the append does not fail a change that is on disk; memory equals a new read", () => {
    save("a.txt");
    // Both indexes are built and the month is in memory.
    const [first, second] = postN(2);
    store.setPinned(first, true);
    store.page();
    store.attachmentPath("a.txt");
    const attachments = [attach("a.txt")];
    const posted = whileUnreadable(month(), () => {
      const m = store.post({ ...nil, content: "with a file", attachments });
      store.edit(first, "edited");
      store.setThumbsUp(
        first,
        { kind: "user", userId: "u-pau", userName: "Pau" },
        true,
      );
      store.setPinned(second, true);
      store.setPinned(first, false);
      store.delete(second);
      return m;
    });
    // The caller's list is not the store's.
    attachments.pop();
    expect(posted?.content).toBe("with a file");
    expect(store.page()).toStrictEqual(reopen().page());
    // The enabling condition: the changes are in what both answer.
    expect(
      store.page().messages.map((m) => [m.content, m.attachments.length]),
    ).toEqual([
      ["edited", 0],
      ["with a file", 1],
    ]);
    expect(store.page().pinned).toEqual([]);
  });

  it("reads.json that does not parse holds no marks, and the chat still opens", () => {
    const [first] = postN(1);
    writeFileSync(reads(), '{"ana": "2026');
    expect(store.page().messages.map((m) => m.id)).toEqual([first]);
    expect(store.getReadPointer("ana")).toBeNull();
    expect(store.setReadPointer("ana", first)).toBe(first);
    expect(store.getReadPointer("ana")).toBe(first);
  });

  // An append that fails after it wrote: the disk was full before the newline
  // (jsonl-line.ts), or in the middle of the line.
  function failingAppend<T>(keep: (line: string) => string, step: () => T) {
    const real = fs.appendFileSync;
    const append = spyOn(fs, "appendFileSync").mockImplementation(((
      path: string,
      line: string,
    ) => {
      real(path, keep(line));
      throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
    }) as typeof fs.appendFileSync);
    try {
      const result = outcome(step);
      return { result, appends: append.mock.calls.length };
    } finally {
      append.mockRestore();
    }
  }

  it("a failed append leaves memory with what the disk holds", () => {
    const { live } = liveAndDeleted();
    const [pinned] = postN(1);
    // Both indexes are built.
    expect(served(store)).toEqual({ live: true, dead: false });
    expect(store.page().pinned).toEqual([]);
    const whole = (line: string) => line.slice(0, -1);
    const cut = (line: string) => line.slice(0, line.length / 2);
    const steps: [string, (line: string) => string, () => unknown][] = [
      ["a cut post", cut, () => store.post({ ...nil, content: "lost" })],
      ["a whole pin", whole, () => store.setPinned(pinned, true)],
      ["a whole post", whole, () => store.post({ ...nil, content: "kept" })],
      ["a whole delete", whole, () => store.delete(live.id)],
    ];
    for (const [step, keep, run] of steps) {
      const failed = failingAppend(keep, run);
      expect({ step, ...failed }).toEqual({
        step,
        result: "throws",
        appends: 1,
      });
      const fresh = reopen();
      expect({ step, page: store.page(), served: served(store) }).toEqual({
        step,
        page: fresh.page(),
        served: served(fresh),
      });
    }
    // The next post follows a torn line.
    store.post({ ...nil, content: "next" });
    expect(store.page()).toStrictEqual(reopen().page());
    // The enabling condition: the whole lines count, the cut one does not.
    const page = store.page();
    expect(page.messages.map((m) => m.content)).toEqual(["m0", "kept", "next"]);
    expect(page.pinned.map((m) => m.id)).toEqual([pinned]);
    expect(served(store)).toEqual({ live: false, dead: false });
  });
});
