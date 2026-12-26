// MCP servers, Secrets and Variables are one card each with two tabs,
// Office-wide and Personal (task bb346c62). The tabs themselves (the keys, the
// look, one stop) are the ones of Model providers:
// IntegrationsView.provider-tabs.dom.test.tsx. The tab a sign-in that came back
// opens: ui/App.integrations-sign-in.dom.test.tsx.

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";

setUpDomTestFile();

const { setApiShim } = await import("../api.ts");
const { IntegrationsFake } =
  await import("../test-support/integrations-fake.ts");
const { act } = await import("@testing-library/react");
const { MEMBER, OWNER, card, click, open, page, pick, selectedTab, tab, type } =
  await import("../test-support/integrations-page-fixture.ts");
const { rememberSignIn } = await import("./sign-in-return.ts");
const { openTab, panels, scopeTab } =
  await import("../test-support/provider-tabs-fixture.ts");
afterAll(() => setApiShim(null));

type View = Awaited<ReturnType<typeof open>>;
type Scope = "office" | "personal";

const PAGES = ["mcp", "secrets", "variables"] as const;

let fake: InstanceType<typeof IntegrationsFake>;
const serve = (owner: boolean) => {
  fake = new IntegrationsFake(
    { username: owner ? "Ricky" : "Stephen", owner },
    ["Ricky", "Stephen", "Lena"],
  ).install();
};
beforeEach(() => serve(true));
const onPage = (page: string, owner = true) =>
  open(owner ? OWNER : MEMBER, { request: { tab: page } });

const at = (scope: Scope) => ({
  open: [scope],
  office: scope === "office" ? "shown" : "held",
  personal: scope === "personal" ? "shown" : "held",
});
const shown = (view: View) => ({ open: openTab(view), ...panels(view) });

describe("which tab is open", () => {
  it("an owner starts on Office-wide and a member on Personal, on each page anew", async () => {
    for (const owner of [true, false]) {
      serve(owner);
      const view = await onPage("mcp", owner);
      const [first, other] = owner
        ? (["office", "personal"] as const)
        : (["personal", "office"] as const);
      for (const id of PAGES) {
        await tab(view, id);
        expect({ id, ...shown(view) }).toEqual({ id, ...at(first) });
        // The next page does not keep this choice.
        await click(scopeTab(view, other));
        expect({ id, ...shown(view) }).toEqual({ id, ...at(other) });
      }
      view.unmount();
    }
  });

  it("opens on Personal for a member picked on another page, and the tab names them", async () => {
    const view = await onPage("voice");
    await pick(view, "Stephen");
    for (const id of PAGES) {
      await tab(view, id);
      expect({
        id,
        ...shown(view),
        named: dataChips(scopeTab(view, "personal")),
      }).toEqual({ id, ...at("personal"), named: ["Stephen"] });
    }
  });

  // With Office-wide open, the owner sees nothing else of the change.
  it("marks the Personal tab of the pages whose settings someone else changed", async () => {
    fake.changes = ["mcp", "variable"].map((kind) => ({
      time: Date.now(),
      by: "Lena",
      kind,
      action: "set",
      name: "X",
    }));
    const view = await onPage("mcp");
    const marked: string[] = [];
    for (const id of PAGES) {
      await tab(view, id);
      for (const dot of view.container.querySelectorAll("[data-changes-dot]"))
        marked.push(
          `${id} ${dot.closest("[data-scope-tab]")?.getAttribute("data-scope-tab")}`,
        );
    }
    expect(marked).toEqual(["mcp personal", "variables personal"]);
  });
});

it("a form half filled in on one tab is as it was after a look at the other", async () => {
  const FIELD = {
    mcp: "input",
    secrets: "[data-secret-name-input]",
    variables: "[data-env-name]",
  };
  const view = await onPage("mcp");
  for (const id of PAGES) {
    await tab(view, id);
    const field = (scope: Scope) =>
      card(view, scope).querySelector<HTMLInputElement>(FIELD[id]);
    for (const scope of ["office", "personal"] as const) {
      await click(scopeTab(view, scope));
      await click(card(view, scope).querySelector("[data-integrations-add]"));
      await type(field(scope), `${scope}_typed`);
    }
    await click(scopeTab(view, "office"));
    expect({ id, value: field("office")?.value }).toEqual({
      id,
      value: "office_typed",
    });
    await click(scopeTab(view, "personal"));
    expect({ id, value: field("personal")?.value }).toEqual({
      id,
      value: "personal_typed",
    });
  }
});

// A key line of either Voice panel leads to the variables of that panel, also
// where the page would open on the other tab.
describe("Voice's Variables link", () => {
  it("opens the variables of the panel it is in, and the sidebar's row the usual ones", async () => {
    for (const [owner, from, member] of [
      [true, "personal", null],
      [true, "office", "Lena"],
      [false, "office", null],
    ] as const) {
      serve(owner);
      fake.officeVoice = { ...fake.officeVoice, voiceOutput: "google" };
      const view = await onPage("voice", owner);
      if (member) await pick(view, member);
      await click(scopeTab(view, from));
      await click(card(view, from).querySelector("[data-key-source] a"));
      const seen = { owner, from, member };
      expect({
        ...seen,
        page: selectedTab(view),
        ...shown(view),
        named: dataChips(scopeTab(view, "personal")),
      }).toEqual({
        ...seen,
        page: "variables",
        ...at(from),
        named: member ? [member] : [],
      });

      // The link's tab is for that one open.
      await tab(view, "mcp");
      await tab(view, "variables");
      expect({ ...seen, ...shown(view) }).toEqual({
        ...seen,
        ...at(owner && !member ? "office" : "personal"),
      });
      view.unmount();
    }
  });
});

// A cold load of the page's address: it draws before the session says who is
// viewing, and before the roster.
describe("a page that opens before the session", () => {
  const early = (state: typeof OWNER) => ({
    ...state,
    sessionContext: null,
    users: new Map() as typeof state.users,
  });
  const next = async (view: View, state: typeof OWNER) => {
    view.rerender(page(state));
    await act(async () => {});
  };

  it("reads what an owner may of the office once the session says so", async () => {
    // What only an owner's page reads. The office's secrets are for the
    // choices of an MCP server's form.
    for (const [id, path] of [
      ["variables", "/api/office/env"],
      ["mcp", "/api/office/secrets"],
    ] as const) {
      serve(true);
      const reads = () => fake.requests("GET", path).length;
      const view = await open(early(OWNER), { request: { tab: id } });
      expect({ id, reads: reads() }).toEqual({ id, reads: 0 });
      await next(view, OWNER);
      expect({ id, reads: reads(), ...shown(view) }).toEqual({
        id,
        reads: 1,
        ...at("office"),
      });
      view.unmount();
    }
  });

  it("opens an owner's sign-in for another member on that member, and never picks one for a member", async () => {
    for (const [state, member] of [
      [OWNER, "Lena"],
      [MEMBER, null],
    ] as const) {
      serve(state === OWNER);
      rememberSignIn({
        server: "linear",
        target: { kind: "member", username: "Lena" },
      });
      const view = await open(early(state), { request: { signIn: "ok" } });
      // The session first, then the roster.
      await next(view, { ...state, users: early(state).users });
      expect({ member, ...shown(view) }).toEqual({ member, ...at("personal") });
      await next(view, state);
      expect({
        member: card(view, "personal").getAttribute("data-integrations-member"),
        gone: view.container.querySelectorAll("[data-member-gone]").length,
        ...shown(view),
      }).toEqual({ member, gone: 0, ...at("personal") });
      view.unmount();
    }
  });
});
