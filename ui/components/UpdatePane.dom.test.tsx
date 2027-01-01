import { afterEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { StateCtx, DispatchCtx, initialState, reducer } =
  await import("../store.tsx");
const { ApiError, setApiShim } = await import("../api.ts");
const { UpdatePane } = await import("./UpdatePane.tsx");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { formatDateTime } = await import("../../shared/i18n/time.ts");

type Status = NonNullable<typeof initialState.updateInfo>;
const oldStatus: Extract<Status, { mode: "release" }> = {
  mode: "release",
  updateAvailable: true,
  securityUpdate: null,
  current: { release: "v2026.9.1", version: "v2026.9.1" },
  latest: { tag: "v2026.9.8", publishedAt: null, url: null },
  apply: { kind: "host" },
  // A release check has finished: only then can the pane say "up to date".
  checkedAt: 1_800_000_000_000,
};
const t = translatorFor("en").t;

afterEach(() => setApiShim(null));

function fixture(
  initial: Status = oldStatus,
  role: "owner" | "member" = "owner",
) {
  let post: () => Promise<unknown> = async () => ({ ok: true });
  const posts: unknown[] = [];
  const actions: { type: string }[] = [];
  setApiShim(async (method, path, body) => {
    if (path !== "/api/office/update")
      throw new Error(`Unexpected path ${path}`);
    if (method !== "POST") return { busyAgents: 0, status: initial };
    posts.push(body);
    return post();
  });
  const tree = (updateInfo = initial) => (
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
      <DispatchCtx.Provider value={(a) => void actions.push(a)}>
        <UpdatePane onClose={() => {}} />
      </DispatchCtx.Provider>
    </StateCtx.Provider>
  );
  const view = render(tree());
  return {
    view,
    actions,
    posts,
    show: (next: Status) => view.rerender(tree(next)),
    failPost: () => {
      post = async () => {
        throw new ApiError(500, "update_failed", "polkit denied");
      };
    },
    async start() {
      await act(async () => {});
      await act(async () => {
        fireEvent.click(
          view.getByRole("button", { name: t("settings.update.updateNow") }),
        );
      });
      await act(async () => {
        fireEvent.click(
          view.getByRole("button", {
            name: t("settings.update.updateNowBusy", { count: 0 }),
          }),
        );
      });
    },
  };
}

// The pane in a quiet state: the up-to-date branch, with no release body and
// no guide link. The copy button still copies (task acddc30f); returns what it
// put on the clipboard.
async function expectQuiet(view: ReturnType<typeof render>): Promise<string> {
  expect(
    view.queryByRole("heading", {
      name: t("settings.update.upToDateTitle"),
    }),
  ).not.toBeNull();
  expect(view.queryByText(t("settings.update.upToDate"))).not.toBeNull();
  expect(
    view.queryByRole("heading", { name: t("settings.update.newRelease") }),
  ).toBeNull();
  expect(
    view.queryByRole("link", { name: t("settings.update.updateGuide") }),
  ).toBeNull();
  let copied = "unset";
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void (copied = text) },
  });
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: t("common.copy") }));
  });
  expect(copied).not.toBe("unset");
  expect(copied.trim()).not.toBe("");
  return copied;
}

describe("update trigger", () => {
  it("an accepted launch hands over to the update screen", async () => {
    const f = fixture();
    await f.start();
    expect(f.actions).toEqual([
      { type: "update_launching" },
      { type: "update_clicked" },
    ]);
    // The updater installs the release the pane offered.
    expect(f.posts).toEqual([{ tag: "v2026.9.8" }]);
  });

  it("a refused launch stays in the pane with the error", async () => {
    const f = fixture();
    f.failPost();
    await f.start();
    expect(f.actions).toEqual([{ type: "update_launching" }]);
    expect(f.view.queryByText("polkit denied")).not.toBeNull();
    expect(
      f.view.queryByRole("button", {
        name: t("settings.update.updateNowBusy", { count: 0 }),
      }),
    ).not.toBeNull();
  });

  it("a source checkout shows the manual update steps", () => {
    const status: Status = {
      mode: "commit",
      updateAvailable: true,
      current: { release: null, sha: "old-sha" },
      latest: null,
      releaseStanding: "unknown",
      mainAhead: 1,
    };
    const { view } = fixture(status);
    expect(view.queryByText(t("settings.update.stepRefresh"))).not.toBeNull();
    // The commit branch, neither the release body nor the quiet one.
    for (const title of [
      "settings.update.newRelease",
      "settings.update.upToDateTitle",
    ] as const)
      expect(view.queryByRole("heading", { name: t(title) })).toBeNull();
  });
});

