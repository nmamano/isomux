// A mermaid diagram that fails to render shows only the in-chat error card
// (task 27902a10): nothing is left on the page outside the rendered message,
// and mermaid draws no error graphic, not even for a moment (a browser can
// paint it before the render settles). mermaid.run() and mount() draw one,
// render() throws.

import { afterEach, expect, it, spyOn } from "bun:test";
import type { RenderResult } from "mermaid";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { render, waitFor } = await import("@testing-library/react");
const { Markdown } = await import("./Markdown.tsx");
// The same module instance Markdown loads lazily, so a spy on it is seen
// by the renderer.
const mermaid = (await import("mermaid")).default;

let renderSpy: ReturnType<typeof spyOn<typeof mermaid, "render">> | null = null;
afterEach(() => {
  renderSpy?.mockRestore();
  renderSpy = null;
});

// Renders one message with a mermaid block and waits until the renderer
// marks the diagram as failed.
async function mountFailed(source: string) {
  const before = new Set(Array.from(document.body.children));
  const view = render(<Markdown content={"```mermaid\n" + source + "\n```"} />);
  const wrapper = view.container.querySelector<HTMLElement>(".mermaid-wrapper");
  if (!wrapper) throw new Error("no mermaid wrapper");
  await waitFor(
    () => expect(wrapper.getAttribute("data-mermaid-error")).toBe("true"),
    { timeout: 2000, interval: 10 },
  );
  // The error card keeps the diagram source for the reader.
  expect(wrapper.textContent).toContain(source);
  // Elements added directly to body by this render, other than the test's
  // own container, as ids or tag names so a failure prints a short list.
  const strays = () =>
    Array.from(document.body.children)
      .filter((c) => c !== view.container && !before.has(c))
      .map((c) => c.id || c.tagName.toLowerCase());
  return { strays };
}

// Markdown keeps the mermaid load for the process. A load that failed in one
// file (its window closed before the import settled) must not fail every
// later file's diagrams (task 8fdaf6ed). The harness runs the registered
// resets before each DOM file, so the first case of this file loads afresh.
it("a mermaid load that failed is tried again after the test file resets", async () => {
  const { runTestFileResets } = await import("../test-file-resets.ts");
  // render() has an overload per output format; this is the one for svg.
  const drawn = async (id: string): Promise<RenderResult> => ({
    svg: `<svg id="${id}" data-test="drawn"></svg>`,
    width: 10,
    height: 10,
    diagramType: "flowchart",
    warnings: [],
  });
  renderSpy = spyOn(mermaid, "render").mockImplementation(
    drawn as unknown as typeof mermaid.render,
  );
  const root = document.documentElement;
  const getAttribute = root.getAttribute.bind(root);
  let themeReads = 0;
  const themeRead = spyOn(root, "getAttribute").mockImplementation((name) => {
    if (name === "data-theme-mode") {
      themeReads++;
      throw new Error("window closed");
    }
    return getAttribute(name);
  });
  try {
    await mountFailed("graph TD; A-->B");
  } finally {
    themeRead.mockRestore();
  }
  // Enabling condition: the load failed, so render() was never reached.
  expect(themeReads).toBe(1);
  expect(renderSpy).toHaveBeenCalledTimes(0);

  runTestFileResets();
  const view = render(
    <Markdown content={"```mermaid\ngraph TD; A-->B\n```"} />,
  );
  // Wait for either end state: drawn or failed.
  await waitFor(
    () =>
      expect(
        view.container.querySelector(".mermaid[data-processed]"),
      ).not.toBeNull(),
    { timeout: 2000, interval: 10 },
  );
  expect(renderSpy).toHaveBeenCalledTimes(1);
  expect(view.container.querySelector("[data-test=drawn]")).not.toBeNull();
});

it("a diagram that does not parse leaves nothing on the page and draws no error graphic", async () => {
  let added = 0;
  const drawings: string[] = [];
  const look = (records: MutationRecord[]) => {
    for (const record of records)
      for (const node of record.addedNodes) {
        added++;
        if (!(node instanceof Element)) continue;
        if (node.matches("svg") || node.querySelector("svg"))
          drawings.push(node.outerHTML.slice(0, 200));
      }
  };
  const observer = new MutationObserver(look);
  observer.observe(document.body, { childList: true, subtree: true });
  renderSpy = spyOn(mermaid, "render");
  try {
    const { strays } = await mountFailed("graph TD; A-->");
    // Flush the observer's last records before reading them.
    look(observer.takeRecords());
    // Enabling conditions: the real mermaid refused the source, and the
    // observer saw the message arrive.
    expect(renderSpy).toHaveBeenCalledTimes(1);
    const refusal = await Promise.resolve(renderSpy.mock.results[0].value).then(
      () => "drawn",
      (e: unknown) => (e instanceof Error ? e.name : "not an error"),
    );
    expect(refusal).toBe("MermaidError");
    expect(added).toBeGreaterThan(0);
    expect(drawings).toEqual([]);
    expect(strays()).toEqual([]);
  } finally {
    observer.disconnect();
  }
});
