// The Settings sidebar regrouped (task db800fd8): Sessions, Audit log, Usage
// and Storage leave the Office group for a group after Members; Pager and API
// tokens left for Integrations; Rooms and Members start collapsed. A header
// click opens or closes its group and is kept on the device; a selection
// inside a closed group opens it for this visit only. The New member row
// shows in both states, so selecting it opens nothing (task 65542daf). The
// fixed rows' order is in UserSettingsView.office-self.dom.test.tsx.

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render, waitFor, within } =
  await import("@testing-library/react");
const { createElement } = await import("react");
const { UserSettingsView } = await import("./UserSettingsView.tsx");
const { onLanguage, selfUserRecord } =
  await import("../test-support/language-fixture.tsx");
const { ApiError, setApiShim } = await import("../api.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");

const { t } = translatorFor("en");

// Anything unlisted rejects, which every pane that loads here catches.
// The GETs of the removed-members list (task 321e7b8e).
const removedSeeds: string[] = [];
// Every DELETE, in order (Sign out, task c6589760).
const deletes: string[] = [];
// The office's answer to them: undefined takes each one.
let refusal: Error | undefined;
setApiShim(async (method, path) => {
  if (method === "DELETE") {
    deletes.push(path);
    if (refusal) throw refusal;
    return undefined;
  }
  if (path === "/api/removed-members") {
    removedSeeds.push(method);
    return { members: [] };
  }
  // A create answers with an id already on the roster: the broadcast that
  // adds a new record is not part of this fixture.
  if (method === "POST" && path === "/api/users")
    return { user: { id: MEMBER.id } };
  if (path.startsWith("/api/memory"))
    return { text: "", version: "0", size: 0, cap: 4000 };
  if (path === "/api/office/settings")
    return { name: "", prompt: "", version: "1" };
  if (path.startsWith("/api/rooms/") && path.endsWith("/settings"))
    return { prompt: "", version: "1" };
  if (path.endsWith("/instructions")) return { instructions: "", version: "1" };
  throw new Error(`no shim for ${path}`);
});
afterAll(() => setApiShim(null));

beforeEach(() => {
  window.localStorage.clear();
  removedSeeds.length = 0;
  deletes.length = 0;
  refusal = undefined;
});

type View = ReturnType<typeof render>;
type Props = Record<string, unknown>;

const ROOM = {
  id: "r1",
  name: "Sala Nord",
  prompt: null,
  canCloseWhenEmpty: true,
};
const MEMBER = {
  ...selfUserRecord(null),
  id: "u2",
  name: "Stephen",
  role: "member" as const,
};

