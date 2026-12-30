// The page "Finish the copy" (task 63490736), server side: who sees which row,
// and the one writer of copy-setup.json after the swap.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CopyOwner, CopySetupRes } from "../shared/office-copy.ts";
import {
  COPY_SETUP_FILE,
  type CopyFolder,
  type CopySetupFile,
} from "./office-copy-pause.ts";
import { copyRows, everyCopyRow, type CopyLive } from "./office-copy-rows.ts";
import { atomicWriteFileSync } from "./persistence.ts";

export interface CopyPageDeps {
  stateRoot: string;
  /** Read only while a row is open. */
  live(file: CopySetupFile): Promise<CopyLive>;
  /** The agents' folders that do not exist here: read once, at the first
   *  read. Not those of a member with their own OS user. */
  missingFolders(): CopyFolder[];
}

export interface CopyPageViewer {
  userId: string;
  owner: boolean;
}

export interface CopyPage {
  /** The viewer's part. Closes what is done, of every owner, and writes only
   *  a change. With no file or no open row it reads nothing else. */
  read(viewer: CopyPageViewer): Promise<CopySetupRes>;
  /** Closes a row for good. True for a row that is closed already; false for
   *  one that is not there or not the viewer's. */
  skip(viewer: CopyPageViewer, id: string): Promise<boolean>;
}

const nothing = (): CopySetupRes => ({
  rows: [],
  members: [],
  setAside: [],
  cut: [],
});

export function createCopyPage(deps: CopyPageDeps): CopyPage {
  const path = join(deps.stateRoot, COPY_SETUP_FILE);

  const load = (): CopySetupFile | null => {
    if (!existsSync(path)) return null;
    try {
      const file = JSON.parse(readFileSync(path, "utf8")) as CopySetupFile;
      if (file.version === 1 && Array.isArray(file.closed)) return file;
    } catch {
      // As a file of another shape.
    }
    console.error(`[move-in] ${COPY_SETUP_FILE} could not be read`);
    return null;
  };
  const save = (file: CopySetupFile) =>
    atomicWriteFileSync(path, JSON.stringify(file), 0o600);

  // One read or skip at a time: each reads the file, waits for the office's
  // answers, and writes.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const mine = last.then(run);
    last = mine.catch(() => {});
    return mine;
  };

  /** The file with what the first read adds, and the office now; null when
   *  no row is open. */
  const open = async (file: CopySetupFile) => {
    if (file.folders) {
      const closed = new Set(file.closed);
      if (everyCopyRow(file).every((r) => closed.has(r.id))) return null;
      return { file, live: await deps.live(file) };
    }
    const first = { ...file, folders: deps.missingFolders() };
    const live = await deps.live(first);
    const known = { ...first, osUsers: live.copiedMembers };
    save(known);
    return { file: known, live };
  };

  const isTheirs = (viewer: CopyPageViewer, owner: CopyOwner) =>
    owner.kind === "office" ? viewer.owner : owner.userId === viewer.userId;

  return {
    read: (viewer) =>
      inTurn(async () => {
        const stored = load();
        const now = stored && (await open(stored));
        if (!now) return nothing();
        const { open: rows, done } = copyRows(now.file, now.live);
        if (done.length > 0)
          save({ ...now.file, closed: [...now.file.closed, ...done] });
        const mine = rows.filter((r) => isTheirs(viewer, r.owner));
        if (!viewer.owner) return { ...nothing(), rows: mine };
        const { madeBy } = now.file.setup;
        const leftOf = (userId: string) =>
          rows.filter(
            (r) => r.owner.kind === "user" && r.owner.userId === userId,
          ).length;
        return {
          rows: mine,
          // The person who made the code first: they are often the viewer, whose
          // account in the old office is another one here.
          members: [
            ...now.live.userIds.filter((id) => id === madeBy),
            ...now.live.userIds.filter((id) => id !== madeBy),
          ]
            .filter((userId) => userId !== viewer.userId)
            .map((userId) => ({ userId, left: leftOf(userId) }))
            .filter((m) => m.left > 0),
          setAside: now.file.paused.setAside.map((s) => s.aside),
          cut: now.file.setup.cut,
        };
      }),

    skip: (viewer, id) =>
      inTurn(async () => {
        const stored = load();
        if (!stored) return false;
        const { file, live } = (await open(stored)) ?? {
          file: stored,
          live: await deps.live(stored),
        };
        const row = everyCopyRow(file, live).find((r) => r.id === id);
        if (!row || !isTheirs(viewer, row.owner)) return false;
        if (!file.closed.includes(id))
          save({
            ...file,
            closed: [...file.closed, id],
            skipped: [...(file.skipped ?? []), id],
          });
        return true;
      }),
  };
}
