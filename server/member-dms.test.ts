// The 1:1 chat folders when a read fails (task df9949fa): only a missing
// meta.json or root folder means "no chat". Real temp FS, no server.
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

import { createMemberDms, type MemberNameOf } from "./member-dms.ts";
import { outcome, whileUnreadable } from "./test-support/unreadable.ts";

const ana = { id: "ana", name: "Ana" };
const ben = { id: "ben", name: "Ben" };
const cat = { id: "cat", name: "Cat" };
const dan = { id: "dan", name: "Dan" };
const nameOf: MemberNameOf = (id) => ({ name: id, removed: false });

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "member-dms-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const say = (
  from: { id: string; name: string },
  to: { id: string; name: string },
  content: string,
) =>
  createMemberDms(root)
    .open(from, to)
    .post({ userId: from.id, userName: from.name, content });

describe("a 1:1 chat whose meta.json cannot be read", () => {
  it("is not a chat that does not exist", () => {
    const m = say(ben, ana, "hi");
    const dms = createMemberDms(root);
    const during = whileUnreadable(join(root, "ana-ben", "meta.json"), () => ({
      existing: outcome(() => dms.existing("ana", "ben")),
      storedName: outcome(() => dms.storedName("ana", "ben")),
    }));
    expect(during).toEqual({ existing: "throws", storedName: "throws" });
    expect(dms.existing("ana", "ben")?.newestId()).toBe(m.id);
    expect(dms.storedName("ana", "ben")).toBe("Ben");
  });

  it("is never taken over by the other pair of the same folder name", () => {
    // Ids that hold "-": both pairs come to the folder a-b-c.
    const first = [
      { id: "a", name: "A" },
      { id: "b-c", name: "B" },
    ] as const;
    const other = [
      { id: "a-b", name: "X" },
      { id: "c", name: "Y" },
    ] as const;
    say(first[0], first[1], "private");
    const meta = join(root, "a-b-c", "meta.json");
    const before = readFileSync(meta, "utf-8");
    const dms = createMemberDms(root);
    const during = whileUnreadable(meta, () =>
      outcome(() => dms.open(other[0], other[1]) !== null),
    );
    expect({ during, meta: readFileSync(meta, "utf-8") }).toEqual({
      during: "throws",
      meta: before,
    });
    // The same open with the file readable is refused too.
    expect(outcome(() => dms.open(other[0], other[1]) !== null)).toBe("throws");
    expect(dms.existing("a", "b-c")).not.toBeNull();
  });
});

describe("the chat list with files that cannot be read", () => {
  const list = () => createMemberDms(root).conversationsOf("ana", nameOf);

  // The office logs each chat it could not read.
  function logged<T>(step: () => T): { value: T; log: string } {
    const lines: unknown[][] = [];
    const spies = (["error", "warn"] as const).map((level) =>
      spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(args);
      }),
    );
    try {
      return { value: step(), log: lines.flat().map(String).join("\n") };
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  it("leaves out a chat whose meta.json fails, and keeps the others", () => {
    say(ben, ana, "from ben");
    say(cat, ana, "from cat");
    // A stray file in the root is no chat and no failure.
    writeFileSync(join(root, "stray.txt"), "x");
    const clean = logged(list);
    expect(clean.value.map((c) => c.peerId).sort()).toEqual(["ben", "cat"]);
    expect(clean.log).toBe("");
    const { value, log } = logged(() =>
      whileUnreadable(join(root, "ana-ben", "meta.json"), list),
    );
    expect(value.map((c) => [c.peerId, c.unread])).toEqual([["cat", 1]]);
    expect(log).toContain("ana-ben");
  });

  it("keeps the row of a chat whose posts or marks fail, with nothing unread", () => {
    say(ben, ana, "from ben");
    say(cat, ana, "from cat");
    const danPost = say(dan, ana, "from dan");
    createMemberDms(root).open(dan, ana).setReadPointer("dan", danPost.id);
    const month = `${new Date(danPost.timestamp).toISOString().slice(0, 7)}.jsonl`;
    const { value, log } = logged(() =>
      whileUnreadable(join(root, "ana-ben", month), () =>
        whileUnreadable(join(root, "ana-dan", "reads.json"), list),
      ),
    );
    const row = (peerId: string) => value.find((c) => c.peerId === peerId);
    const unknown = { readPointer: null, unread: 0, removed: false };
    expect(row("ben")).toEqual({
      peerId: "ben",
      peerName: "ben",
      lastAt: null,
      ...unknown,
    });
    expect(row("dan")).toMatchObject({ peerName: "dan", ...unknown });
    expect(row("cat")?.unread).toBe(1);
    expect(log).toContain("ana-ben");
    expect(log).toContain("ana-dan");
  });

  it("is empty for a missing root folder, and fails for one that cannot be read", () => {
    expect(
      createMemberDms(join(root, "none")).conversationsOf("ana", nameOf),
    ).toEqual([]);
    say(ben, ana, "from ben");
    expect(whileUnreadable(root, () => outcome(list))).toBe("throws");
    expect(list().map((c) => c.peerId)).toEqual(["ben"]);
  });
});
