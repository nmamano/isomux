// One save footer for Settings > Storage (task f34cd766): a block that fails,
// or is still loading, does not hold back the other's save, Cancel puts back
// only the block that failed, and one leave prompt in the footer guards both
// the unsaved edits and a running delete. Split from
// ui/settings-save-footer.storage.dom.test.tsx, which holds the saves,
// because the 5 s cap is per file.
//
// The fields are found by data-testid (copy is not asserted):
//   backup-interval-hours    number input
//   backup-copies            number input
//   backup-folder            text input, disabled when the env sets it
//   retention-compress-days  number input
//   retention-delete-off     checkbox, checked = automatic deletes off
//   retention-delete-days    number input
// The footer is the f0d50877 contract (ui/test-support/save-footer-contract.ts).
//
// Seam: the Settings page on the storage section, over setApiShim.
import { afterAll, afterEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
import type {
  BackupStatusWire,
  LogRetentionWire,
} from "../shared/contract-shapes.ts";

setUpDomTestFile();

const { act, cleanup, fireEvent } = await import("@testing-library/react");
const { ApiError, setApiShim } = await import("./api.ts");
const { selfUserRecord } = await import("./test-support/language-fixture.tsx");
const { deferred } = await import("./test-support/held-shape.ts");
const {
  EDITED,
  SAVED,
  footer,
  footerButtons,
  footerState,
  mountSettingsAt,
  settle,
} = await import("./test-support/save-footer-contract.ts");
const { translatorFor } = await import("../shared/i18n/translate.ts");

const { t } = translatorFor("en");

afterEach(() => cleanup());
afterAll(() => setApiShim(null));

const OWNER = { ...selfUserRecord(null), id: "owner", name: "Owner" };

const BACKUP: BackupStatusWire = {
  lastRunAt: null,
  ok: false,
  error: null,
  retention: 7,
  intervalHours: 24,
  destDir: "/backups",
  destDirFromEnv: false,
};

const RETENTION: LogRetentionWire = {
  compressAfterDays: 30,
  retention: "flat",
  stabilityDays: 21,
  deleteAfterDays: null,
  keepPerAgent: 2,
  lastRunAt: null,
  lastRun: null,
  lastError: null,
  running: false,
};

const PLAN = {
  target: "transcripts",
  policy: { olderThanDays: 90, keepPerAgent: 5 },
  candidates: [
    {
      path: "agent-1/session.jsonl",
      bytes: 100,
      agentId: "agent-1",
      sessionId: "session",
      ageDays: 100,
      mtimeMs: 0,
    },
  ],
  bytes: 100,
  skipped: [],
};

interface Write {
  method: string;
  path: string;
  body: unknown;
}

// A read answers the value, never ("wait"), or fails ("fail"). A write fails
// with `fail.<block>` as the server's message while it is set.
interface Server {
  backup: BackupStatusWire | "wait" | "fail";
  retention: LogRetentionWire | "wait" | "fail";
  fail: { backup: string | null; retention: string | null };
  // While set, a backup save answers only when it resolves.
  hold?: Promise<void>;
}

function serve(start: Partial<Omit<Server, "fail">> = {}) {
  const server: Server = {
    backup: BACKUP,
    retention: RETENTION,
    ...start,
    fail: { backup: null, retention: null },
  };
  const writes: Write[] = [];
  const apply = deferred<unknown>();
  const read = <T,>(value: T | "wait" | "fail"): Promise<T> =>
    value === "wait"
      ? new Promise<T>(() => {})
      : value === "fail"
        ? Promise.reject(new Error("unreachable"))
        : Promise.resolve(value);
  setApiShim(async (method, path, body) => {
    if (path.startsWith("/api/memory"))
      return { text: "", version: "0", size: 0, cap: 4000 };
    if (path === "/api/storage/usage")
      return {
        stateRoot: "/state",
        measuredAt: Date.now(),
        stateRootBytes: 0,
        categories: [],
        agents: [],
      };
    if (method === "GET" && path === "/api/backup/status")
      return read(server.backup);
    if (method === "GET" && path === "/api/storage/retention")
      return read(server.retention);
    if (method === "POST" && path === "/api/storage/prune") {
      if ((body as { apply?: boolean } | undefined)?.apply)
        return apply.promise;
      return { plan: PLAN, applied: null };
    }
    if (method === "GET") return {};
    writes.push({ method, path, body });
    if (path === "/api/backup/settings") {
      if (server.hold) await server.hold;
      if (server.fail.backup)
        throw new ApiError(400, "invalid_request", server.fail.backup);
      const b = body as {
        intervalHours?: number;
        retention?: number;
        dir?: string | null;
      };
      const was = server.backup as BackupStatusWire;
      const next: BackupStatusWire = {
        ...was,
        ...(b.intervalHours !== undefined
          ? { intervalHours: b.intervalHours }
          : {}),
        ...(b.retention !== undefined ? { retention: b.retention } : {}),
        ...("dir" in b ? { destDir: b.dir ?? "/default-backups" } : {}),
      };
      server.backup = next;
      return {
        ...next,
        oldBackupsDir: next.destDir !== was.destDir ? was.destDir : null,
      };
    }
    if (path === "/api/storage/retention") {
      if (server.fail.retention)
        throw new ApiError(400, "invalid_request", server.fail.retention);
      server.retention = {
        ...(server.retention as LogRetentionWire),
        ...(body as object),
      };
      return server.retention;
    }
    return {};
  });
  return { server, writes, apply };
}

async function mount() {
  const { view } = mountSettingsAt(
    { kind: "section", section: "storage" },
    { users: [OWNER], agents: [] },
  );
  await settle();
  await settle();
  const root = view.container;
  const field = (id: string) =>
    root.querySelector<HTMLInputElement>(`[data-testid="${id}"]`);
  const must = (id: string) => {
    const el = field(id);
    if (!el) throw new Error(`no field ${id}`);
    return el;
  };
  const type = async (id: string, value: string) => {
    await act(async () => {
      fireEvent.change(must(id), { target: { value } });
    });
  };
  const click = async (el: HTMLElement) => {
    await act(async () => {
      fireEvent.click(el);
    });
    await settle();
  };
  return {
    view,
    root,
    field,
    must,
    type,
    click,
    save: () => click(footerButtons(root).save),
    cancel: () => click(footerButtons(root).cancel),
    // The footer's error line.
    error: () =>
      footer(root).querySelector('[role="alert"]')?.textContent ?? "",
  };
}

type View = Awaited<ReturnType<typeof mount>>;

/** The sidebar row that reads `label`. */
function sidebarRow(root: HTMLElement, label: string): HTMLButtonElement {
  const row = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === label && !b.closest("[data-settings-footer]"),
  );
  if (!row) throw new Error(`no sidebar row ${label}`);
  return row;
}

