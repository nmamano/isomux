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