// The owner's own changes to the code (task c2cd1f7f). The version line says
// how many there are; the confirm step says what the update does with them.
describe("own changes to the code", () => {
  const branch = "before-update-0123abc";
  const withOwn = (
    commits: number,
    files: number,
    over: Partial<typeof oldStatus> = {},
  ): Status => ({
    ...oldStatus,
    current: {
      release: null,
      version: "v2026.9.1-137-gabc1234",
      base: "v2026.9.1",
    },
    ownChanges: {
      commits,
      files,
      release: "v2026.9.1",
      branch: files > 0 || commits === 0 ? null : branch,
    },
    ...over,
  });
  const count = (view: ReturnType<typeof render>) =>
    view.container
      .querySelector<HTMLElement>("[data-own-changes-count]")
      ?.getAttribute("data-own-changes-count") ?? null;
  const said = (view: ReturnType<typeof render>) =>
    view.container.querySelector<HTMLElement>("[data-own-changes]");
  const updateNow = (view: ReturnType<typeof render>, busy?: number) =>
    view.getByRole("button", {
      name:
        busy === undefined
          ? t("settings.update.updateNow")
          : t("settings.update.updateNowBusy", { count: busy }),
    }) as HTMLButtonElement;

  it("own commits: the confirm step names their branch, and one more click updates", async () => {
    const f = fixture(withOwn(137, 0));
    await act(async () => {});
    expect(count(f.view)).toBe("137");
    // The number of the raw version is not repeated beside it.
    expect(f.view.container.textContent).not.toContain("gabc1234");
    expect(said(f.view)).toBeNull();
    await act(async () => {
      fireEvent.click(updateNow(f.view));
    });
    expect(said(f.view)?.dataset.ownChanges).toBe("replaced");
    expect(said(f.view)?.textContent).toContain(branch);
    expect(said(f.view)?.textContent).toContain("137");
    await act(async () => {
      fireEvent.click(updateNow(f.view, 0));
    });
    expect(f.posts).toEqual([{ tag: "v2026.9.8" }]);
  });

  it("open files: the confirm step says so and names no branch, and the button still works", async () => {
    const f = fixture(withOwn(2, 135));
    await act(async () => {});
    expect(count(f.view)).toBe("137");
    await act(async () => {
      fireEvent.click(updateNow(f.view));
    });
    expect(said(f.view)?.dataset.ownChanges).toBe("open-files");
    expect(said(f.view)?.textContent).toContain("135");
    expect(said(f.view)?.textContent).not.toContain("before-update");
    expect(updateNow(f.view, 0).disabled).toBe(false);
  });

  it("the confirm step follows a commit made since the page opened", async () => {
    const f = fixture(withOwn(0, 1));
    await act(async () => {});
    await act(async () => {
      fireEvent.click(updateNow(f.view));
    });
    expect(said(f.view)?.dataset.ownChanges).toBe("open-files");
    f.show(withOwn(1, 0));
    expect(said(f.view)?.dataset.ownChanges).toBe("replaced");
    f.show(oldStatus);
    expect(said(f.view)).toBeNull();
  });

  it("none: neither line, in both steps", async () => {
    const f = fixture();
    await act(async () => {});
    expect(count(f.view)).toBeNull();
    await act(async () => {
      fireEvent.click(updateNow(f.view));
    });
    // The confirm step is open.
    expect(updateNow(f.view, 0).disabled).toBe(false);
    expect(said(f.view)).toBeNull();
  });

  it("an office that is up to date says it too, on the page and in the copy", async () => {
    const latest = { tag: "v2026.9.1", publishedAt: null, url: null };
    const { view } = fixture(
      withOwn(137, 0, { updateAvailable: false, latest }),
    );
    await act(async () => {});
    expect(count(view)).toBe("137");
    expect(await expectQuiet(view)).toContain("137");
  });
});

describe("last update note", () => {
  const NOTE = "Restored installer-managed firewall rule: 443/tcp.";
  const withNote: Status = {
    ...oldStatus,
    outcome: {
      target: "v2026.9.1",
      at: "2026-10-07T12:00:00Z",
      messages: [NOTE],
    },
  };

  it("an owner sees the installer's messages under a dated heading, a member does not", () => {
    const { view } = fixture(withNote);
    // The installer's sentence, as the box wrote it.
    expect(view.queryByText(NOTE)).not.toBeNull();
    const date = formatDateTime(
      "en",
      Date.parse("2026-10-07T12:00:00Z"),
      "fullDate",
    );
    expect(
      view.queryByRole("heading", {
        name: t("settings.update.lastUpdate", { date }),
      }),
    ).not.toBeNull();
    view.unmount();

    const member = fixture(withNote, "member").view;
    expect(
      member.queryByRole("heading", { name: t("settings.update.newRelease") }),
    ).not.toBeNull();
    expect(member.queryByText(NOTE)).toBeNull();
  });
});

