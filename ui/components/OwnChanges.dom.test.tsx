// The Updates page with changed files of the owner (task 5371cbf1): files that
// are not committed hold "Update now" back, the page sees the commit by itself,
// and the list names the files. The update card's side is in
// ui/log-view/ask-action-office.dom.test.tsx.
import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { StateCtx, DispatchCtx, initialState } = await import("../store.tsx");
const { ApiError, setApiShim } = await import("../api.ts");
const { UpdatePane } = await import("./UpdatePane.tsx");
const { OWN_CHANGES_POLL_MS } = await import("./OwnChanges.tsx");
type OwnFiles = import("../../shared/types.ts").OwnFiles;
type Status = NonNullable<typeof initialState.updateInfo>;
type Release = Extract<Status, { mode: "release" }>;

const withOwn = (
  commits: number,
  files: number,
  over: Partial<Release> = {},
): Status => ({
  mode: "release",
  updateAvailable: true,
  securityUpdate: null,
  current: {
    release: null,
    version: "v2026.9.1-3-gabc1234",
    base: "v2026.9.1",
  },
  latest: { tag: "v2026.9.8", publishedAt: null, url: null },
  apply: { kind: "host" },
  checkedAt: 1_800_000_000_000,
  ...(commits + files > 0
    ? {
        ownChanges: {
          commits,
          files,
          release: "v2026.9.1",
          branch: files > 0 ? null : "before-update-0123abc",
        },
      }
    : {}),
  ...over,
});
const listOf = (...names: string[]): OwnFiles => ({
  // "+": not committed.
  files: names.map((n) => ({ path: n.replace(/^\+/, ""), open: n[0] === "+" })),
  more: 0,
});

let visibility: DocumentVisibilityState = "visible";
beforeEach(() => {
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => visibility === "hidden",
  });
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  setApiShim(null);
  delete (document as { visibilityState?: unknown }).visibilityState;
  delete (document as { hidden?: unknown }).hidden;
});

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
const wait = async (ms: number) => {
  act(() => void jest.advanceTimersByTime(ms));
  await settle();
};
async function look(next: DocumentVisibilityState): Promise<void> {
  visibility = next;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    if (next === "visible") window.dispatchEvent(new Event("focus"));
  });
  await settle();
}

function open(
  initial: Status,
  {
    role = "owner",
    ownFiles = listOf(),
    holds = false,
    fails = false,
  }: {
    role?: "owner" | "member";
    ownFiles?: OwnFiles | null;
    holds?: boolean;
    fails?: boolean;
  } = {},
) {
  const posts: unknown[] = [];
  const office = {
    reads: 0,
    ownFiles,
    fails,
    // While set, no read is answered before `answer()`.
    holds,
  };
  let held: (() => void)[] = [];
  setApiShim(async (method, path, body) => {
    if (path !== "/api/office/update") throw new Error(`Unexpected ${path}`);
    if (method === "POST") {
      posts.push(body);
      return { ok: true };
    }
    office.reads++;
    if (office.holds) await new Promise<void>((r) => held.push(r));
    if (office.fails) throw new ApiError(500, "internal", "no");
    return { busyAgents: 0, status: initial, ownFiles: office.ownFiles };
  });
  const tree = (updateInfo: Status) => (
    <StateCtx.Provider
      value={{
        ...initialState,
        hydrationEpoch: 1,
        updateInfo,
        sessionContext: {
          userId: role,
          username: role,
          role,
          currentSessionPrefix: "session",
          connectionId: "connection",
        },
      }}
    >
      <DispatchCtx.Provider value={() => {}}>
        <UpdatePane onClose={() => {}} />
      </DispatchCtx.Provider>
    </StateCtx.Provider>
  );
  const view = render(tree(initial));
  const one = <T extends HTMLElement>(selector: string) =>
    view.container.querySelector<T>(selector);
  const toggle = () => one<HTMLButtonElement>("[data-own-files-toggle]");
  return {
    office,
    posts,
    one,
    toggle,
    update: () => one<HTMLButtonElement>("[data-update-now]"),
    step: () => one("[data-update-now]")?.dataset.updateNow ?? null,
    said: () => one("[data-own-changes]")?.dataset.ownChanges ?? null,
    // What the open list shows; null while it is closed.
    rows: () => {
      if (!one("[data-own-files]")) return null;
      return [
        ...view.container.querySelectorAll<HTMLElement>("[data-own-file]"),
      ].map(
        (el) =>
          `${el.dataset.ownFileState === "open" ? "+" : ""}${el.dataset.ownFile}`,
      );
    },
    async show(next: Status) {
      view.rerender(tree(next));
      await settle();
    },
    async answer() {
      const now = held;
      held = [];
      for (const go of now) go();
      await settle();
    },
    async click(el: HTMLElement | null) {
      if (!el) throw new Error("nothing to click");
      act(() => void fireEvent.click(el));
      await settle();
    },
  };
}

