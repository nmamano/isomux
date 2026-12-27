// Math and diagrams draw after their message is on the page, as a late image
// loads (task 2ae6ce1b). A chat at its end stays there; here a previous
// conversation, whose scroller follows its end as the live chat's does
// (use-chat-follow.ts).

import { afterEach, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { waitFor } = await import("@testing-library/react");
const {
  setUpSessionReadTests,
  agent,
  jumpButtons,
  liveChat,
  frames,
  mountAtEnd,
  readView,
  link,
  click,
  loadRead,
} = await import("../test-support/session-read-fixture.tsx");
const { entry } = await import("../test-support/lazy-chat-fixture.tsx");
const { fakeGeometry } = await import("../test-support/scroll-geometry.ts");
const { skipStylesheetFetch } =
  await import("../test-support/skip-stylesheet.ts");
const { runTestFileResets } = await import("../test-file-resets.ts");

setUpSessionReadTests();

// Markdown draws these with a library that it loads after the message is on
// the page, so the read is already at its end when they grow.
const undo: (() => void)[] = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});
async function loseMermaid() {
  const mermaid = (await import("mermaid")).default;
  const setUp = spyOn(mermaid, "initialize").mockImplementation(() => {
    throw new TypeError("Failed to fetch dynamically imported module: x.js");
  });
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  undo.push(() => {
    setUp.mockRestore();
    quiet.mockRestore();
    // Markdown keeps what it loaded.
    runTestFileResets();
  });
  runTestFileResets();
}
it.each([
  { what: "math", content: "$$x^2$$", drawn: ".katex" },
  {
    what: "a diagram",
    content: "```mermaid\nflowchart LR\n A --> B\n```",
    drawn: ".mermaid svg",
  },
  {
    what: "the error of a diagram with a mistake",
    content: "```mermaid\ngraph TD; A-->\n```",
    drawn: '[data-mermaid-error="true"]',
  },
  {
    what: "the Reload line of a diagram whose library did not load",
    content: "```mermaid\nflowchart LR\n A --> B\n```",
    drawn: '[data-mermaid-error="load"] button',
    before: loseMermaid,
  },
])("a read at its end stays there when it draws $what", async (row) => {
  skipStylesheetFetch();
  await row.before?.();
  const { view } = await mountAtEnd();
  await click(link(liveChat(view)));
  const read = readView(view)!;
  const { geometry, writes } = fakeGeometry(read);
  // The read grows when, and only when, the late part is on the page.
  Object.defineProperty(geometry, "scrollHeight", {
    get: () => (read.querySelector(row.drawn) ? 1600 : 1000),
  });
  await loadRead([{ ...entry("p1", agent.id), content: row.content }]);
  // Enabling condition: the read went to its end before the late part.
  expect(writes[0]).toBe(1000);
  await waitFor(
    () => expect(read.querySelector(row.drawn) === null).toBe(false),
    { timeout: 3000, interval: 10 },
  );
  await frames();
  expect(geometry.scrollTop).toBe(1400);
  expect(jumpButtons(view)).toHaveLength(0);
});