describe("image deployments (no host updater)", () => {
  const en = translatorFor("en");
  const sha = "c".repeat(40);
  const imageStatus = (
    guide: "kubernetes" | "render" | "container" | "homebrew",
    release: string | null = null,
  ): Status => ({
    ...oldStatus,
    current: { release, version: release ?? sha },
    apply: { kind: "image", guide },
  });

  function renderImage(status: Status, role: "owner" | "member") {
    const calls: string[] = [];
    setApiShim(async (method, path) => {
      calls.push(`${method} ${path}`);
      return { busyAgents: 0, status };
    });
    const view = render(
      <StateCtx.Provider
        value={{
          ...initialState,
          hydrationEpoch: 1,
          updateInfo: status,
          sessionContext: {
            userId: role,
            username: role,
            role,
            currentSessionPrefix: "session",
            connectionId: "connection",
          },
        }}
      >
        <UpdatePane onClose={() => {}} />
      </StateCtx.Provider>,
    );
    return { view, calls };
  }

  it("offers no in-office update and calls no update route, for owners and members", async () => {
    for (const role of ["owner", "member"] as const) {
      const { view, calls } = renderImage(imageStatus("kubernetes"), role);
      await act(async () => {});
      expect(
        view.queryByRole("link", { name: en.t("settings.update.updateGuide") }),
      ).not.toBeNull();
      expect(
        view.queryByRole("button", { name: en.t("settings.update.updateNow") }),
      ).toBeNull();
      expect(view.queryByText(en.t("settings.update.ownerOnly"))).toBeNull();
      expect(calls).toEqual([]);
      view.unmount();
    }
  });

  it("links the platform guide and names the platform action", async () => {
    const guides = {
      kubernetes:
        "https://isomux.com/docs/hosting-kubernetes#update-the-office",
      render: "https://isomux.com/docs/hosting-render#update-the-office",
      container:
        "https://github.com/nmamano/isomux/blob/main/deploy/container/reference.md#updates",
    } as const;
    for (const guide of ["kubernetes", "render", "container"] as const) {
      const { view } = renderImage(imageStatus(guide), "owner");
      const link = view.getByRole("link", {
        name: en.t("settings.update.updateGuide"),
      });
      expect(link.getAttribute("href")).toBe(guides[guide]);
      const action =
        guide === "render"
          ? en.t("settings.update.imageRender")
          : en.t("settings.update.imageRelease", { tag: "v2026.9.8" });
      expect(link.parentElement?.textContent?.startsWith(action)).toBe(true);
      view.unmount();
    }
  });

  // A Homebrew install updates in two shell steps, in this order: the upgrade
  // installs the new keg, the restart moves the service onto it.
  it("a Homebrew install shows the upgrade and the restart, in the pane and on the clipboard", async () => {
    const upgrade = "brew upgrade isomux";
    const restart = "brew services restart isomux";
    const guideUrl =
      "https://isomux.com/docs/hosting-local#update-with-homebrew";
    const { view } = renderImage(imageStatus("homebrew", "v2026.9.1"), "owner");
    const link = view.getByRole("link", {
      name: en.t("settings.update.updateGuide"),
    });
    expect(link.getAttribute("href")).toBe(guideUrl);
    const commands = [...link.parentElement!.querySelectorAll("code")].map(
      (c) => c.textContent,
    );
    expect(commands).toEqual([upgrade, restart]);

    let copied = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void (copied = text) },
    });
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: en.t("common.copy") }));
    });
    expect(copied.includes(guideUrl)).toBe(true);
    expect(copied.indexOf(upgrade)).toBeGreaterThan(-1);
    expect(copied.indexOf(restart)).toBeGreaterThan(copied.indexOf(upgrade));
  });

  it("shows an untagged image as its short commit, a tagged one as its release, an unpinned host as its full version", () => {
    const untagged = renderImage(imageStatus("render"), "member");
    expect(
      untagged.view.queryByText(
        en.t("updateNotice.running", { sha: sha.slice(0, 7) }),
      ),
    ).not.toBeNull();
    expect(untagged.view.container.textContent?.includes(sha)).toBe(false);
    untagged.view.unmount();
    const tagged = renderImage(
      imageStatus("kubernetes", "v2026.9.1"),
      "member",
    );
    expect(tagged.view.queryByText("v2026.9.1")).not.toBeNull();
    tagged.view.unmount();
    const hostUnpinned = {
      ...oldStatus,
      current: { release: null, version: sha },
    } as Status;
    const host = renderImage(hostUnpinned, "member");
    expect(host.view.queryByText(sha)).not.toBeNull();
  });

  it("an image notice clears when the status goes quiet", async () => {
    const available = imageStatus("render");
    const quiet = { ...available, updateAvailable: false } as Status;
    setApiShim(async () => {
      throw new Error("no update route on an image");
    });
    const tree = (updateInfo: Status) => (
      <StateCtx.Provider
        value={{
          ...initialState,
          hydrationEpoch: 1,
          updateInfo,
          sessionContext: {
            userId: "owner",
            username: "owner",
            role: "owner",
            currentSessionPrefix: "session",
            connectionId: "connection",
          },
        }}
      >
        <UpdatePane onClose={() => {}} />
      </StateCtx.Provider>
    );
    const view = render(tree(available));
    expect(
      view.queryByRole("link", { name: en.t("settings.update.updateGuide") }),
    ).not.toBeNull();
    await act(async () => {
      view.rerender(tree(quiet));
    });
    await expectQuiet(view);
  });

  it("copies the platform action, not the host updater instructions", async () => {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void (copied = text) },
    });
    const host = renderImage(oldStatus, "owner");
    await act(async () => {
      fireEvent.click(
        host.view.getByRole("button", { name: en.t("common.copy") }),
      );
    });
    expect(copied.includes("isomux-update v2026.9.8")).toBe(true);
    host.view.unmount();

    const { view } = renderImage(imageStatus("render"), "owner");
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: en.t("common.copy") }));
    });
    expect(copied.includes("isomux-update")).toBe(false);
    // The running image as its short commit, as the pane shows it.
    expect(copied.includes(sha.slice(0, 7))).toBe(true);
    expect(copied.includes(sha)).toBe(false);
    expect(
      copied.includes(
        "https://isomux.com/docs/hosting-render#update-the-office",
      ),
    ).toBe(true);
  });
});

