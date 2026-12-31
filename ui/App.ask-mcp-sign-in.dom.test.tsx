// Back from an MCP sign-in started in an ask card (task e3d1bc63, part 6):
// the server sends the browser to /inbox/asks/<askId>?mcpSignIn=<code>. The
// code is that ask's: its card shows a failure with the Sign in again, and no
// other card shows it. The card's controls are in
// ui/log-view/ask-step-block.dom.test.tsx.
//
// Also the office's card for lost sign-ins (task f4c08421): it has no step,
// and draws the same button for each server the wire names.

import { expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const { translatorFor } = await import("../shared/i18n/translate.ts");
const { ask, boot, setAsks, setExtraApi, setRole, setUpInboxTests } =
  await import("./test-support/inbox-fixture.tsx");
type View = import("./test-support/inbox-fixture.tsx").View;
type AskEntry = import("../shared/types.ts").AskEntry;
type AskMemberWire = import("../shared/types.ts").AskMemberWire;

setUpInboxTests();

const { t } = translatorFor("en");

const mcpStep = (id: string, name: string): AskEntry => ({
  ...ask(id, "a1", "/integrations/mcp"),
  step: { kind: "mcp-sign-in", name, scope: "personal", ownerUserId: "u1" },
});
const TARGET = mcpStep("0000ee01", "mail");
const OTHER = mcpStep("0000ee02", "notes");

async function settle() {
  for (let i = 0; i < 4; i++) await act(async () => {});
}

const resultsIn = (view: View, id: string) => [
  ...view.container.querySelectorAll<HTMLElement>(
    `[data-ask="${id}"] [data-ask-mcp-sign-in-result]`,
  ),
];

it("shows a failed sign-in in the card of the ask it came back to, with the Sign in again", async () => {
  setAsks([TARGET, OTHER]);
  const view = await boot(`/inbox/asks/${TARGET.id}?mcpSignIn=denied`);
  await settle();
  // The code is read once: the address no longer carries it.
  expect(window.location.search).toBe("");
  const notes = resultsIn(view, TARGET.id);
  expect(
    notes.map((n) => n.getAttribute("data-ask-mcp-sign-in-result")),
  ).toEqual(["denied"]);
  // The Integrations page's words for the same code.
  expect(notes[0].textContent).toBe(
    t("settings.mcpServers.signInError.denied"),
  );
  expect(
    view.container.querySelector(
      `[data-ask="${TARGET.id}"] [data-ask-mcp-sign-in]`,
    ),
  ).not.toBeNull();
  // Not on the other ask with the same step kind.
  expect(resultsIn(view, OTHER.id)).toEqual([]);
  expect(
    view.container.querySelector(
      `[data-ask="${OTHER.id}"] [data-ask-mcp-sign-in]`,
    ),
  ).not.toBeNull();
});

const lostCard = (mcpSignIns?: AskMemberWire["mcpSignIns"]): AskMemberWire => ({
  ...(ask("0000ee03", "", "/integrations/mcp") as Omit<AskEntry, "page">),
  prompt: "A new sign-in",
  members: ["member"],
  priority: "P2",
  office: { feature: "mcp-sign-in", name: "MCP servers" },
  ...(mcpSignIns ? { mcpSignIns } : {}),
});
const LOST = "0000ee03";
const MAIL = { name: "mail", scope: "personal" as const };
const WIKI = { name: "wiki", scope: "office" as const };
const AUTHORIZE = "https://auth.example.test/authorize?state=s1";

// Each start of a sign-in, held until the test answers it.
function holdStarts() {
  const starts: { path: string; body: unknown }[] = [];
  const answer = Promise.withResolvers<unknown>();
  setExtraApi((method, path, body) => {
    if (method !== "POST" || !path.endsWith("/sign-in")) return undefined;
    starts.push({ path, body });
    return answer.promise;
  });
  return {
    starts,
    answer: () => answer.resolve({ authorizationUrl: AUTHORIZE }),
  };
}

const inCard = (view: View, selector: string) => [
  ...view.container.querySelectorAll<HTMLElement>(
    `[data-ask="${LOST}"] ${selector}`,
  ),
];
const rowsOf = (view: View) =>
  inCard(view, "[data-ask-mcp-server]").map((row) =>
    row.getAttribute("data-ask-mcp-server"),
  );
const buttonOf = (view: View, server: string) =>
  inCard(
    view,
    `[data-ask-mcp-server="${server}"] [data-ask-mcp-sign-in]`,
  )[0] as HTMLButtonElement;

it("signs in to the one lost server from the office's card, with no button to the Integrations page", async () => {
  const held = holdStarts();
  const assign = spyOn(window.location, "assign").mockImplementation(() => {});
  try {
    setAsks([lostCard([MAIL])]);
    const view = await boot(`/inbox/asks/${LOST}`);
    await settle();
    expect(rowsOf(view)).toEqual(["personal:mail"]);
    expect(inCard(view, "[data-ask-office-link]").length).toBe(0);
    await act(async () => fireEvent.click(buttonOf(view, "personal:mail")));
    await act(async () => held.answer());
    await settle();
    expect(held.starts).toEqual([
      {
        path: "/api/users/member/mcp-servers/mail/sign-in",
        body: { askId: LOST },
      },
    ]);
    expect(assign.mock.calls).toEqual([[AUTHORIZE]]);
  } finally {
    assign.mockRestore();
  }
});

it("gives each of several lost servers its own button, and shows a failed way back once", async () => {
  const held = holdStarts();
  const assign = spyOn(window.location, "assign").mockImplementation(() => {});
  try {
    setRole("owner");
    setAsks([lostCard([MAIL, WIKI])]);
    const view = await boot(`/inbox/asks/${LOST}?mcpSignIn=denied`);
    await settle();
    expect(rowsOf(view)).toEqual(["personal:mail", "office:wiki"]);
    for (const [i, { name }] of [MAIL, WIKI].entries())
      expect(inCard(view, "[data-ask-mcp-server]")[i].textContent).toContain(
        name,
      );
    expect(
      resultsIn(view, LOST).map((n) =>
        n.getAttribute("data-ask-mcp-sign-in-result"),
      ),
    ).toEqual(["denied"]);

    await act(async () => fireEvent.click(buttonOf(view, "office:wiki")));
    // The browser is about to leave: no second start.
    expect(
      ["personal:mail", "office:wiki"].map((s) => buttonOf(view, s).disabled),
    ).toEqual([true, true]);
    await act(async () => held.answer());
    await settle();
    expect(held.starts).toEqual([
      { path: "/api/office/mcp-servers/wiki/sign-in", body: { askId: LOST } },
    ]);
  } finally {
    assign.mockRestore();
  }
});

it("keeps the button to the Integrations page on a card whose servers the office does not name", async () => {
  setAsks([lostCard()]);
  const view = await boot(`/inbox/asks/${LOST}`);
  await settle();
  expect(rowsOf(view)).toEqual([]);
  expect(inCard(view, "[data-ask-office-link]").length).toBe(1);
});
