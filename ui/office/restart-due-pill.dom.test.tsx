// Task 64773f9d: the office header says a restart is due (a package upgrade
// replaced a library the office runs, and the installer keeps needrestart from
// restarting it) where it says an update is available, on desktop and on a
// phone, and it opens the Updates pane. An available update wins: the update
// restarts the office too. Zero LLM.

import { describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { OfficeView } = await import("./OfficeView.tsx");
const { MobileHeader } = await import("../components/MobileHeader.tsx");
const { initialState, reducer } = await import("../store.tsx");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { setApiShim } = await import("../api.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");

type Status = NonNullable<typeof initialState.updateInfo>;
type AgentInfo = import("../../shared/types.ts").AgentInfo;

const t = translatorFor("en").t;
setApiShim(async () => ({}));

const ROOM = {
  id: "r1",
  name: "Room",
  prompt: null,
  canCloseWhenEmpty: true,
};

const quiet: Status = {
  mode: "release",
  updateAvailable: false,
  securityUpdate: null,
  current: { release: "v2026.9.8", version: "v2026.9.8" },
  latest: { tag: "v2026.9.8", publishedAt: null, url: null },
  apply: { kind: "host" },
};

function office(
  status: Status,
  isMobile: boolean,
  role: "owner" | "member" = "owner",
) {
  let opened = 0;
  const noop = () => {};
  const view = render(
    onLanguage(
      null,
      createElement(OfficeView, {
        onSpawn: noop,
        onContextMenu: noop,
        onOpenSettings: noop,
        onEditOfficePrompt: noop,
        onOpenThemePicker: noop,
        onOpenTasks: noop,
        onOpenCronjobs: noop,
        onOpenApps: noop,
        onOpenUpdate: () => void opened++,
      }),
      {
        agents: [] as AgentInfo[],
        rooms: [ROOM],
        currentRoomId: ROOM.id,
        hasReceivedInitialState: true,
        connected: true,
        isMobile,
        updateAvailable: status.updateAvailable,
        updateInfo: status,
        sessionContext: {
          userId: role,
          username: role,
          role,
          currentSessionPrefix: "session",
          connectionId: "connection",
        },
      },
    ),
  );
  return { view, opened: () => opened };
}

// Task b0cf7085: when the whole server needs a restart, only an owner reads
// that, and it stands in for the office's notice. The other statuses of the
// two: UpdatePane.dom.test.tsx.
const serverToo: Status = {
  ...quiet,
  restartDue: true,
  serverRestartDue: true,
};

describe("the restart-due notice in the office header", () => {
  it("on desktop, shows on its own and opens the Updates pane", async () => {
    const { view, opened } = office(serverToo, false, "member");
    expect(
      view.queryByText(t("updateNotice.pill.serverRestartDue")),
    ).toBeNull();
    const pill = view.getByText(t("updateNotice.pill.restartDue"));
    await act(async () => {
      fireEvent.click(pill);
    });
    expect(opened()).toBe(1);
    view.unmount();
  });

  it("on a phone, shows its dot and opens the Updates pane", async () => {
    const { view, opened } = office(serverToo, true, "member");
    expect(
      view.queryByTitle(t("settings.update.serverRestart.title")),
    ).toBeNull();
    const dot = view.getByTitle(t("updateNotice.title.restartDue"));
    await act(async () => {
      fireEvent.click(dot);
    });
    expect(opened()).toBe(1);
    view.unmount();
  });

  it("tells an owner about the server instead, on desktop and on a phone", async () => {
    const desk = office(serverToo, false, "owner");
    expect(desk.view.queryByText(t("updateNotice.pill.restartDue"))).toBeNull();
    await act(async () => {
      fireEvent.click(
        desk.view.getByText(t("updateNotice.pill.serverRestartDue")),
      );
    });
    expect(desk.opened()).toBe(1);
    desk.view.unmount();
    const phone = office(serverToo, true, "owner");
    expect(
      phone.view.queryByTitle(t("updateNotice.title.restartDue")),
    ).toBeNull();
    await act(async () => {
      fireEvent.click(
        phone.view.getByTitle(t("settings.update.serverRestart.title")),
      );
    });
    expect(phone.opened()).toBe(1);
    phone.view.unmount();
  });

  it("is absent when no restart is due", () => {
    for (const isMobile of [false, true]) {
      const { view } = office({ ...quiet, restartDue: false }, isMobile);
      expect(view.queryByText(t("updateNotice.pill.restartDue"))).toBeNull();
      expect(view.queryByTitle(t("updateNotice.title.restartDue"))).toBeNull();
      view.unmount();
    }
  });

  it("gives way to an available update, on desktop and on a phone", () => {
    const both: Status = {
      ...serverToo,
      updateAvailable: true,
      latest: { tag: "v2026.9.9", publishedAt: null, url: null },
    };
    const desk = office(both, false);
    expect(
      desk.view.queryByText(t("updateNotice.pill.newRelease")),
    ).not.toBeNull();
    for (const key of ["restartDue", "serverRestartDue"] as const)
      expect(desk.view.queryByText(t(`updateNotice.pill.${key}`))).toBeNull();
    desk.view.unmount();
    const phone = office(both, true);
    expect(
      phone.view.queryByTitle(t("updateNotice.title.newRelease")),
    ).not.toBeNull();
    for (const key of [
      "updateNotice.title.restartDue",
      "settings.update.serverRestart.title",
    ] as const)
      expect(phone.view.queryByTitle(t(key))).toBeNull();
    phone.view.unmount();
  });
});

// Task 8891d32a: a marked release says that it is a security update; an
// ordinary one looks as before.
describe("the security update notice in the office header", () => {
  const release = (tag: string) => ({ tag, publishedAt: null, url: null });
  const LATEST = release("v2026.9.10");
  const ordinary: Status = { ...quiet, updateAvailable: true, latest: LATEST };
  const marked: Status = { ...ordinary, securityUpdate: LATEST };
  const newRelease = t("updateNotice.title.newRelease");
  const notice = (view: ReturnType<typeof office>["view"]) =>
    view.container.querySelector<HTMLElement>("[data-security-notice]");

  it("shows the words on desktop and on a phone, also behind a newer ordinary release and over a due restart, and opens the Updates pane", async () => {
    const behind: Status = {
      ...ordinary,
      securityUpdate: release("v2026.9.9"),
      restartDue: true,
      serverRestartDue: true,
    };
    for (const status of [marked, behind])
      for (const isMobile of [false, true]) {
        const { view, opened } = office(status, isMobile);
        const el = notice(view);
        expect([isMobile, el?.textContent]).toEqual([
          isMobile,
          t("updateNotice.pill.securityUpdate"),
        ]);
        expect(
          view.queryAllByTitle(t("updateNotice.title.securityUpdate")).length,
        ).toBe(1);
        expect(view.queryAllByTitle(newRelease).length).toBe(0);
        await act(async () => {
          fireEvent.click(el!);
        });
        expect(opened()).toBe(1);
        view.unmount();
      }
  });

  it("has its own colour on desktop, and an ordinary release says nothing of security", () => {
    const plain = office(ordinary, false).view;
    expect(notice(plain) === null).toBe(true);
    const color = plain.getByTitle(newRelease).style.color;
    expect(color).not.toBe("");
    plain.unmount();
    const phone = office(ordinary, true).view;
    expect(notice(phone) === null).toBe(true);
    // A phone shows an ordinary release as a dot, with no words.
    expect(phone.getByTitle(newRelease).textContent).toBe("");
    phone.unmount();
    const { view } = office(marked, false);
    const own = notice(view)?.style.color;
    expect(own).toBeTruthy();
    expect(own).not.toBe(color);
    view.unmount();
  });

  // The notice needs the room of the counts' words at 320 px.
  it("on a phone, moves the counts' words to their titles while the notice shows", () => {
    const labels = [
      t("office.status.working"),
      t("office.status.errShort"),
    ] as const;
    const counts = (security: boolean) => {
      const view = render(
        onLanguage(
          null,
          createElement(MobileHeader, {
            counts: { working: 12, error: 3 },
            actions: [],
            updateAvailable: true,
            security,
          }),
          {},
        ),
      );
      const row = view.container.querySelector("[data-bar-counts]")!;
      const titles = [...row.querySelectorAll("[title]")].map((el) =>
        el.getAttribute("title")!,
      );
      const seen = {
        text: row.textContent!.replace(/\s/g, ""),
        titled: labels.map((l) => titles.some((title) => title.includes(l))),
      };
      view.unmount();
      return seen;
    };
    expect(counts(true)).toEqual({ text: "123", titled: [true, true] });
    expect(counts(false).text).toBe(`12${labels[0]}3${labels[1]}`);
  });
});

describe("the update_status reducer", () => {
  it("keeps the restart-due flag, in both modes", () => {
    const commit: Status = {
      mode: "commit",
      updateAvailable: false,
      current: { release: null, sha: "x".repeat(40) },
      latest: null,
      releaseStanding: "unknown",
      mainAhead: 0,
    };
    for (const s of [quiet, commit]) {
      const next = reducer(initialState, {
        type: "update_status",
        ...s,
        restartDue: true,
      });
      expect([s.mode, next.updateInfo?.restartDue]).toEqual([s.mode, true]);
    }
  });
});