describe("an office with no update to offer", () => {
  const en = translatorFor("en");
  const onLatest: Status = {
    ...oldStatus,
    updateAvailable: false,
    current: { release: "v2026.9.8", version: "v2026.9.8" },
  };
  const sha = "c".repeat(40);
  const image = (
    guide: "render" | "kubernetes" | "container",
    release: string | null = null,
  ): Status => ({
    ...oldStatus,
    updateAvailable: false,
    current: { release, version: release ?? sha },
    apply: { kind: "image", guide },
  });

  // The UI reads only `updateAvailable`: the server decides whether a box on
  // or past Latest has an update, so host and image boxes take one branch.
  it("reads as up to date and offers no update, on a host or an image", async () => {
    // Each status with what the copy names: the running release or the short
    // commit, and the latest tag when one is known.
    for (const [status, names] of [
      [onLatest, ["v2026.9.8"]],
      [image("render"), [sha.slice(0, 7), "v2026.9.8"]],
      [{ ...image("kubernetes"), latest: null }, [sha.slice(0, 7)]],
      [image("container", "v2026.9.8"), ["v2026.9.8"]],
      [
        {
          ...onLatest,
          current: { release: "v2026.9.9", version: "v2026.9.9" },
        },
        ["v2026.9.9", "v2026.9.8"],
      ],
    ] as [Status, string[]][]) {
      const { view } = fixture(status);
      await act(async () => {});
      const copied = await expectQuiet(view);
      for (const name of names) expect(copied).toContain(name);
      expect(copied.includes(sha)).toBe(false);
      expect(
        view.queryByRole("button", {
          name: en.t("settings.update.updateNow"),
        }),
      ).toBeNull();
      // No release body: neither version line nor the latest tag.
      expect(view.container.textContent?.includes("v2026.9.8")).toBe(false);
      view.unmount();
    }
  });

  it("keeps the owner's last update note, in the pane and on the clipboard", async () => {
    const NOTE = "Restored installer-managed firewall rule: 443/tcp.";
    const status: Status = {
      ...onLatest,
      outcome: {
        target: "v2026.9.8",
        at: "2026-10-07T12:00:00Z",
        messages: [NOTE],
      },
    };
    const owner = fixture(status);
    expect(owner.view.queryByText(NOTE)).not.toBeNull();
    expect(await expectQuiet(owner.view)).toContain(NOTE);
    owner.view.unmount();
    const member = fixture(status, "member");
    expect(member.view.queryByText(NOTE)).toBeNull();
    expect(await expectQuiet(member.view)).not.toContain(NOTE);
  });

  it("a source checkout with nothing new copies what it runs", async () => {
    const commitSha = "d".repeat(40);
    const quiet: Status = {
      mode: "commit",
      updateAvailable: false,
      current: { release: null, sha: commitSha },
      latest: { tag: "v2026.9.8", url: null },
      releaseStanding: "ahead",
      mainAhead: 0,
      checkedAt: 1_800_000_000_000,
    };
    const { view } = fixture(quiet);
    const copied = await expectQuiet(view);
    expect(copied).toContain(commitSha.slice(0, 7));
    expect(copied.includes(commitSha)).toBe(false);
    expect(copied).toContain("v2026.9.8");
    view.unmount();

    // A box on a tag names the tag, not the commit.
    const tagged = fixture({
      ...quiet,
      current: { release: "v2026.9.8", sha: commitSha },
      latest: null,
      releaseStanding: "current",
    });
    const taggedCopy = await expectQuiet(tagged.view);
    expect(taggedCopy).toContain("v2026.9.8");
    expect(taggedCopy.includes(commitSha.slice(0, 7))).toBe(false);
  });
});