describe("Update now and files that are not committed", () => {
  it("is dimmed from the first step with the reason beside it, and comes back after the commit", async () => {
    const p = open(withOwn(2, 135));
    await settle();
    expect(p.update()?.disabled).toBe(true);
    expect(p.said()).toBe("open-files");
    // The open files, and no branch: their commit gives it another name.
    expect(p.one("[data-own-changes]")?.textContent).toContain("135");
    expect(p.one("[data-own-changes]")?.textContent).not.toContain("before-");
    expect(p.one("[data-own-changes-count]")?.dataset.ownChangesCount).toBe(
      "137",
    );
    const dimmed = p.update()!.style.cssText;
    await p.click(p.update());
    expect(p.step()).toBe("");
    await p.show(withOwn(3, 0));
    expect(p.update()?.disabled).toBe(false);
    expect(p.update()!.style.cssText).not.toBe(dimmed);
    // What happens to the commits is the confirm step's line.
    expect(p.said()).toBeNull();
    await p.click(p.update());
    expect(p.said()).toBe("replaced");
    await p.click(p.update());
    expect(p.posts).toEqual([{ tag: "v2026.9.8" }]);
  });

  // The click on the first step asks the office, which can find a new file.
  it("a file changed while it asks to confirm puts it back to the first step", async () => {
    const p = open(withOwn(1, 0));
    await settle();
    await p.click(p.update());
    expect(p.step()).toBe("confirm");
    await p.show(withOwn(1, 1));
    expect(p.step()).toBe("");
    expect(p.update()?.disabled).toBe(true);
    await p.show(withOwn(2, 0));
    expect(p.step()).toBe("");
    expect(p.update()?.disabled).toBe(false);
    expect(p.posts).toEqual([]);
  });

  it("files that a cut update left do not hold back the update that finishes it", async () => {
    const p = open(
      withOwn(0, 4, {
        progress: {
          attempt: null,
          phase: "fetch",
          result: "failed",
          cut: true,
        },
      }),
    );
    await settle();
    expect(p.update()?.disabled).toBe(false);
    expect(p.said()).toBeNull();
    await p.click(p.update());
    expect(p.said()).toBeNull();
    await p.click(p.update());
    expect(p.posts).toEqual([{ tag: "v2026.9.8" }]);
  });

  // The updater writes into the checkout while it runs: those files are not the
  // owner's, and nobody may commit them.
  it.each(["requested", "running"] as const)(
    "files changed by an update that is %s are not called the owner's",
    async (result) => {
      const p = open(
        withOwn(0, 4, { progress: { attempt: null, phase: null, result } }),
      );
      await settle();
      expect(p.update()?.disabled).toBe(false);
      expect(p.said()).toBeNull();
      const before = p.office.reads;
      await wait(2 * OWN_CHANGES_POLL_MS);
      expect(p.office.reads).toBe(before);
    },
  );

  it("an update that failed and left nothing changes nothing of the rule", async () => {
    const p = open(
      withOwn(0, 4, {
        progress: { attempt: null, phase: "validate", result: "failed" },
      }),
    );
    await settle();
    expect(p.update()?.disabled).toBe(true);
    expect(p.said()).toBe("open-files");
  });
});

