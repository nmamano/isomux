// Task d1d69693: the public demo opens on the whole building at any address,
// with a line that says a room can be opened. The landing's hero shows the same
// building with no controls: no line, and no counts on the plaques.
// The setup is in ui/test-support/chat-sidebar-fixture.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { agentAt, boot, setAgents, setUpChatSidebarTests } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const { overview } = await import("./test-support/overview-fixture.ts");
const { DEMO_FEATURES } = await import("../shared/features.ts");

type View = import("./test-support/chat-sidebar-fixture.tsx").View;

setUpChatSidebarTests();

it("the demo opens on the overview, and the landing's hero shows it bare", async () => {
  const counts = (view: View) =>
    view.container.querySelectorAll("[data-overview-working]").length;
  const hint = (view: View) =>
    view.container.querySelectorAll("[data-overview-hint]").length;
  // Agents at work, so a plaque with counts has one to show.
  setAgents([
    agentAt("w1", "r1", 0, { state: "thinking" }),
    agentAt("w2", "r1", 1, { state: "tool_executing" }),
  ]);
  const demo = await boot({ ...DEMO_FEATURES, overviewFirst: true });
  expect(overview(demo)).not.toBeNull();
  expect(hint(demo)).toBe(1);
  expect(counts(demo)).toBeGreaterThan(0);
  demo.unmount();
  const hero = await boot({
    ...DEMO_FEATURES,
    overviewFirst: true,
    embed: true,
  });
  expect(overview(hero)).not.toBeNull();
  expect(hint(hero)).toBe(0);
  expect(counts(hero)).toBe(0);
  hero.unmount();
});