// Task 64773f9d: the installer keeps needrestart from restarting the office
// after a package upgrade, so the office says a restart is due and an owner
// picks the time. The pane reuses the update confirm (with the office-wide
// busy count) and calls the office restart route.
describe("a restart is due", () => {
  const onLatest: Status = {
    ...oldStatus,
    updateAvailable: false,
    current: { release: "v2026.9.8", version: "v2026.9.8" },
  };

  function restartFixture(status: Status, role: "owner" | "member") {
    const calls: string[] = [];
    setApiShim(async (method, path) => {
      calls.push(`${method} ${path}`);
      if (method === "GET" && path === "/api/office/update")
        return { busyAgents: 2, status };
      if (method === "POST" && path === "/api/office/restart")
        return { restarting: true };
      throw new Error(`Unexpected ${method} ${path}`);
    });
    const view = render(
      <StateCtx.Provider
        value={{
          ...initialState,
          hydrationEpoch: 1,
          updateInfo: status,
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
      </StateCtx.Provider>,
    );
    return { view, calls };
  }

  it("an owner restarts the office after the confirm with the busy count", async () => {
    const { view, calls } = restartFixture(
      { ...onLatest, restartDue: true },
      "owner",
    );
    await act(async () => {});
    expect(view.queryByText(t("settings.update.restartDue"))).not.toBeNull();
    await act(async () => {
      fireEvent.click(
        view.getByRole("button", { name: t("settings.update.restartNow") }),
      );
    });
    // The first click only asks: nothing restarts yet.
    expect(calls).not.toContain("POST /api/office/restart");
    await act(async () => {
      fireEvent.click(
        view.getByRole("button", {
          name: t("settings.update.restartNowBusy", { count: 2 }),
        }),
      );
    });
    expect(calls.filter((c) => c === "POST /api/office/restart")).toHaveLength(
      1,
    );
    view.unmount();
  });

  it("a member reads that a restart is due and has no way to restart", async () => {
    const { view, calls } = restartFixture(
      { ...onLatest, restartDue: true },
      "member",
    );
    await act(async () => {});
    expect(view.queryByText(t("settings.update.restartDue"))).not.toBeNull();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async () => {} },
    });
    // Every button the pane offers but Cancel, pressed twice (an ask and its
    // confirm): a Cancel pressed first would close any confirm before it.
    for (let round = 0; round < 2; round++) {
      for (const b of view.queryAllByRole("button")) {
        if (b.textContent === t("common.cancel")) continue;
        await act(async () => {
          fireEvent.click(b);
        });
      }
    }
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);
    view.unmount();
  });

  it("says nothing about a restart when none is due", async () => {
    const { view } = restartFixture(
      { ...onLatest, restartDue: false },
      "owner",
    );
    await act(async () => {});
    expect(view.queryByText(t("settings.update.restartDue"))).toBeNull();
    expect(
      view.queryByRole("button", { name: t("settings.update.restartNow") }),
    ).toBeNull();
    // The quiet pane, as before.
    await expectQuiet(view);
    view.unmount();
  });

  it("offers the update instead when one is available: the update restarts the office too", async () => {
    const { view } = restartFixture(
      { ...oldStatus, restartDue: true },
      "owner",
    );
    await act(async () => {});
    expect(
      view.queryByRole("button", { name: t("settings.update.updateNow") }),
    ).not.toBeNull();
    expect(
      view.queryByRole("button", { name: t("settings.update.restartNow") }),
    ).toBeNull();
    view.unmount();
  });
});