describe("the page asks the office again", () => {
  it("every few seconds while open files hold the update back, and no longer", async () => {
    const p = open(withOwn(0, 1));
    await settle();
    let before = p.office.reads;
    for (let i = 1; i <= 3; i++) {
      await wait(OWN_CHANGES_POLL_MS);
      expect(p.office.reads).toBe(before + i);
    }
    await p.show(withOwn(1, 0));
    before = p.office.reads;
    await wait(4 * OWN_CHANGES_POLL_MS);
    await look("visible");
    expect(p.office.reads).toBe(before);
  });

  it("not while the tab is hidden, and at once when it is back", async () => {
    const p = open(withOwn(0, 1));
    await settle();
    await look("hidden");
    const before = p.office.reads;
    await wait(4 * OWN_CHANGES_POLL_MS);
    expect(p.office.reads).toBe(before);
    await look("visible");
    expect(p.office.reads).toBe(before + 1);
  });

  it("one read at a time", async () => {
    const p = open(withOwn(0, 1));
    await settle();
    p.office.holds = true;
    const before = p.office.reads;
    await wait(4 * OWN_CHANGES_POLL_MS);
    await look("visible");
    expect(p.office.reads).toBe(before + 1);
    p.office.holds = false;
    await p.answer();
    await wait(OWN_CHANGES_POLL_MS);
    expect(p.office.reads).toBe(before + 2);
  });

  it("goes on after a read that failed", async () => {
    const p = open(withOwn(0, 1));
    await settle();
    p.office.fails = true;
    await wait(OWN_CHANGES_POLL_MS);
    const before = p.office.reads;
    await wait(OWN_CHANGES_POLL_MS);
    expect(p.office.reads).toBe(before + 1);
  });

  it("never for a member who is no owner", async () => {
    const p = open(withOwn(0, 1), { role: "member" });
    await settle();
    await wait(4 * OWN_CHANGES_POLL_MS);
    expect(p.office.reads).toBe(0);
    expect(p.toggle()).toBeNull();
  });
});