const leave = (v: View) => v.click(sidebarRow(v.root, t("common.theme")));
const onStorage = (v: View) => v.field("backup-interval-hours") !== null;

/** The buttons of the footer's prompt that read `label`. */
const promptButtons = (v: View, label: string) =>
  [...footer(v.root).querySelectorAll("button")].filter(
    (b) => b.textContent === label,
  );

it("a block still loading, or unavailable, does not hold back a save of the other", async () => {
  for (const backup of ["wait", "fail"] as const) {
    const { writes } = serve({ backup });
    const v = await mount();
    const hours = v.field("backup-interval-hours");
    // Loading: drawn disabled; unavailable: not drawn.
    if (backup === "wait") expect(hours?.disabled).toBe(true);
    else expect(hours).toBeNull();
    await v.type("retention-compress-days", "10");
    expect({ backup, ...footerState(v.root) }).toEqual({ backup, ...EDITED });
    await v.save();
    expect({ backup, paths: writes.map((w) => w.path) }).toEqual({
      backup,
      paths: ["/api/storage/retention"],
    });
    v.view.unmount();
  }
  for (const retention of ["wait", "fail"] as const) {
    const { writes } = serve({ retention });
    const v = await mount();
    await v.type("backup-interval-hours", "12");
    expect({ retention, ...footerState(v.root) }).toEqual({
      retention,
      ...EDITED,
    });
    await v.save();
    expect({ retention, paths: writes.map((w) => w.path) }).toEqual({
      retention,
      paths: ["/api/backup/settings"],
    });
    v.view.unmount();
  }
});

it("a block whose save fails stays unsaved with its error in the footer, and the other block's save stands", async () => {
  const { server, writes } = serve();
  server.fail.backup = "backup folder is not writable";
  const v = await mount();
  await v.type("backup-folder", "/readonly");
  await v.type("retention-compress-days", "14");
  await v.save();
  expect(writes.map((w) => w.path).sort()).toEqual([
    "/api/backup/settings",
    "/api/storage/retention",
  ]);
  expect(v.error()).toContain("backup folder is not writable");
  expect(footerState(v.root)).toEqual(EDITED);
  expect(v.must("backup-folder").value).toBe("/readonly");
  expect(v.must("retention-compress-days").value).toBe("14");

  // The next Save sends only the block that is still unsaved.
  server.fail.backup = null;
  await v.save();
  expect(writes.slice(2)).toEqual([
    {
      method: "PUT",
      path: "/api/backup/settings",
      body: { dir: "/readonly" },
    },
  ]);
  expect(v.error()).toBe("");
  expect(footerState(v.root)).toEqual(SAVED);
});

