// An ask that opens although it cannot be saved (keepUnsaved, task 520f054c):
// the low-disk card on a full disk. Seam: the store on a temp file whose
// writes fail on demand.

import { afterEach, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { createAskFilePersistence } from "./ask-persistence.ts";
import { createAskStore } from "./asks.ts";
import type { AskEntry } from "../shared/types.ts";
import {
  fileIn,
  recordingHistory,
  removeAskDirs,
} from "./test-support/ask-store-fixture.ts";

afterEach(removeAskDirs);

function fullDiskStore() {
  const { path } = fileIn();
  const disk = { full: true, saves: 0 };
  const told: string[] = [];
  const file = createAskFilePersistence(path);
  const open = () =>
    createAskStore({
      persistence: {
        ...file,
        save(entries) {
          disk.saves++;
          if (disk.full) throw new Error("ENOSPC");
          file.save(entries);
        },
      },
      history: recordingHistory().history,
      onChange: (c) => void told.push(`${c.kind} ${c.entry.id}`),
      onPage: (entry, event) => void told.push(`${event} ${entry.id}`),
    });
  const store = open();
  const create = (keepUnsaved?: true) => {
    const made = store.create({
      agentId: "",
      memberUserId: "u1",
      office: { feature: "disk", name: "Disk" },
      prompt: "The disk is full",
      page: { recipients: ["u1"], key: "k" },
      ...(keepUnsaved ? { keepUnsaved } : {}),
    });
    if (!made.ok) throw new Error(made.code);
    return made.entry;
  };
  const onDisk = () => {
    try {
      return (JSON.parse(readFileSync(path, "utf8")) as AskEntry[]).map(
        (e) => e.id,
      );
    } catch {
      return null;
    }
  };
  return { store, disk, told, create, onDisk, reopen: open };
}
type Fixture = ReturnType<typeof fullDiskStore>;

it("opens and rings on a failed save, and saveKept writes it once the disk takes it", () => {
  const { store, disk, told, create, onDisk, reopen } = fullDiskStore();
  const entry = create(true);
  expect(store.listAll().map((e) => e.id)).toEqual([entry.id]);
  expect(told).toEqual([`upserted ${entry.id}`, `created ${entry.id}`]);
  expect(store.saveKept()).toBe(false);
  expect(onDisk()).toBeNull();

  disk.full = false;
  expect(store.saveKept()).toBe(true);
  expect(onDisk()).toEqual([entry.id]);
  // What waited in memory is a normal entry for the next boot.
  expect(reopen().listAll()).toEqual(store.listAll());
  const saves = disk.saves;
  expect(store.saveKept()).toBe(true);
  expect(disk.saves).toBe(saves);
});

it.each([
  ["another create", (s: Fixture) => void s.create()],
  [
    "a raise with the same text",
    (s: Fixture) => {
      const [e] = s.store.listAll();
      expect(s.store.reraise(e.id, e.prompt)?.outcome).toBe("unchanged");
    },
  ],
])("is written with the next save that works: %s", (_name, save) => {
  const s = fullDiskStore();
  const entry = s.create(true);
  s.disk.full = false;
  save(s);
  expect(s.onDisk()).toContain(entry.id);
  const saves = s.disk.saves;
  expect(s.store.saveKept()).toBe(true);
  expect(s.disk.saves).toBe(saves);
});

it("another change that fails leaves it open and still waiting", () => {
  const { store, disk, create, onDisk } = fullDiskStore();
  const entry = create(true);
  expect(() => store.remove(entry.id, { outcome: "done" })).toThrow("ENOSPC");
  expect(store.get(entry.id)?.id).toBe(entry.id);
  expect(store.saveKept()).toBe(false);

  disk.full = false;
  store.remove(entry.id, { outcome: "done" });
  expect(store.saveKept()).toBe(true);
  expect(onDisk()).toEqual([]);
});

it("an ask without it is refused as before, and nothing waits", () => {
  const { store, disk, told, create } = fullDiskStore();
  expect(() => create()).toThrow("ENOSPC");
  expect(store.listAll()).toEqual([]);
  expect(told).toEqual([]);
  const saves = disk.saves;
  expect(store.saveKept()).toBe(true);
  expect(disk.saves).toBe(saves);
});