// Task b0cf7085: Ubuntu asks for a restart of the whole Hosted server. The
// button is in the customer's cloud.isomux.com account, so an owner gets the
// way there, and the office's own restart notice stands back.
describe("the server needs a restart", () => {
  const both = { restartDue: true, serverRestartDue: true } as const;
  const upToDate: Status = {
    ...oldStatus,
    updateAvailable: false,
    current: { release: "v2026.9.8", version: "v2026.9.8" },
  };
  const commits: Status = {
    mode: "commit",
    updateAvailable: true,
    current: { release: null, sha: "x".repeat(40) },
    latest: null,
    releaseStanding: "unknown",
    mainAhead: 3,
    checkedAt: 1_800_000_000_000,
  };
  const progress = (result: "requested" | "running" | "failed"): Status =>
    ({
      ...upToDate,
      progress: {
        attempt: result === "requested" ? null : "a".repeat(32),
        phase: result === "requested" ? null : "build",
        result,
      },
    }) as Status;

  // The notices of the pane, and of the text its copy button gives.
  async function read(status: Status, role: "owner" | "member") {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (s: string) => void (copied = s) },
    });
    const { view } = fixture(status, role);
    await act(async () => {});
    const section = view.container.querySelector("[data-server-restart-due]");
    const link = section?.querySelector("a");
    const seen = {
      pane: [
        section && "server",
        view.queryByText(t("settings.update.restartDue")) && "office",
      ].filter(Boolean),
      link: link
        ? [
            new URL(link.href).origin,
            link.target,
            link.rel.includes("noopener"),
          ]
        : null,
      restartsHere:
        view.queryByRole("button", {
          name: t("settings.update.restartNow"),
        }) !== null,
    };
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: t("common.copy") }));
    });
    expect(copied).not.toBe("");
    const text = [
      copied.includes("cloud.isomux.com") && "server",
      copied.includes("/api/office/restart") && "office",
    ].filter(Boolean);
    view.unmount();
    return { ...seen, text };
  }

  const LINK = ["https://cloud.isomux.com", "_blank", true];

  it.each([
    ["up to date", upToDate],
    ["a new release", oldStatus],
    ["new commits", commits],
    ["no finished check", { ...upToDate, checkedAt: undefined }],
    ["after a failed update", progress("failed")],
  ] as [string, Status][])(
    "%s: an owner gets the link to the cloud account, and no office restart",
    async (_name, status) => {
      expect(await read({ ...status, ...both }, "owner")).toEqual({
        pane: ["server"],
        link: LINK,
        restartsHere: false,
        text: ["server"],
      });
      expect((await read(status, "owner")).pane).toEqual([]);
    },
  );

  it("a member keeps the office's notice and never sees the server's", async () => {
    expect(await read({ ...upToDate, ...both }, "member")).toEqual({
      pane: ["office"],
      link: null,
      restartsHere: false,
      text: ["office"],
    });
    for (const status of [oldStatus, commits])
      expect(
        await read({ ...status, serverRestartDue: true }, "member"),
      ).toEqual({ pane: [], link: null, restartsHere: false, text: [] });
  });

  // The cloud account's restart is a hard reset: it would cut the update.
  it.each(["requested", "running"] as const)(
    "a %s update: no restart notice of either kind",
    async (result) => {
      expect(await read({ ...progress(result), ...both }, "owner")).toEqual({
        pane: [],
        link: null,
        restartsHere: false,
        text: [],
      });
    },
  );
});

