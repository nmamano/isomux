// How Markdown sets mermaid up and hands it a diagram, with the real mermaid.
// Markdown puts the drawing into innerHTML as it comes, and agents' text is
// not trusted, so a new mermaid version must pass here. The failed renders
// are in Markdown.mermaid-error.dom.test.tsx.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { render, waitFor } = await import("@testing-library/react");
const { Markdown } = await import("./Markdown.tsx");
const { runTestFileResets } = await import("../test-file-resets.ts");
// The same module instance Markdown loads lazily.
const mermaid = (await import("mermaid")).default;

const page = document.documentElement;
const undo: (() => void)[] = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
  // Markdown sets mermaid up once per page load, from the page as it is then.
  runTestFileResets();
});

const fence = (source: string) => "```mermaid\n" + source + "\n```";

/** Mounts `content` and waits until its one diagram is drawn or has failed. */
async function mount(content: string) {
  const { container } = render(<Markdown content={content} />);
  const diagram = container.querySelector<HTMLElement>("div.mermaid");
  if (!diagram) throw new Error("no diagram");
  await waitFor(
    () => expect(diagram.hasAttribute("data-processed")).toBe(true),
    { timeout: 3000, interval: 10 },
  );
  return { container, diagram };
}

function drawing(diagram: HTMLElement): SVGElement {
  const svg = diagram.querySelector("svg");
  if (!svg) throw new Error(`not drawn: ${diagram.textContent}`);
  return svg;
}

describe("a diagram from untrusted text", () => {
  // What the drawing may hold. A new element here needs a look at what it can
  // load or run.
  const DRAWING_TAGS = new Set(
    "svg g path rect circle ellipse polygon polyline line text tspan title desc a".split(
      " ",
    ),
  );

  function problems(svg: SVGElement): string[] {
    const found: string[] = [];
    for (const el of [svg, ...svg.querySelectorAll("*")]) {
      const tag = el.tagName.toLowerCase();
      if (!DRAWING_TAGS.has(tag)) found.push(`<${tag}>`);
      for (const { name, value } of Array.from(el.attributes)) {
        if (/^on/i.test(name)) found.push(`${tag}[${name}]`);
        // As the browser resolves it: a value with no scheme is a path here.
        if (
          /href|src/i.test(name) &&
          !/^https?:$/.test(new URL(value, "https://office.example/").protocol)
        )
          found.push(`${tag}[${name}=${value}]`);
        if (value.includes("evil.example")) found.push(`${tag}[${name}]`);
      }
    }
    return found;
  }

  // Each source has the node "Good" with a link, which must survive.
  const good = `\n G[Good] --> H\n click G "https://good.example/"`;
  it.each([
    [
      "HTML and a script in labels",
      `flowchart TD\n A["<img src=x onerror=alert(1)>"] --> B["<script>alert(1)</script>"]\n C["<b onclick=alert(1)>c</b><iframe src=https://evil.example></iframe>"]${good}`,
    ],
    [
      "links that run a script, also encoded",
      `flowchart TD\n A --> B --> C\n click A "javascript:alert(1)"\n click B "java&#115;cript:alert(1)"\n click C "data:text/html,<script>alert(1)</script>"${good}`,
    ],
    [
      "a directive that asks for loose settings",
      `%%{init: {"securityLevel":"loose","htmlLabels":true,"flowchart":{"htmlLabels":true},"themeCSS":"*{background:url(https://evil.example/a)}"}}%%\nflowchart TD\n A["<img src=x onerror=alert(1)>"]\n click A "javascript:alert(1)"${good}`,
    ],
    [
      "front matter that asks for loose settings",
      `---\nconfig:\n  securityLevel: loose\n  linkSchemes: [javascript]\n  themeCSS: "* { background: url(https://evil.example/a) }"\n  fontFamily: "x;background:url(https://evil.example/b)"\n---\nflowchart TD\n A[a]\n click A "javascript:alert(1)"${good}`,
    ],
  ])("%s", async (_name, source) => {
    const svg = drawing((await mount(fence(source))).diagram);
    // The drawing holds the rest of the diagram and its good link.
    expect(svg.textContent).toContain("Good");
    expect(
      Array.from(svg.querySelectorAll("a"), (a) => a.getAttribute("href")),
    ).toContain("https://good.example/");
    expect(problems(svg)).toEqual([]);
  });
});