describe("the list of changed files", () => {
  it("is closed at first; it opens with both kinds in the office's order and how many more there are, and closes again", async () => {
    const ownFiles = { ...listOf("+b.ts", "+new/", "a.ts"), more: 7 };
    const p = open(withOwn(2, 2), { ownFiles });
    await settle();
    expect(p.rows()).toBeNull();
    expect(p.toggle()?.getAttribute("aria-expanded")).toBe("false");
    await p.click(p.toggle());
    expect(p.rows()).toEqual(["+b.ts", "+new/", "a.ts"]);
    expect(p.toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(p.one("[data-own-files-more]")?.dataset.ownFilesMore).toBe("7");
    expect(p.one("[data-own-files-more]")?.textContent).toContain("7");
    expect(p.one("[data-own-files-empty]")).toBeNull();
    // A row says by more than its place that it is not committed.
    const text = (path: string) =>
      p.one(`[data-own-file="${path}"]`)!.textContent!.replace(path, "").trim();
    expect(text("b.ts")).not.toBe("");
    expect(text("new/")).toBe(text("b.ts"));
    expect(text("a.ts")).toBe("");
    await p.click(p.toggle());
    expect(p.rows()).toBeNull();
  });

  it("with no more than it shows, it says nothing of more", async () => {
    const p = open(withOwn(1, 0), { ownFiles: listOf("a.ts") });
    await settle();
    await p.click(p.toggle());
    expect(p.rows()).toEqual(["a.ts"]);
    expect(p.one("[data-own-files-more]")).toBeNull();
  });

  it("does not open before its data: the button shows that it loads", async () => {
    const p = open(withOwn(1, 0), { ownFiles: listOf("a.ts"), holds: true });
    await settle();
    expect(p.toggle()?.hasAttribute("data-loading")).toBe(false);
    await p.click(p.toggle());
    expect(p.toggle()?.hasAttribute("data-loading")).toBe(true);
    expect(p.rows()).toBeNull();
    expect(p.one("[data-own-files-empty], [data-own-files-failed]")).toBeNull();
    p.office.holds = false;
    await p.answer();
    expect(p.rows()).toEqual(["a.ts"]);
    expect(p.toggle()?.hasAttribute("data-loading")).toBe(false);
  });

  it("own commits that change no file say so", async () => {
    const p = open(withOwn(1, 0));
    await settle();
    await p.click(p.toggle());
    expect(p.one("[data-own-files-empty]")).not.toBeNull();
    expect(p.rows()).toEqual([]);
    expect(p.one("[data-own-files-failed]")).toBeNull();
  });

  it("a read that fails later leaves the open list as it is", async () => {
    const p = open(withOwn(0, 1), { ownFiles: listOf("+a.ts") });
    await settle();
    await p.click(p.toggle());
    expect(p.rows()).toEqual(["+a.ts"]);
    p.office.fails = true;
    const before = p.office.reads;
    await wait(OWN_CHANGES_POLL_MS);
    expect(p.office.reads).toBe(before + 1);
    expect(p.rows()).toEqual(["+a.ts"]);
    expect(p.one("[data-own-files-failed]")).toBeNull();
  });

  it.each(["the read fails", "git could not list them"])(
    "%s: it says so, and a later click reads again",
    async (why) => {
      const p = open(
        withOwn(1, 0),
        why === "the read fails" ? { fails: true } : { ownFiles: null },
      );
      await settle();
      await p.click(p.toggle());
      expect(p.one("[data-own-files-failed]")).not.toBeNull();
      expect(p.one("[data-own-files-empty]")).toBeNull();
      p.office.fails = false;
      p.office.ownFiles = listOf("a.ts");
      for (let i = 0; i < 2 && !p.rows()?.length; i++)
        await p.click(p.toggle());
      expect(p.rows()).toEqual(["a.ts"]);
      expect(p.one("[data-own-files-failed]")).toBeNull();
    },
  );

  // One file committed and another one changed: the numbers do not move.
  it("an open list takes the names of each new read", async () => {
    const p = open(withOwn(1, 1), { ownFiles: listOf("+a.ts") });
    await settle();
    await p.click(p.toggle());
    p.office.ownFiles = listOf("+b.ts", "a.ts");
    await wait(OWN_CHANGES_POLL_MS);
    expect(p.rows()).toEqual(["+b.ts", "a.ts"]);
  });

  it("with own commits only, an open list follows a new commit", async () => {
    const p = open(withOwn(1, 0), { ownFiles: listOf("a.ts") });
    await settle();
    await p.click(p.toggle());
    p.office.ownFiles = listOf("a.ts", "b.ts");
    await p.show(withOwn(2, 0));
    expect(p.rows()).toEqual(["a.ts", "b.ts"]);
  });

  it("is there too with no update to install: up to date, and on a source checkout", async () => {
    const own = withOwn(1, 1).ownChanges;
    const quiet = withOwn(1, 1, { updateAvailable: false });
    const source: Status = {
      mode: "commit",
      updateAvailable: true,
      current: { release: null, sha: "abc1234" },
      latest: null,
      releaseStanding: "unknown",
      mainAhead: 1,
      checkedAt: 1_800_000_000_000,
      ownChanges: own,
    };
    for (const status of [
      quiet,
      source,
      { ...source, updateAvailable: false, mainAhead: 0 },
    ]) {
      const p = open(status, { ownFiles: listOf("+b.ts", "a.ts") });
      await settle();
      expect(p.update()).toBeNull();
      await p.click(p.toggle());
      expect(p.rows()).toEqual(["+b.ts", "a.ts"]);
    }
  });

  it("is not there with no changes of the owner's own", async () => {
    const p = open(withOwn(0, 0));
    await settle();
    expect(p.update()?.disabled).toBe(false);
    expect(p.toggle()).toBeNull();
  });
});