// Task 24605cc1: the owner asks for a release check now. The status arrives as
// an update_status frame, so these go through the store.
describe("the release check button", () => {
  const T0 = 1_800_000_000_000;
  const quiet: Status = {
    ...oldStatus,
    updateAvailable: false,
    latest: { tag: "v2026.9.1", publishedAt: null, url: null },
    checkedAt: undefined,
  };
  const commit: Status = {
    mode: "commit",
    updateAvailable: false,
    current: { release: null, sha: "x".repeat(40) },
    latest: null,
    releaseStanding: "unknown",
    mainAhead: 0,
  };

  function pane(first: Status | null, role: "owner" | "member" = "owner") {
    let state = {
      ...initialState,
      hydrationEpoch: 1,
      sessionContext: {
        userId: role,
        username: role,
        role,
        currentSessionPrefix: "session",
        connectionId: "connection",
      },
    };
    const tree = () => (
      <StateCtx.Provider value={state}>
        <DispatchCtx.Provider value={() => {}}>
          <UpdatePane onClose={() => {}} />
        </DispatchCtx.Provider>
      </StateCtx.Provider>
    );
    const apply = (s: Status) => {
      state = reducer(state, { type: "update_status", ...s }) as typeof state;
    };
    if (first) apply(first);
    let answer = Promise.withResolvers<unknown>();
    let checks = 0;
    setApiShim(async (method, path, body) => {
      if (path === "/api/office/update" && method === "GET")
        return { busyAgents: 0, status: first };
      if (path !== "/api/office/update/check" || method !== "POST")
        throw new Error(`Unexpected call ${method} ${path}`);
      expect(body).toBeUndefined();
      checks++;
      return answer.promise;
    });
    const view = render(tree());
    const find = (attr: string) =>
      view.container.querySelector<HTMLButtonElement>(`[${attr}]`);
    return {
      checks: () => checks,
      dots: () =>
        !!find("data-update-checked")?.querySelector("[data-loading-dots]"),
      // Scalars only: bun dumps a DOM node on a failed assertion.
      button: () => {
        const b = find("data-update-check");
        return b ? (b.disabled ? "disabled" : "enabled") : "none";
      },
      line: () => find("data-update-checked")?.textContent?.trim() ?? "none",
      error: () =>
        find("data-update-check-error")?.textContent?.trim() ?? "none",
      offersRelease: () =>
        view.queryByRole("heading", {
          name: t("settings.update.newRelease"),
        }) !== null,
      frame: (s: Status) =>
        act(async () => {
          apply(s);
          view.rerender(tree());
        }),
      click: () =>
        act(async () => {
          answer = Promise.withResolvers<unknown>();
          fireEvent.click(find("data-update-check")!);
        }),
      settle: (error?: unknown) =>
        act(async () => {
          if (error) answer.reject(error);
          else answer.resolve({ status: quiet });
        }),
      unmount: () => view.unmount(),
    };
  }

  it("one click asks once, the button is off while the check runs, and the new release shows", async () => {
    const p = pane({ ...quiet, checkedAt: T0 });
    const before = p.line();
    expect(p.button()).toBe("enabled");
    await p.click();
    expect({ button: p.button(), checks: p.checks() }).toEqual({
      button: "disabled",
      checks: 1,
    });
    await p.frame({ ...oldStatus, checkedAt: T0 + 3 * 3600_000 });
    await p.settle();
    expect(p.offersRelease()).toBe(true);
    expect({ button: p.button(), error: p.error() }).toEqual({
      button: "enabled",
      error: "none",
    });
    expect(p.line()).not.toBe(before);
  });

  it("a member reads when the last check was and has no button", () => {
    const at = { ...quiet, checkedAt: T0 };
    const owner = pane(at);
    const line = owner.line();
    expect(line).not.toBe("none");
    owner.unmount();
    const member = pane(at, "member");
    expect({ button: member.button(), line: member.line() }).toEqual({
      button: "none",
      line,
    });
  });

  it("the line tells a time, no check yet and checks off apart, in both modes; no status yet shows as loading", () => {
    for (const s of [quiet, commit]) {
      const seen = [
        { ...s, checkedAt: T0 },
        { ...s, checkedAt: T0 + 3 * 3600_000 },
        s,
        { ...s, checksOff: true as const },
      ].map((status) => {
        const p = pane(status);
        const got = { line: p.line(), button: p.button(), dots: p.dots() };
        p.unmount();
        return got;
      });
      expect(new Set([...seen.map((x) => x.line), "none", ""]).size).toBe(6);
      expect(seen.map((x) => x.button)).toEqual([
        "enabled",
        "enabled",
        "enabled",
        "disabled",
      ]);
      expect(seen.some((x) => x.dots)).toBe(false);
    }
    expect(pane(null).dots()).toBe(true);
  });

  it("does not say up to date, in the pane or on the clipboard, before a check has finished or with checks off", async () => {
    for (const s of [quiet, commit]) {
      const read = async (status: Status) => {
        const { view } = fixture(status);
        let copied = "";
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: async (text: string) => void (copied = text) },
        });
        await act(async () => {
          fireEvent.click(view.getByRole("button", { name: t("common.copy") }));
        });
        const heading = view.getByRole("heading").textContent;
        const sentence = view.queryByText(t("settings.update.upToDate"));
        view.unmount();
        return {
          heading,
          says: sentence !== null,
          head: copied.split("\n")[0],
        };
      };
      const checked = await read({ ...s, checkedAt: T0 });
      expect(checked.says).toBe(true);
      expect(checked.heading).toBe(t("settings.update.upToDateTitle"));
      for (const status of [s, { ...s, checksOff: true as const }]) {
        const got = await read(status);
        expect(got.says).toBe(false);
        expect(["", checked.heading]).not.toContain(got.heading);
        expect(["", checked.head]).not.toContain(got.head);
      }
    }
  });

  it("a later finished check, such as the hourly one, clears the failure; another change of the status does not", async () => {
    const p = pane({ ...quiet, checkedAt: T0 });
    await p.click();
    await p.settle(new ApiError(502, "check_failed", "RAW"));
    const failure = p.error();
    expect(["none", ""]).not.toContain(failure);
    await p.frame({ ...quiet, checkedAt: T0, restartDue: true });
    expect(p.error()).toBe(failure);
    await p.frame({ ...quiet, checkedAt: T0 + 3600_000 });
    expect(p.error()).toBe("none");
  });

  it("each failure shows its own reason, without the raw error, and the next check clears it", async () => {
    const p = pane({ ...quiet, checkedAt: T0 });
    const limit = (retryAtMs: number) =>
      new ApiError(429, "check_limit", "RAW", { retryAtMs });
    const texts: string[] = [];
    for (const error of [
      limit(T0),
      limit(T0 + 3 * 3600_000),
      new ApiError(502, "check_failed", "RAW"),
      new ApiError(409, "check_off", "RAW"),
    ]) {
      await p.click();
      expect(p.error()).toBe("none");
      await p.settle(error);
      texts.push(p.error());
      expect(p.button()).toBe("enabled");
    }
    expect(new Set([...texts, "none", ""]).size).toBe(6);
    expect(texts.join(" ")).not.toContain("RAW");
    // The office did not answer at all.
    await p.click();
    await p.settle(new TypeError("RAW"));
    expect(["none", ""]).not.toContain(p.error());
    expect(p.error()).not.toContain("RAW");
    await p.click();
    await p.settle();
    expect(p.error()).toBe("none");
  });
});