it("Cancel after a partial failure puts back only the block that failed", async () => {
  // Each block in turn fails while the other saves: the page knows it saved.
  for (const failing of ["backup", "retention"] as const) {
    const { server } = serve();
    server.fail[failing] = `${failing} store is locked`;
    const v = await mount();
    await v.type("backup-copies", "4");
    await v.type("retention-compress-days", "9");
    await v.save();
    expect(v.error()).toContain(`${failing} store is locked`);
    await v.cancel();
    expect({
      failing,
      copies: v.must("backup-copies").value,
      compress: v.must("retention-compress-days").value,
      ...footerState(v.root),
    }).toEqual({
      failing,
      copies: failing === "backup" ? "7" : "4",
      compress: failing === "retention" ? "30" : "9",
      ...SAVED,
    });
    v.view.unmount();
  }
});

it("draws both blocks' fields disabled while a save runs", async () => {
  const { server } = serve();
  const v = await mount();
  const held = deferred<void>();
  server.hold = held.promise;
  await v.type("backup-copies", "4");
  await v.save();
  for (const id of [
    "backup-interval-hours",
    "backup-copies",
    "backup-folder",
    "retention-compress-days",
    "retention-delete-off",
  ])
    expect({ id, disabled: v.must(id).disabled }).toEqual({
      id,
      disabled: true,
    });
  await act(async () => held.resolve());
  await settle();
  expect(v.must("backup-copies").disabled).toBe(false);
  expect(v.must("retention-compress-days").disabled).toBe(false);
  expect(footerState(v.root)).toEqual(SAVED);
});

it("both saves failing shows both errors", async () => {
  const { server } = serve();
  server.fail.backup = "backup folder is not writable";
  server.fail.retention = "retention store is locked";
  const v = await mount();
  await v.type("backup-copies", "4");
  await v.type("retention-compress-days", "9");
  await v.save();
  expect(v.error()).toContain("backup folder is not writable");
  expect(v.error()).toContain("retention store is locked");
  expect(footerState(v.root)).toEqual(EDITED);
});

it("leaving with an edit in either block asks in the footer, and Discard leaves", async () => {
  for (const [id, value] of [
    ["backup-interval-hours", "12"],
    ["retention-compress-days", "12"],
  ] as const) {
    serve();
    const v = await mount();
    await v.type(id, value);
    await leave(v);
    expect({ id, stays: onStorage(v) }).toEqual({ id, stays: true });
    expect({
      id,
      discard: promptButtons(v, t("common.discard")).length,
    }).toEqual({ id, discard: 1 });
    // Cancel keeps the edit.
    const cancels = promptButtons(v, t("common.cancel"));
    await v.click(cancels[0]!);
    expect(v.must(id).value).toBe(value);
    expect(promptButtons(v, t("common.discard")).length).toBe(0);

    await leave(v);
    await v.click(promptButtons(v, t("common.discard"))[0]!);
    expect({ id, stays: onStorage(v) }).toEqual({ id, stays: false });
    v.view.unmount();
  }
});

it("leaving with nothing changed does not ask", async () => {
  serve();
  const v = await mount();
  await leave(v);
  expect(onStorage(v)).toBe(false);
});

it("leaving during a delete asks in the footer, and the delete's end drops the exit", async () => {
  const { apply } = serve();
  const v = await mount();
  const content = v.root;
  const button = (match: (text: string) => boolean) => {
    const all = [
      ...content.querySelectorAll<HTMLButtonElement>("button"),
    ].filter((b) => match(b.textContent ?? ""));
    if (all.length !== 1) throw new Error(`expected one button, ${all.length}`);
    return all[0]!;
  };
  await v.click(button((s) => s === t("settings.storage.preview")));
  const deleteCountLead = t("settings.storage.deleteCount", {
    count: 1,
    target: "\u0000",
  }).split("\u0000")[0]!;
  await v.click(button((s) => s.startsWith(deleteCountLead)));
  const confirm = [...content.querySelectorAll<HTMLInputElement>("input")].find(
    (i) => i.placeholder === t("settings.storage.confirmPlaceholder"),
  );
  if (!confirm) throw new Error("no confirm field");
  await act(async () => {
    fireEvent.change(confirm, { target: { value: "DELETE" } });
  });
  await v.click(button((s) => s === t("settings.storage.deletePermanently")));
  // The delete runs.
  expect(button((s) => s === t("settings.storage.deleting")).disabled).toBe(
    true,
  );

  await leave(v);
  expect(onStorage(v)).toBe(true);
  expect(footer(v.root).textContent).toContain(
    t("settings.storage.leaveConfirm"),
  );
  expect(promptButtons(v, t("settings.storage.leave")).length).toBe(1);
  // One prompt on the page.
  expect(
    [...v.root.querySelectorAll("button")].filter(
      (b) => b.textContent === t("settings.storage.leave"),
    ).length,
  ).toBe(1);

  // The delete ends: the prompt closes and the exit asked during it is
  // dropped.
  await act(async () => {
    apply.resolve({
      plan: PLAN,
      applied: { deleted: 1, bytes: 100, refused: [] },
    });
  });
  await settle();
  await settle();
  expect(onStorage(v)).toBe(true);
  expect(promptButtons(v, t("settings.storage.leave")).length).toBe(0);
});
