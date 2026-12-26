// A mermaid diagram that fails to render.
//
// A mistake in its source shows only the in-chat error card (task 27902a10):
// nothing is left on the page outside the rendered message, and mermaid draws
// no error graphic, not even for a moment (a browser can paint it before the
// render settles). mermaid.run() and mount() draw one, render() throws.
//
// A file of mermaid that did not load shows the line and the Reload button of
// ui/lazy-component.tsx over the source (task 76545e61).

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { fireEvent, render, waitFor } = await import("@testing-library/react");
const { Markdown } = await import("./Markdown.tsx");
const { buildChatHtml } = await import("./chat-export.ts");
const { runTestFileResets } = await import("../test-file-resets.ts");
const { onLanguage } = await import("../test-support/language-fixture.tsx");
const { parseExport } = await import("../test-support/export-html.ts");
// The same module instance Markdown loads lazily, so a spy on it is seen
// by the renderer.
const { default: mermaid, createMermaid } = await import("mermaid");

let renderSpy: ReturnType<typeof spyOn<typeof mermaid, "render">> | null = null;
const undo: (() => void)[] = [];
afterEach(() => {
  renderSpy?.mockRestore();
  renderSpy = null;
  for (const step of undo.splice(0).reverse()) step();
  // Markdown sets mermaid up once per page load.
  runTestFileResets();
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

describe("a file of mermaid that did not load", () => {
  const FLOW = "flowchart LR\n A[First] --> B";
  const SEQUENCE = "sequenceDiagram\n A->>B: hello";
  const LOST = "lostfile\n A[Kept source]";
  const CHROME =
    "Failed to fetch dynamically imported module: https://office.example/x.js";
  const fence = (source: string) => "```mermaid\n" + source + "\n```";
  const log = () => {
    const spy = spyOn(console, "error").mockImplementation(() => {});
    undo.push(() => spy.mockRestore());
    return spy;
  };

  /** Mermaid with one more diagram type, whose own file fails with `error`. */
  async function loseFile(error: Error) {
    const real = createMermaid();
    await real.registerExternalDiagrams([
      {
        id: "lostfile",
        detector: (text) => /^\s*lostfile/.test(text),
        loader: () => Promise.reject(error),
      },
    ]);
    renderSpy = spyOn(mermaid, "render").mockImplementation(real.render);
  }

  const buttons = (container: HTMLElement) =>
    Array.from(container.querySelectorAll("button"));

  /** Waits until every diagram of the message is drawn or has failed. */
  async function settled(container: HTMLElement) {
    await waitFor(
      () => {
        const all = container.querySelectorAll("div.mermaid").length;
        expect(all).toBeGreaterThan(0);
        expect(
          container.querySelectorAll("div.mermaid[data-processed]").length,
        ).toBe(all);
        // React draws the line after the diagram is marked.
        expect(buttons(container).length).toBe(
          container.querySelectorAll('[data-mermaid-error="load"]').length,
        );
      },
      { timeout: 2000, interval: 10 },
    );
  }
  async function mount(...sources: string[]) {
    const view = render(<Markdown content={sources.map(fence).join("\n\n")} />);
    await settled(view.container);
    return view;
  }
  const states = (container: HTMLElement) =>
    Array.from(container.querySelectorAll(".mermaid-wrapper"), (w) =>
      w.querySelector("svg") ? "drawn" : w.getAttribute("data-mermaid-error"),
    );

  it("the first file: the source stays with a Reload button, and the next diagram tries again", async () => {
    const logged = log();
    const setUp = spyOn(mermaid, "initialize").mockImplementation(() => {
      throw new TypeError(CHROME);
    });
    undo.push(() => setUp.mockRestore());
    const reload = spyOn(window.location, "reload").mockImplementation(
      () => {},
    );
    undo.push(() => reload.mockRestore());

    const { container } = await mount(FLOW, SEQUENCE);
    expect(setUp).toHaveBeenCalledTimes(1);
    expect(states(container)).toEqual(["load", "load"]);
    expect(container.textContent).toContain(FLOW);
    expect(container.textContent).toContain(SEQUENCE);
    // The browser's own words are for the console only.
    expect(container.textContent).not.toContain("dynamically imported");
    expect(logged.mock.calls.flat().some((v) => v instanceof TypeError)).toBe(
      true,
    );
    expect(buttons(container).length).toBe(2);
    expect(reload).toHaveBeenCalledTimes(0);
    fireEvent.click(buttons(container)[0]);
    expect(reload).toHaveBeenCalledTimes(1);

    setUp.mockRestore();
    expect(states((await mount(FLOW)).container)).toEqual(["drawn"]);
  });

  // Each browser's words, measured with a build of mermaid 13. Safari has two:
  // the office answers an address it does not have with its HTML page.
  it.each([
    ["Chrome", CHROME],
    [
      "Firefox",
      "error loading dynamically imported module: https://office.example/x.js",
    ],
    ["Safari", "Importing a module script failed."],
    [
      "Safari, a file that is gone",
      "'text/html' is not a valid JavaScript MIME type for module script 'https://office.example/x.js'.",
    ],
  ])("a later file in %s: that diagram alone", async (_browser, words) => {
    log();
    await loseFile(new TypeError(words));
    const { container } = await mount(LOST, SEQUENCE);
    expect(states(container)).toEqual(["load", "drawn"]);
    expect(container.textContent).toContain("Kept source");
    expect(container.textContent).not.toContain(words);
    expect(buttons(container).length).toBe(1);
  });

  it.each([
    [
      "a fault inside mermaid",
      LOST,
      new TypeError("undefined is not an object"),
      "undefined is not an object",
    ],
    // The parser's message quotes the source.
    [
      "a mistake in a source that holds a browser's words",
      `flowchart LR\n A["${CHROME}"] -->`,
      new TypeError(CHROME),
      `["${CHROME}"] -->\n`,
    ],
  ])(
    "%s keeps its own error, with no button",
    async (_n, source, error, shown) => {
      await loseFile(error);
      const { container } = await mount(source);
      expect(states(container)).toEqual(["true"]);
      expect(container.textContent).toContain(shown);
      expect(container.textContent).toContain(source);
      expect(buttons(container).length).toBe(0);
    },
  );

  it("the line stays on a render, follows the language, and goes with the diagram", async () => {
    log();
    await loseFile(new TypeError(CHROME));
    const show = (language: "en" | "es", content: string) =>
      onLanguage(language, <Markdown content={content} />);
    const { container, rerender } = render(show("en", fence(LOST)));
    await settled(container);
    expect(states(container)).toEqual(["load"]);
    const english = buttons(container)[0].textContent;
    expect(english).not.toBe("");

    rerender(show("en", fence(LOST)));
    expect(buttons(container).map((b) => b.textContent)).toEqual([english]);

    rerender(show("es", fence(LOST)));
    await settled(container);
    expect(buttons(container).length).toBe(1);
    expect(buttons(container)[0].textContent).not.toBe(english);

    rerender(show("es", fence(SEQUENCE)));
    await settled(container);
    expect(states(container)).toEqual(["drawn"]);
    expect(buttons(container).length).toBe(0);
  });

  it("the chat's HTML file holds the source, not the line or the button", async () => {
    log();
    await loseFile(new TypeError(CHROME));
    const { container } = await mount(LOST);
    expect(states(container)).toEqual(["load"]);
    const line = buttons(container)[0].parentElement!.textContent!;
    expect(line).not.toContain("Kept source");
    const html = await buildChatHtml({
      entries: [container.cloneNode(true) as HTMLElement],
      title: "Agent",
      exportedAt: 0,
      language: "en",
      theme: "night",
      themeMode: "dark",
      css: "",
    });
    const { body } = parseExport(html);
    expect(body.textContent).toContain("Kept source");
    expect(body.textContent).not.toContain(line);
    expect(body.querySelectorAll("button").length).toBe(0);
  });
});