// Task 8891d32a: the page of a marked release says what the release fixes,
// and an ordinary release has no extra line.
describe("a security update on the page", () => {
  const notes = (tag: string) => `https://example.com/releases/${tag}`;
  const release = (tag: string) => ({
    tag,
    publishedAt: null,
    url: notes(tag),
  });
  const LATEST = "v2026.9.8";
  const MARKED = "v2026.9.5";
  const ordinary = { ...oldStatus, latest: release(LATEST) };

  async function page(status: Status, role: "owner" | "member" = "owner") {
    const { view } = fixture(status, role);
    let copied = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void (copied = text) },
    });
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: t("common.copy") }));
    });
    const line = view.container.querySelector("[data-security-update]");
    const heading = (name: string) =>
      view.queryAllByRole("heading", { name }).length;
    const seen = {
      line: line?.textContent?.includes(t("settings.update.securityLine")),
      links: [...(line?.querySelectorAll("a") ?? [])].map((a) =>
        a.getAttribute("href"),
      ),
      headings: [
        heading(t("updateNotice.title.securityUpdate")),
        heading(t("settings.update.newRelease")),
      ],
    };
    view.unmount();
    return { seen, copied };
  }

  it("names the security update to owners and members, on a host and on an image", async () => {
    for (const [role, apply] of [
      ["owner", { kind: "host" }],
      ["member", { kind: "host" }],
      ["owner", { kind: "image", guide: "render" }],
    ] as const) {
      const { seen, copied } = await page(
        { ...ordinary, securityUpdate: release(LATEST), apply },
        role,
      );
      // The latest release's own notes link is in the list below the line.
      expect(seen).toEqual({ line: true, links: [], headings: [1, 0] });
      // The copied text is English, so it holds the page's English strings.
      expect(copied).toContain(t("updateNotice.title.securityUpdate"));
      expect(copied).toContain(t("settings.update.securityLine"));
      expect(copied).not.toContain(t("settings.update.newRelease"));
    }
  });

  it("behind a newer ordinary release, points at the marked release's notes", async () => {
    const { seen, copied } = await page({
      ...ordinary,
      securityUpdate: release(MARKED),
    });
    expect(seen).toEqual({
      line: true,
      links: [notes(MARKED)],
      headings: [1, 0],
    });
    const named = copied.split("\n").filter((l) => l.includes(MARKED));
    expect(named.length).toBe(1);
    expect(named[0]).toContain(notes(MARKED));
    // The update still goes to the latest release.
    expect(copied).toContain(`isomux-update ${LATEST}`);
  });

  it("an ordinary release has no security line, on the page or in the copy", async () => {
    const { seen, copied } = await page(ordinary);
    expect(seen).toEqual({ line: undefined, links: [], headings: [0, 1] });
    expect(copied).toContain(t("settings.update.newRelease"));
    expect(copied).not.toContain(t("settings.update.securityLine"));
  });
});
