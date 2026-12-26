// The line of the API token form that says which agents the token can write to
// (task f02fee1f). limitedSendReach decides it, pinned against the real rule in
// server/identity/token-send-reach.test.ts; this file pins what the form gives
// it: the pack, the areas, the rooms and the viewer's own pack. The card of an
// agent's token ask is in ui/log-view/ask-action.dom.test.tsx.

import { afterAll, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { ApiTokensPane } = await import("./ApiTokensPane.tsx");
const { setApiShim } = await import("../api.ts");
const { StateCtx } = await import("../store.tsx");
const { stateFor } =
  await import("../test-support/integrations-page-fixture.ts");
type MemberPack = import("../../shared/pack-fit.ts").MemberPack;

const ROOMS = [
  { id: "room-a", name: "Alpha" },
  { id: "room-b", name: "Beta" },
];
setApiShim(async (_method, path) =>
  path === "/api/me/rooms" ? { rooms: ROOMS } : { apiTokens: [] },
);
afterAll(() => setApiShim(null));

const viewer = (role: "owner" | "member", pack?: MemberPack) =>
  stateFor(
    "Stephen",
    "u2",
    role,
    new Map([
      [
        "stephen",
        {
          id: "u2",
          name: "Stephen",
          role,
          createdAt: 0,
          avatarColor: "#888",
          avatarVariant: 0,
          allowedRooms: ["room-a"],
          notifRooms: [],
          hidden: [],
          order: [],
          memberPrompt: "",
          language: "en",
          ...(pack ? { pack } : {}),
        },
      ],
    ]),
  );

async function mount(state = viewer("owner")) {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      createElement(
        StateCtx.Provider,
        { value: state },
        createElement(ApiTokensPane),
      ),
    );
  });
  const change = async (selector: string, value: string) => {
    const select = view.container.querySelector<HTMLSelectElement>(selector);
    if (!select) throw new Error(`no ${selector}`);
    await act(async () => {
      fireEvent.change(select, { target: { value } });
    });
  };
  // The line's reach, "" for a line with no text, or null with no line.
  const reach = (): string | null => {
    const lines = view.container.querySelectorAll<HTMLElement>(
      '[data-testid="api-token-send-reach"]',
    );
    expect(lines.length).toBeLessThan(2);
    if (lines.length === 0) return null;
    return lines[0].textContent!.trim() ? lines[0].dataset.reach! : "";
  };
  return {
    view,
    reach,
    access: (value: string) =>
      change('[data-testid="api-token-access"]', value),
    rooms: (value: string) => change('[data-testid="api-token-rooms"]', value),
    area: (area: string, value: string) =>
      change(`select[data-area="${area}"]`, value),
  };
}

describe("the token form's line on the agents it can write to", () => {
  it("follows the permission pack and each area", async () => {
    const f = await mount();
    expect(f.reach()).toBeNull();
    const shown: Record<string, string | null> = {};
    for (const pack of ["readOnly", "repliesOnly", "talkToAgents", "full"]) {
      await f.access(pack);
      shown[pack] = f.reach();
    }
    expect(shown).toEqual({
      readOnly: null,
      repliesOnly: null,
      talkToAgents: "chat",
      full: null,
    });
    await f.access("talkToAgents");
    await f.area("tasks", "write");
    expect(f.reach()).toBe("chat");
    await f.area("asks", "write");
    expect(f.reach()).toBe("office");
    // A write that equals full access narrows nothing.
    await f.area("files", "write");
    expect(f.reach()).toBeNull();
    await f.area("files", "none");
    expect(f.reach()).toBe("office");
    await f.area("agents", "read");
    expect(f.reach()).toBeNull();
  });

  it("follows the room limit", async () => {
    const f = await mount();
    await f.access("talkToAgents");
    await f.area("tasks", "write");
    await f.area("asks", "write");
    await f.rooms("some");
    expect(f.reach()).toBe("officeInRooms");
    await f.rooms("all");
    expect(f.reach()).toBe("office");
  });

  it("follows the viewer's own permission pack, also at Full access", async () => {
    const areas = {
      agents: "write",
      tasks: "write",
      asks: "write",
      membersChat: "read",
    } as const;
    const atOffice = await mount(
      viewer("member", { areas, agentCeiling: "office" }),
    );
    expect(atOffice.reach()).toBe("officeInRooms");
    await atOffice.access("talkToAgents");
    expect(atOffice.reach()).toBe("chat");
    atOffice.view.unmount();

    const atChat = await mount(
      viewer("member", { areas, agentCeiling: "chat" }),
    );
    expect(atChat.reach()).toBe("chat");
    atChat.view.unmount();

    const noPack = await mount(viewer("member"));
    expect(noPack.reach()).toBeNull();
  });
});