describe("the look follows the page", () => {
  /** Draws a diagram on the page as it is now; mermaid's settings with it. */
  async function settings() {
    // The passthrough keeps the real setup, so the diagram is really drawn.
    const spy = spyOn(mermaid, "initialize");
    undo.push(() => spy.mockRestore());
    runTestFileResets();
    const svg = drawing((await mount(fence("flowchart LR\n A --> B"))).diagram);
    expect(spy.mock.calls.length).toBe(1);
    return { svg, config: { ...spy.mock.calls[0][0] } };
  }

  it.each([
    ["dark", "classic-dark"],
    ["light", "classic"],
  ])("a %s page gets the %s theme", async (mode, theme) => {
    const before = page.getAttribute("data-theme-mode");
    undo.push(() =>
      before === null
        ? page.removeAttribute("data-theme-mode")
        : page.setAttribute("data-theme-mode", before),
    );
    page.setAttribute("data-theme-mode", mode);
    expect((await settings()).config).toMatchObject({ theme });
  });

  // Mermaid measures text on a canvas, which cannot read a CSS variable: with
  // one it measures and draws another font, and the text leaves its box.
  it("the drawing names the page's own font, not the variable", async () => {
    page.style.setProperty("--font-ui", "'Page Face', serif");
    undo.push(() => page.style.removeProperty("--font-ui"));
    const { svg } = await settings();
    expect(svg.outerHTML).toContain("Page Face");
    expect(svg.outerHTML).not.toContain("--font-ui");
  });

  it("a page with no font set leaves the font to mermaid", async () => {
    expect(getComputedStyle(page).getPropertyValue("--font-ui")).toBe("");
    const { config } = await settings();
    expect(config).toMatchObject({ startOnLoad: false });
    expect("fontFamily" in config).toBe(false);
  });

  // A browser that does not know CSS relative colours drops them, and the
  // text falls back to black, also on a dark box.
  it.each([
    ["flowchart", "flowchart LR\n A[a] -->|yes| B{b}\n style B fill:#fde58a"],
    ["sequence", "sequenceDiagram\n A->>B: a\n Note over A,B: b"],
    ["state", "stateDiagram-v2\n [*] --> A\n A --> B: b"],
    ["gantt", "gantt\n dateFormat YYYY-MM-DD\n A :a, 2026-01-01, 3d"],
  ])("a %s has plain colours only", async (_type, source) => {
    const svg = drawing((await mount(fence(source))).diagram);
    const values = [svg, ...svg.querySelectorAll("*")].flatMap((el) =>
      Array.from(el.attributes, ({ name, value }) => `${name}=${value}`),
    );
    // Enabling condition: the drawing carries its colours itself.
    expect(values.some((v) => /^(fill|stroke|style)=.*#\w{3}/.test(v))).toBe(
      true,
    );
    expect(values.filter((v) => /var\(|\(\s*from\s/.test(v))).toEqual([]);
  });
});

describe("the width of the message", () => {
  const LONG = `flowchart LR\n${Array.from(
    { length: 6 },
    (_, i) => ` n${i}[Step number ${i}] --> n${i + 1}[Step number ${i + 1}]`,
  ).join("\n")}`;

  /** Draws the long chart in a message `width` px wide; the drawing's size. */
  async function sizeAt(width: number) {
    const own = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    );
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => width,
    });
    undo.push(() => {
      if (own) Object.defineProperty(HTMLElement.prototype, "clientWidth", own);
      else
        delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    });
    const svg = drawing((await mount(fence(LONG))).diagram);
    const [, , w, h] = svg.getAttribute("viewBox")!.split(" ").map(Number);
    return { w, h };
  }

  it("a wide chart on a phone is laid out to fit, not shrunk", async () => {
    const { w, h } = await sizeAt(340);
    expect(w).toBeLessThanOrEqual(340);
    expect(h).toBeGreaterThan(w);
  });

  // A message in a hidden panel has no width when its diagram is drawn.
  it("a message with no width yet keeps the chart's own layout", async () => {
    const { w, h } = await sizeAt(0);
    expect(w).toBeGreaterThan(340);
    expect(h).toBeLessThan(w);
  });
});

// Mermaid 13 gives its drawings the class "mermaid" too, and an agent can
// paste one, or any svg with that class, into a message as raw SVG.
it("a raw svg with mermaid's class is a picture, not a diagram to draw", async () => {
  const { container, diagram } = await mount(
    `<svg class="mermaid" viewBox="0 0 9 9"><rect width="5" height="5"/></svg>\n\n${fence("flowchart LR\n A --> B")}`,
  );
  drawing(diagram);
  const raw = container.querySelector('svg[viewBox="0 0 9 9"]');
  expect(raw?.getAttribute("class")).toBe("mermaid");
  expect(raw!.querySelectorAll("rect").length).toBe(1);
  expect(raw!.hasAttribute("data-loading")).toBe(false);
  expect(raw!.hasAttribute("data-processed")).toBe(false);
});