async function mount(
  props: Props = {},
  role: "owner" | "member" = "owner",
  state: Record<string, unknown> = {},
): Promise<View> {
  const self = { ...selfUserRecord(null), role };
  const view = render(
    onLanguage(
      null,
      createElement(UserSettingsView, {
        onSwitchUser: () => {},
        onClose: () => {},
        ...props,
      }),
      {
        rooms: [ROOM],
        hasReceivedInitialState: true,
        users: new Map([
          ["tester", self],
          ["stephen", MEMBER],
        ]),
        ...(role === "member"
          ? {
              sessionContext: {
                userId: "u1",
                username: "Tester",
                role: "member",
                currentSessionPrefix: "00000000",
                connectionId: "c1",
              },
            }
          : {}),
        ...state,
      },
    ),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return view;
}

/** The sidebar button that reads `label`, or null. Text inside an
 *  aria-hidden subtree (a picker tile's preview) is not a row. */
function row(view: View, label: string): HTMLElement | null {
  return (
    view
      .queryAllByText(label)
      .filter((el) => !el.closest('[aria-hidden="true"]'))
      .map((el) => el.closest("button"))
      .find((el): el is HTMLButtonElement => el !== null) ?? null
  );
}

const toggle = (view: View, group: "rooms" | "members") =>
  view.container.querySelector<HTMLElement>(
    `[data-sidebar-group-toggle="${group}"]`,
  );
const expanded = (view: View, group: "rooms" | "members") =>
  toggle(view, group)?.getAttribute("aria-expanded") ?? null;
// The Rooms group's row and the Members group's row for the other member.
const roomRow = (view: View) => row(view, ROOM.name);
const memberRow = (view: View) => row(view, MEMBER.name);
const newMemberRow = (view: View) => row(view, t("settings.members.newMember"));

async function clickToggle(view: View, group: "rooms" | "members") {
  const el = toggle(view, group);
  if (!el) throw new Error(`no ${group} header to click`);
  await act(async () => {
    fireEvent.click(el);
  });
}

// A room, another member and New member drill the list column into their
// parts (task 1f79f2e3); the back row returns to the list.
const item = (view: View) =>
  view.container
    .querySelector("[data-settings-item]")
    ?.getAttribute("data-settings-item") ?? null;
async function back(view: View) {
  const el = view.container.querySelector("button[data-settings-back]");
  if (!el) throw new Error("no back row");
  await act(async () => {
    fireEvent.click(el);
  });
}

const before = (a: Element, b: Element) =>
  (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

// A fixed row by its key (data-sidebar-row).
const keyed = (view: View, key: string) =>
  view.container.querySelector<HTMLElement>(
    `button[data-sidebar-row="${key}"]`,
  );

describe("the groups", () => {
  it("puts Sessions, Audit log, Usage, Storage and Move office in Housekeeping after Members, and the office's and your own rows before", async () => {
    const view = await mount();
    const members = toggle(view, "members")!;
    expect(members).not.toBeNull();
    const housekeeping = view.getByText(t("settings.sidebar.housekeeping"));
    expect(before(members, housekeeping)).toBe(true);
    for (const key of ["sessions", "audit", "usage", "storage", "move"]) {
      const r = keyed(view, key);
      expect(r, key).not.toBeNull();
      expect(before(housekeeping, r!), key).toBe(true);
    }
    // The office's rows and your own each start right under their header.
    const over = (key: string) =>
      keyed(view, key)?.previousElementSibling?.textContent;
    expect([over("office:general"), over("self:general")]).toEqual([
      t("settings.sidebar.office"),
      t("common.you"),
    ]);
    for (const key of ["signIn", "address", "updates", "device"]) {
      const r = keyed(view, key);
      expect(r, key).not.toBeNull();
      expect(before(r!, members), key).toBe(true);
    }
  });

  it("shows a member only Usage in Housekeeping", async () => {
    const view = await mount({}, "member");
    const usage = keyed(view, "usage")!;
    expect(usage).not.toBeNull();
    expect(before(toggle(view, "members")!, usage)).toBe(true);
    for (const key of ["sessions", "audit", "storage", "move"])
      expect(keyed(view, key), key).toBeNull();
  });
});

describe("Rooms and Members", () => {
  it("start collapsed on a new device, even on your own profile", async () => {
    const view = await mount();
    // Desktop opens on your own profile, which is the You > General row;
    // the Office group's first row reads General too (task f8c0bb03).
    expect(
      view.container
        .querySelector('button[data-settings-part="general"]')
        ?.getAttribute("aria-current"),
    ).toBe("true");
    expect(expanded(view, "rooms")).toBe("false");
    expect(expanded(view, "members")).toBe("false");
    expect(roomRow(view)).toBeNull();
    expect(memberRow(view)).toBeNull();
  });

  it("open and close from the header, and the device keeps the choice", async () => {
    const first = await mount();
    await clickToggle(first, "rooms");
    expect(expanded(first, "rooms")).toBe("true");
    expect(roomRow(first)).not.toBeNull();
    expect(expanded(first, "members")).toBe("false");
    first.unmount();

    const second = await mount();
    expect(expanded(second, "rooms")).toBe("true");
    expect(roomRow(second)).not.toBeNull();
    expect(memberRow(second)).toBeNull();
    await clickToggle(second, "members");
    expect(memberRow(second)).not.toBeNull();
    await clickToggle(second, "rooms");
    expect(roomRow(second)).toBeNull();
    second.unmount();

    const third = await mount();
    expect(expanded(third, "rooms")).toBe("false");
    expect(roomRow(third)).toBeNull();
    expect(expanded(third, "members")).toBe("true");
    expect(memberRow(third)).not.toBeNull();
  });

  it("open for a room selection, close from the header, and keep nothing", async () => {
    const view = await mount({
      initialTarget: { kind: "room", roomId: ROOM.id },
    });
    expect(item(view)).toBe(`room:${ROOM.id}`);
    // Back on the list, the group that holds the room is open.
    await back(view);
    expect(expanded(view, "rooms")).toBe("true");
    expect(roomRow(view)).not.toBeNull();
    expect(expanded(view, "members")).toBe("false");
    // Never a dead header: the click closes the group the selection opened.
    await clickToggle(view, "rooms");
    expect(expanded(view, "rooms")).toBe("false");
    expect(roomRow(view)).toBeNull();
    view.unmount();

    // The selection opened the group for that visit only.
    const fresh = await mount({
      initialTarget: { kind: "room", roomId: ROOM.id },
    });
    fresh.unmount();
    const plain = await mount();
    expect(expanded(plain, "rooms")).toBe("false");
  });

  it("open Members for another member's editor", async () => {
    const other = await mount({ initialUserId: MEMBER.id });
    expect(item(other)).toBe(`user:${MEMBER.id}`);
    await back(other);
    expect(expanded(other, "members")).toBe("true");
    expect(memberRow(other)).not.toBeNull();
    expect(expanded(other, "rooms")).toBe("false");
  });
});

// Task 65542daf: the New member row does not hide with the roster.
describe("New member", () => {
  it("shows to an owner under the Members header when collapsed, and after the rows when open", async () => {
    const view = await mount();
    const housekeeping = view.getByText(t("settings.sidebar.housekeeping"));
    expect(expanded(view, "members")).toBe("false");
    expect(memberRow(view)).toBeNull();
    const collapsed = newMemberRow(view);
    expect(collapsed).not.toBeNull();
    expect(before(toggle(view, "members")!, collapsed!)).toBe(true);
    expect(before(collapsed!, housekeeping)).toBe(true);

    await clickToggle(view, "members");
    expect(expanded(view, "members")).toBe("true");
    const open = newMemberRow(view);
    expect(open).not.toBeNull();
    // Both roster rows, sorted by name, sit between the header and the row.
    const rows = view
      .queryAllByText(new RegExp(`^(${MEMBER.name}|Tester)$`))
      .filter(
        (el) =>
          before(toggle(view, "members")!, el) && before(el, housekeeping),
      );
    expect(rows.length).toBe(2);
    for (const r of rows) expect(before(r, open!)).toBe(true);
    expect(before(open!, housekeeping)).toBe(true);
  });

  it("never shows to a member, open or collapsed", async () => {
    const view = await mount({}, "member");
    expect(expanded(view, "members")).toBe("false");
    expect(newMemberRow(view)).toBeNull();
    await clickToggle(view, "members");
    // A member's roster rows are not buttons: the open list shows the name.
    expect(expanded(view, "members")).toBe("true");
    expect(view.queryAllByText(MEMBER.name).length).toBeGreaterThan(0);
    expect(newMemberRow(view)).toBeNull();
  });

  it("keeps Members collapsed when selected", async () => {
    const view = await mount({ initialTarget: { kind: "newMember" } });
    expect(item(view)).toBe("newMember");
    await back(view);
    expect(expanded(view, "members")).toBe("false");
    expect(memberRow(view)).toBeNull();
    expect(newMemberRow(view)).not.toBeNull();
  });

  it("a click drills into the new member, and the member it creates opens Members", async () => {
    const view = await mount();
    expect(expanded(view, "members")).toBe("false");
    expect(newMemberRow(view)).not.toBeNull();
    expect(newMemberRow(view)!.getAttribute("aria-current")).toBeNull();
    await act(async () => {
      fireEvent.click(newMemberRow(view)!);
    });
    expect(item(view)).toBe("newMember");

    const detail = view.getByTestId("settings-content");
    fireEvent.change(detail.querySelector("input")!, {
      target: { value: "Pia" },
    });
    await act(async () => {
      fireEvent.click(
        within(detail).getByRole("button", {
          name: t("settings.members.create"),
        }),
      );
    });
    // The new member shows, and its row is in view on the list.
    expect(item(view)).toBe(`user:${MEMBER.id}`);
    await back(view);
    expect(expanded(view, "members")).toBe("true");
    expect(memberRow(view)).not.toBeNull();
  });
});

// Task 321e7b8e: the Removed members row is an owner's, and only when someone
// is in the list. The list is fetched once for an owner, never for a member.
describe("Removed members (task 321e7b8e)", () => {
  const REMOVED = {
    user: { ...MEMBER, id: "u9", name: "Mia" },
    removedAt: 1_760_000_000_000,
    expiresAt: 1_762_592_000_000,
    removedBy: "Tester",
    heirName: "Tester",
    passed: { agents: 1, apps: 0, schedules: 0, webhooks: 0 },
  };
  const removedRow = (view: View) =>
    view.container.querySelector<HTMLElement>("[data-removed-members-row]");
  const ownBlocked = (view: View) =>
    view.container.querySelector<HTMLElement>("[data-delete-own-blocked]");

  it("an owner with someone in the list gets the row, and it opens the list", async () => {
    const view = await mount({}, "owner", {
      removedMembers: [REMOVED],
      removedMembersLoaded: true,
    });
    expect(removedSeeds).toEqual([]);
    await act(async () => {
      fireEvent.click(removedRow(view)!);
    });
    expect(
      view.container.querySelector('[data-removed-member="u9"]'),
    ).not.toBeNull();
  });

  it("an owner with an empty list has no row; the list is fetched once", async () => {
    const view = await mount({}, "owner", { removedMembersLoaded: false });
    expect(removedRow(view)).toBeNull();
    expect(removedSeeds).toEqual(["GET"]);
  });

  // The removal's consequences are shown while Delete waits for its
  // confirm, and not before.
  it("a member's Delete shows the removal note only while it waits to be confirmed", async () => {
    const view = await mount({ initialUserId: MEMBER.id });
    const note = () =>
      view.container.querySelector("[data-delete-member-note]");
    const del = view.container.querySelector<HTMLButtonElement>(
      `button[title="${t("settings.profile.deleteHint")}"]`,
    )!;
    expect(del).not.toBeNull();
    expect(note()).toBeNull();
    await act(async () => {
      fireEvent.click(del);
    });
    expect(note()).not.toBeNull();
    await act(async () => {
      fireEvent.blur(del);
    });
    expect(note()).toBeNull();
  });

  // Apple wants a way out of the account in an app that can make one (task
  // 929f8eca): the page speaks to the person, and they need nobody for it.
  it("a member deletes their own account on their own page", async () => {
    const view = await mount({ initialUserId: "u1" }, "member");
    const note = () =>
      view.container.querySelector("[data-delete-member-note]")?.textContent;
    const del = row(view, t("settings.profile.deleteOwn"))!;
    expect(ownBlocked(view)).toBeNull();
    await act(async () => {
      fireEvent.click(del);
    });
    expect(note()).toBe(t("settings.profile.deleteOwnNote"));
    expect(deletes).toEqual([]);
    await act(async () => {
      fireEvent.click(del);
    });
    expect(deletes).toEqual(["/api/users/Tester"]);
  });

  // The server refuses this delete (owner_self_delete), so the page says why
  // before the click (task a3c9e631).
  it("an owner's own page has the delete disabled, with the reason above it", async () => {
    const view = await mount({ initialUserId: "u1" });
    const del = row(view, t("settings.profile.deleteOwn")) as HTMLButtonElement;
    const reason = ownBlocked(view);
    expect(del.disabled).toBe(true);
    expect(reason?.textContent).toBeTruthy();
    expect(before(reason!, del)).toBe(true);
    expect(del.getAttribute("aria-describedby")).toBe(reason!.id);
    expect(reason!.id).not.toBe("");
  });

  it("an owner deletes another owner on that owner's page", async () => {
    const view = await mount({ initialUserId: MEMBER.id }, "owner", {
      users: new Map([
        ["tester", selfUserRecord(null)],
        ["stephen", { ...MEMBER, role: "owner" }],
      ]),
    });
    const del = view.container.querySelector<HTMLButtonElement>(
      `button[title="${t("settings.profile.deleteHint")}"]`,
    )!;
    expect(ownBlocked(view)).toBeNull();
    for (let click = 0; click < 2; click++)
      await act(async () => {
        fireEvent.click(del);
      });
    expect(deletes).toEqual(["/api/users/Stephen"]);
  });

  it("a member has no row and fetches nothing", async () => {
    const view = await mount({}, "member", {
      removedMembers: [REMOVED],
      removedMembersLoaded: false,
    });
    expect(removedRow(view)).toBeNull();
    expect(removedSeeds).toEqual([]);
  });
});

// Signing out ends this device's session: it needs a new invite link to come
// back, with no Undo (task c6589760). Sign out asks first.
describe("Sign out", () => {
  it("arms on the first click and sends nothing; the second ends this session once, and a refusal shows its words", async () => {
    refusal = new ApiError(403, "forbidden", "Not for you.");
    const view = await mount({}, "member");
    const signOut = row(view, t("common.signOut"));
    expect(signOut).not.toBeNull();
    await act(async () => {
      fireEvent.click(signOut!);
    });
    expect(deletes).toEqual([]);
    expect(signOut!.hasAttribute("data-confirm-armed")).toBe(true);
    await act(async () => {
      fireEvent.click(signOut!);
    });
    await waitFor(() =>
      expect(view.queryByText("Not for you.")).not.toBeNull(),
    );
    expect(deletes).toEqual(["/api/sessions/current"]);
    view.unmount();
  });

  // The page leaves on Escape from a window listener; an armed confirm takes
  // Escape to end itself, and the next Escape leaves.
  it("Escape on an armed Sign out ends the confirm and keeps the page", async () => {
    let closes = 0;
    const view = await mount({ onClose: () => closes++ }, "member");
    const signOut = row(view, t("common.signOut"))!;
    await act(async () => {
      fireEvent.click(signOut);
    });
    expect(signOut.hasAttribute("data-confirm-armed")).toBe(true);
    await act(async () => {
      fireEvent.keyDown(signOut, { key: "Escape" });
    });
    expect([signOut.hasAttribute("data-confirm-armed"), closes]).toEqual([
      false,
      0,
    ]);
    await act(async () => {
      fireEvent.keyDown(signOut, { key: "Escape" });
    });
    expect(closes).toBe(1);
    expect(deletes).toEqual([]);
    view.unmount();
  });
});
