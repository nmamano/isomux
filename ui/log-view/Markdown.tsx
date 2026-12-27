import {
  useMemo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Marked, Renderer, type Token } from "marked";
import { useI18n } from "../i18n.tsx";
import type { Translator } from "../../shared/i18n/translate.ts";
import hljs from "highlight.js/lib/core";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import python from "highlight.js/lib/languages/python";
import bash from "highlight.js/lib/languages/bash";
import json from "highlight.js/lib/languages/json";
import css from "highlight.js/lib/languages/css";
import xml from "highlight.js/lib/languages/xml";
import go from "highlight.js/lib/languages/go";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import diff from "highlight.js/lib/languages/diff";
import yaml from "highlight.js/lib/languages/yaml";
import markdown from "highlight.js/lib/languages/markdown";
import plaintext from "highlight.js/lib/languages/plaintext";
import {
  SVG_SPAN_RE,
  escapeAttrValue,
  escapeText,
  sanitizeSvg,
} from "./svg-sanitize.ts";
import {
  decodeEntities,
  imageHtml,
  linkNesting,
  safeUrl,
  sanitizeHtml,
} from "./html-sanitize.ts";
import {
  PATH_REACH,
  idInPath,
  taskChipLabel,
  taskChipSuffix,
  type TaskMap,
} from "./task-links.tsx";
import { AskRefs, askChipSuffix, askChipTitle } from "./ask-refs.tsx";
import { writeClipboardText } from "../components/CopyButton.tsx";
import { LoadFailed } from "../lazy-component.tsx";
import { useRecordingRedactor } from "../recording-mode.ts";
import { resetBetweenTestFiles } from "../test-file-resets.ts";

hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("js", javascript);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("ts", typescript);
hljs.registerLanguage("python", python);
hljs.registerLanguage("py", python);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("sh", bash);
hljs.registerLanguage("shell", bash);
hljs.registerLanguage("json", json);
hljs.registerLanguage("css", css);
hljs.registerLanguage("html", xml);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("go", go);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("yml", yaml);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("md", markdown);
hljs.registerLanguage("plaintext", plaintext);
hljs.registerLanguage("text", plaintext);
hljs.registerLanguage("txt", plaintext);

// Every Markdown code block opens <pre><code class="hljs, which raw HTML
// cannot (the sanitizer drops class), so renderMarkdown finds them. The
// language is the first word of the info string. highlight.js escapes the
// code it returns.
const marked = new Marked({
  renderer: {
    code({ text, lang: info }) {
      const lang = (info ?? "").match(/\S*/)![0];
      const html =
        lang && hljs.getLanguage(lang)
          ? hljs.highlight(text, { language: lang }).value
          : hljs.highlightAuto(text).value;
      const cls = lang ? `hljs language-${escapeAttrValue(lang)}` : "hljs";
      return `<pre><code class="${cls}">${html.replace(/\n$/, "")}\n</code></pre>`;
    },
  },
});

marked.setOptions({
  breaks: true,
  gfm: true,
});

// Alt text is plain text. Each token reads as marked's text renderer reads
// it; an extension token (math, a task id), whose renderer would draw
// markup, reads as its source.
const ALT_TEXT_TOKENS = new Set([
  "text",
  "escape",
  "codespan",
  "html",
  "strong",
  "em",
  "del",
  "link",
  "image",
]);
function altText(tokens: Token[]): string {
  return tokens
    .map((token) => {
      if (token.type === "br") return "";
      if (ALT_TEXT_TOKENS.has(token.type) && "text" in token)
        return String(token.text);
      return token.raw;
    })
    .join("");
}

// Raw HTML and link text can carry outside text, so both go through
// html-sanitize.ts: the link text renders from its inline tokens, and a link
// whose scheme is not allowed renders as its text alone.
marked.use({
  renderer: {
    html: ({ text }) => sanitizeHtml(text),
    // Wrap tables so they scroll horizontally on narrow viewports instead of
    // overflowing. A raw HTML table gets the raw block wrapper instead.
    table(token) {
      return `<div class="table-wrapper">${new Renderer().table.call(this, token)}</div>`;
    },
    // After an inline <code>, <kbd>, <pre> or <script> tag, marked passes
    // the following text through unescaped (escaped: true), and it can hold
    // markup that marked's tag rule misses but the browser reads as a tag.
    text: (token) =>
      "escaped" in token &&
      token.escaped &&
      !("tokens" in token && token.tokens)
        ? sanitizeHtml(token.text)
        : false,
    link({ href, title, tokens }) {
      linkNesting.open();
      let text: string;
      try {
        text = this.parser.parseInline(tokens);
      } finally {
        linkNesting.close();
      }
      const url = safeUrl(decodeEntities(href), "href");
      if (url === null) return text;
      const titleAttr = title
        ? ` title="${escapeAttrValue(decodeEntities(title))}"`
        : "";
      return `<a href="${escapeAttrValue(url)}"${titleAttr} target="_blank" rel="noopener noreferrer">${text}</a>`;
    },
    // An outside image shows as a link (html-sanitize.ts). Unlike raw HTML,
    // a Markdown image may also be inline data.
    image({ href, title, text, tokens }) {
      const alt = decodeEntities(tokens ? altText(tokens) : text);
      const decoded = decodeEntities(href).trim();
      const src = /^(?:data:image\/|blob:)/i.test(decoded)
        ? decoded
        : safeUrl(decoded, "src");
      if (src === null) return escapeText(alt);
      return imageHtml(src, alt, title ? decodeEntities(title) : undefined);
    },
  },
});

// Task ids become neutral placeholders at parse time. The tokenizer cannot
// see the reader's ACL-filtered task map, so the layout effect below upgrades
// only ids that resolve, to a task chip or else to an ask chip (task
// 84aadfab). Marked keeps this tokenizer out of code blocks and
// code spans; the inLink guard keeps link text unchanged too. An id inside a
// file path stays text (idInPath). The tokenizer sees only what follows
// the id, so it reads the path before it from the last text token (marked
// merges adjacent text tokens).
marked.use({
  extensions: [
    {
      name: "taskId",
      level: "inline",
      start(src: string) {
        return src.search(/\b[0-9a-f]{8}\b/);
      },
      tokenizer(src: string, tokens) {
        if (this.lexer.state.inLink) return;
        const match = /^\b[0-9a-f]{8}\b/.exec(src);
        if (!match) return;
        const last = tokens.at(-1);
        const before = last?.type === "text" ? last.raw.slice(-PATH_REACH) : "";
        const near = before + src.slice(0, match[0].length + PATH_REACH);
        if (idInPath(near, before.length)) return;
        return { type: "taskId", raw: match[0], id: match[0] };
      },
      renderer(token) {
        const id = token.id as string;
        return `<span data-chip-id="${id}" data-task-id="${id}">${id}</span>`;
      },
    },
  ],
});

function mathPlaceholder(source: string, displayMode: boolean): string {
  const escaped = escapeAttrValue(source);
  return `<span class="katex-math" data-katex-source="${escaped}" data-katex-display="${displayMode}">${escaped}</span>`;
}

// Math is a marked extension instead of a text preprocessor, so marked gives
// code spans and fenced code blocks their normal precedence. Dollar-delimited
// inline math keeps currency-like text literal: neither edge may touch
// whitespace, and a closing dollar followed by a digit is not a delimiter.
// An escaped dollar (\$) never closes inline math either.
marked.use({
  extensions: [
    {
      name: "displayMathDollar",
      level: "block",
      start(src: string) {
        const match = /\n\$\$[\s\S]+?\$\$[ \t]*(?:\n|$)/.exec(src);
        return match ? match.index + match[0].indexOf("$$") : undefined;
      },
      tokenizer(src: string) {
        const match = /^\$\$([\s\S]+?)\$\$(?:[ \t]*(?:\n|$))/.exec(src);
        if (!match) return undefined;
        return { type: "displayMathDollar", raw: match[0], source: match[1] };
      },
      renderer(token) {
        return `${mathPlaceholder((token as unknown as { source: string }).source, true)}\n`;
      },
    },
    {
      name: "displayMathBracket",
      level: "block",
      start(src: string) {
        const match = /\n\\\[[\s\S]+?\\\][ \t]*(?:\n|$)/.exec(src);
        return match ? match.index + match[0].indexOf("\\[") : undefined;
      },
      tokenizer(src: string) {
        const match = /^\\\[([\s\S]+?)\\\](?:[ \t]*(?:\n|$))/.exec(src);
        if (!match) return undefined;
        return { type: "displayMathBracket", raw: match[0], source: match[1] };
      },
      renderer(token) {
        return `${mathPlaceholder((token as unknown as { source: string }).source, true)}\n`;
      },
    },
    {
      name: "inlineMathParen",
      level: "inline",
      start: (src: string) => src.indexOf("\\("),
      tokenizer(src: string) {
        const match = /^\\\(([\s\S]+?)\\\)/.exec(src);
        if (!match) return undefined;
        return { type: "inlineMathParen", raw: match[0], source: match[1] };
      },
      renderer(token) {
        return mathPlaceholder(
          (token as unknown as { source: string }).source,
          false,
        );
      },
    },
    {
      name: "inlineMathDollar",
      level: "inline",
      start: (src: string) => src.indexOf("$"),
      tokenizer(src: string) {
        const match = /^\$(?![\s$])([\s\S]*?[^\s$\\])\$(?!\d)/.exec(src);
        if (!match) return undefined;
        return { type: "inlineMathDollar", raw: match[0], source: match[1] };
      },
      renderer(token) {
        return mathPlaceholder(
          (token as unknown as { source: string }).source,
          false,
        );
      },
    },
  ],
});

// Register after the single-dollar extension because marked gives the latest
// inline extension precedence. This keeps $$...$$ together when it appears in
// prose instead of letting the $...$ tokenizer consume three of its dollars.
marked.use({
  extensions: [
    {
      name: "inlineDisplayMathDollar",
      level: "inline",
      start: (src: string) => src.indexOf("$$"),
      tokenizer(src: string) {
        const match = /^\$\$(?![\s$])([\s\S]*?[^\s$\\])\$\$/.exec(src);
        if (!match) return undefined;
        return {
          type: "inlineDisplayMathDollar",
          raw: match[0],
          source: match[1],
        };
      },
      renderer(token) {
        return mathPlaceholder(
          (token as unknown as { source: string }).source,
          true,
        );
      },
    },
  ],
});

// Capture ```mermaid fenced blocks before the default fenced-code tokenizer.
// Emits a <div class="mermaid-wrapper"> containing an empty <div class="mermaid">
// whose data-mermaid-source attribute holds the diagram source. The React
// effect below lazy-loads mermaid and replaces the inner div with the
// rendered SVG. Carrying the source on a data attribute (rather than as the
// div's textContent) means the effect can safely overwrite the div's
// contents without losing the source, e.g. if the effect ever re-fires.
marked.use({
  extensions: [
    {
      name: "mermaidBlock",
      level: "block",
      start(src: string) {
        const idx = src.indexOf("```mermaid");
        return idx >= 0 ? idx : undefined;
      },
      tokenizer(src: string) {
        const match =
          /^```mermaid[ \t]*\n([\s\S]*?)\n```(?:[ \t]*(?:\n|$))/.exec(src);
        if (!match) return undefined;
        return {
          type: "mermaidBlock",
          raw: match[0],
          source: match[1],
        };
      },
      renderer(token) {
        const source = (token as { source?: string }).source ?? "";
        return (
          `<div class="mermaid-wrapper">` +
          `<div class="mermaid" data-mermaid-source="${escapeAttrValue(source)}"></div>` +
          `</div>\n`
        );
      },
    },
  ],
});

// Capture whole <svg>…</svg> spans before marked's paragraph handling
// can mangle them: `breaks: true` would insert <br> between the lines of
// any SVG that isn't a clean HTML block, and a <br> inside an <svg>
// makes the browser force-close it, dropping every shape after it (see
// svg-sanitize.ts for the full story). Captured spans are emitted
// through sanitizeSvg. The block-level extension handles SVGs that start
// on their own line (including ones with blank lines inside, which
// inline tokenization can't cross); the inline one handles SVGs embedded
// mid-text. The `start` hooks are deliberately narrower than
// indexOf("<svg") - line-start only for block, not-backtick-preceded for
// inline - so prose that mentions `<svg>` in inline code keeps being
// handled by the built-in codespan tokenizer.
const svgExtension = (
  name: string,
  level: "block" | "inline",
  startRe: RegExp,
) => ({
  name,
  level,
  start(src: string) {
    const match = startRe.exec(src);
    // Point at the "<" itself, not the line break / preceding char the
    // guard consumed.
    return match ? match.index + match[0].indexOf("<") : undefined;
  },
  tokenizer(src: string) {
    const match = SVG_SPAN_RE.exec(src);
    if (!match) return undefined;
    return { type: name, raw: match[0] };
  },
  renderer(token: { raw: string }) {
    return sanitizeSvg(token.raw);
  },
});
marked.use({
  extensions: [
    svgExtension("svgBlock", "block", /(?:^|\n)[ \t]*<svg\b/i),
    svgExtension("svgInline", "inline", /(?:^|[^`])<svg\b/i),
  ],
});

// Lazy singleton: mermaid is large, so we only fetch it the first time a
// message containing a mermaid block reaches the renderer. A load that fails
// is not kept: Firefox and Safari request a lost file again. Chrome does not,
// until the page is loaded again.
let mermaidPromise: Promise<typeof import("mermaid").default> | null = null;
let katexPromise: Promise<typeof import("katex").default> | null = null;
// Monotonically-unique per-render id. Mermaid uses the id we pass to render()
// as a prefix for internal SVG defs/markers/clipPath etc., and same-document
// id collisions cause url(#...) refs to resolve to the wrong element. A
// counter (rather than Date.now() + index) keeps every render unique even if
// many Markdown components mount on the same tick.
let mermaidIdCounter = 0;

/** A diagram or math that draws after its message grows as a late image does.
 *  Say so with an image's event: a chat at its end stays there on it
 *  (use-chat-follow.ts). */
function announceLateDraw(el: HTMLElement): void {
  el.dispatchEvent(new Event("load"));
}
function getMermaid() {
  if (!mermaidPromise) {
    const load = import("mermaid").then((mod) => {
      const m = mod.default;
      const page = document.documentElement;
      const dark = page.getAttribute("data-theme-mode") === "dark";
      // Mermaid measures text on a canvas, which cannot read var(--font-ui).
      const fontFamily = getComputedStyle(page)
        .getPropertyValue("--font-ui")
        .trim();
      m.initialize({
        startOnLoad: false,
        // Mermaid 13 gives "dark" and "default" a new look. "classic" is the
        // look the chat has always had.
        theme: dark ? "classic-dark" : "classic",
        // "classic-dark" draws the done and the active bars of a gantt chart
        // in almost the same grey. These colours tell them apart.
        ...(dark
          ? {
              themeVariables: {
                doneTaskBkgColor: "lightgrey",
                activeTaskBkgColor: "#81b1db",
                // The text on both kinds of bar. ui/styles.ts names this
                // colour too, for a label that lies beside its bar.
                taskTextDarkColor: "#2c2c2c",
              },
            }
          : {}),
        securityLevel: "strict",
        ...(fontFamily ? { fontFamily } : {}),
        // Plain colours. The default writes CSS relative colours, and a Safari
        // that does not know them draws black text on a dark box.
        output: { cssVariables: false },
      });
      return m;
    });
    mermaidPromise = load;
    load.catch(() => {
      if (mermaidPromise === load) mermaidPromise = null;
    });
  }
  return mermaidPromise;
}

// What a browser says when an import() fails: Chrome and Firefox, Safari, and
// Safari when the office answers with its HTML page because the file is gone.
const MODULE_LOST =
  /dynamically imported module|Importing a module script failed|is not a valid JavaScript MIME type/;

/** True when render() failed because a file of mermaid did not load. Mermaid
 *  keeps the browser's error as the cause; a mistake in the source has none. */
function isLostFile(e: unknown): boolean {
  const cause = e instanceof Error ? e.cause : undefined;
  return cause instanceof TypeError && MODULE_LOST.test(cause.message);
}

// A DOM test file gets a new window, while this module stays evaluated: a
// load the last file started can reject after its window is gone (task
// 8fdaf6ed), and the theme read at init belongs to the old window.
resetBetweenTestFiles(() => {
  mermaidPromise = null;
  katexPromise = null;
});

function getKatex() {
  if (!katexPromise) katexPromise = import("katex").then((mod) => mod.default);
  return katexPromise;
}

function ensureKatexStylesheet() {
  if (document.querySelector("link[data-katex-stylesheet]")) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.dataset.katexStylesheet = "";
  // The HTML shell declares the folder its bundle is served from, and the
  // build copies katex/ beside the bundle (scripts/build.sh, build-demo.ts).
  const root =
    document.querySelector<HTMLMetaElement>('meta[name="isomux-asset-root"]')
      ?.content || "/";
  link.href = `${root}katex/katex.min.css`;
  document.head.appendChild(link);
}

const COPY_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.5a1.5 1.5 0 0 0-1.5-1.5H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2"/></svg>`;
const CHECK_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3.5 8.5 6.5 11.5 12.5 4.5"/></svg>`;
const CROSS_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>`;
// The pending reset of each code-block copy button: a new click replaces it,
// so the newest outcome shows for the full time.
const copyResetTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>();
// data-chat-export: not in the chat's HTML file (chat-export.ts).
const copyButtonHtml = (title: string) =>
  `<button class="copy-btn code-copy-btn" title="${title}" data-chat-export="omit">${COPY_SVG}</button>`;

const DOLLAR_MATH_TOKENS = new Set([
  "displayMathDollar",
  "inlineMathDollar",
  "inlineDisplayMathDollar",
]);

// The raw source of each dollar-delimited math span the renderer would make
// of `markdown`, in order. Code spans and code blocks never count.
export function dollarMath(markdown: string): string[] {
  const spans: string[] = [];
  void marked.walkTokens(marked.lexer(markdown), (token) => {
    if (DOLLAR_MATH_TOKENS.has(token.type)) spans.push(token.raw);
  });
  return spans;
}

// Exported for tests. Full markdown-to-html pipeline as used by the
// component: marked parse plus the copy-button wrapper. The
// translator is the first argument because this builds strings during render
// and is not a component (internal-docs/i18n-loop.md, ruling 18).
export function renderMarkdown(i18n: Translator, content: string): string {
  linkNesting.reset();
  try {
    const raw = marked.parse(content) as string;
    // Wrap Markdown code blocks in a container so the copy button stays fixed
    // outside the scroll area. The code inside is escaped, so the first
    // </code></pre> closes the block; a raw HTML <pre> never matches.
    const button = copyButtonHtml(i18n.t("common.copy"));
    return raw.replace(
      /<pre><code class="hljs[^"]*">[\s\S]*?<\/code><\/pre>/g,
      (block) => `<div class="code-block-wrapper">${button}${block}</div>`,
    );
  } catch {
    return escapeText(content);
  } finally {
    linkNesting.reset();
  }
}

// Top-level blocks that Markdown itself emits. Markdown never emits a style
// attribute, so a styled one is raw HTML.
const MARKDOWN_TEXT_BLOCKS = new Set([
  "P",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "UL",
  "OL",
  "BLOCKQUOTE",
  "HR",
]);
const MARKDOWN_WRAPPERS =
  "div.code-block-wrapper, div.table-wrapper, div.mermaid-wrapper, span.katex-math";

// .md-content clips at its edge (ui/styles.ts), so each top-level raw HTML
// block gets its own wrapper that scrolls sideways when the block is wider
// than the message (task 4c2eb16a). It runs on the DOM, not in marked: marked
// splits a raw element that holds Markdown into several html tokens, and only
// the parsed tree has it in one piece.
function wrapRawBlocks(root: HTMLElement) {
  for (const el of [...root.children]) {
    if (el.matches(MARKDOWN_WRAPPERS)) continue;
    if (MARKDOWN_TEXT_BLOCKS.has(el.tagName) && !el.hasAttribute("style"))
      continue;
    const wrapper = document.createElement("div");
    wrapper.className = "raw-html-wrapper";
    el.replaceWith(wrapper);
    wrapper.append(el);
  }
}

const EMPTY_TASKS: TaskMap = new Map();

export function Markdown({
  content,
  tasks = EMPTY_TASKS,
  onOpenTask,
}: {
  content: string;
  tasks?: TaskMap;
  onOpenTask?: (id: string) => void;
}) {
  const i18n = useI18n();
  const askRefs = useContext(AskRefs);
  // The chip labels are cut on the shown text: a recording switch redraws them.
  const redact = useRecordingRedactor();
  // i18n in the deps, not just content: the translator keeps one identity per
  // language, so this re-renders the html when the reader switches language
  // and never serves a copy button labelled in the old one.
  const html = useMemo(() => renderMarkdown(i18n, content), [i18n, content]);

  const onClick = useCallback(
    async (e: React.MouseEvent) => {
      const taskChip = (e.target as HTMLElement).closest<HTMLElement>(
        ".task-id-chip[data-task-id]",
      );
      if (taskChip?.dataset.taskId && onOpenTask) {
        e.preventDefault();
        e.stopPropagation();
        onOpenTask(taskChip.dataset.taskId);
        return;
      }
      const askChip = (e.target as HTMLElement).closest<HTMLElement>(
        ".task-id-chip[data-ask-chip]",
      );
      if (askChip?.dataset.askChip && askRefs) {
        e.preventDefault();
        e.stopPropagation();
        askRefs.open(askChip.dataset.askChip);
        return;
      }
      const btn = (e.target as HTMLElement).closest(".code-copy-btn");
      if (!btn) return;
      e.stopPropagation();
      const wrapper = btn.closest(".code-block-wrapper");
      const pre = wrapper?.querySelector("pre");
      if (!pre) return;
      const code = pre.querySelector("code");
      const text = code ? (code.textContent ?? "") : (pre.textContent ?? "");
      const ok = await writeClipboardText(text);
      // The stylesheet colors the button from data-copy-outcome, also under
      // the pointer (ui/styles.ts).
      btn.setAttribute("data-copy-outcome", ok ? "copied" : "failed");
      btn.setAttribute(
        "title",
        i18n.t(ok ? "common.copiedNotice" : "common.copyFailed"),
      );
      btn.innerHTML = ok ? CHECK_SVG : CROSS_SVG;
      clearTimeout(copyResetTimers.get(btn));
      copyResetTimers.set(
        btn,
        setTimeout(() => {
          copyResetTimers.delete(btn);
          btn.removeAttribute("data-copy-outcome");
          btn.setAttribute("title", i18n.t("common.copy"));
          btn.innerHTML = COPY_SVG;
        }, 1500),
      );
    },
    [onOpenTask, askRefs, i18n],
  );

  const containerRef = useRef<HTMLDivElement>(null);
  // The diagrams whose files did not load.
  const [lost, setLost] = useState<{ node: HTMLElement; source: string }[]>([]);

  // We manage innerHTML manually (in a layout effect keyed on html) rather
  // than via React's dangerouslySetInnerHTML. Observed bug with the latter:
  // when a chat re-render happened that didn't change this message's
  // markdown source (e.g. a new message landed and isLastInTurn/turnEntries
  // shifted on prior LogEntryCards), the SVG that mermaid had rendered into
  // a .mermaid div was wiped back to the wrapper's original empty state.
  // The mermaid effect below also keys on [html] so it never re-fired to
  // repair the wipe. Driving innerHTML from a layout effect keyed on the
  // memoized html string makes the DOM write a no-op for re-renders that
  // don't change the markdown source - and a clean reset for ones that do
  // (e.g. streaming chunks).
  useLayoutEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    root.innerHTML = html;
    wrapRawBlocks(root);
    // The diagram placeholder is a CSS ::before, which cannot read the
    // catalog. The words live in the catalog anyway and ride in on the node,
    // where `content: attr(data-loading)` picks them up (ui/styles.ts). Set
    // here rather than in the emitted html because the tokenizer is
    // module-scope and has no translator.
    for (const node of root.querySelectorAll<HTMLElement>("div.mermaid"))
      node.dataset.loading = i18n.t("cards.markdown.rendering");
  }, [html, i18n]);

  useLayoutEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    // Every state of an id carries data-chip-id: the placeholder span, the
    // task chip and the ask chip. Each run revisits them all, so a chip
    // follows the id when it becomes a task's, or stops being an ask's.
    const unknown: string[] = [];
    for (const current of root.querySelectorAll<HTMLElement>(
      "[data-chip-id]",
    )) {
      const id = current.dataset.chipId ?? "";
      // A task wins: its id is never tried as an ask.
      const known = tasks.get(id);
      const task = onOpenTask ? known : undefined;
      const ask = known ? undefined : askRefs?.resolve(id);
      if (!task && !ask) {
        if (!known && askRefs && ask === undefined) unknown.push(id);
        if (current.tagName === "SPAN") continue;
        const plain = document.createElement("span");
        plain.dataset.chipId = id;
        plain.dataset.taskId = id;
        plain.textContent = id;
        current.replaceWith(plain);
        continue;
      }
      const chip =
        current.tagName === "BUTTON"
          ? (current as HTMLButtonElement)
          : document.createElement("button");
      delete chip.dataset.taskId;
      delete chip.dataset.askChip;
      chip.type = "button";
      chip.className = "task-id-chip notranslate";
      chip.translate = false;
      chip.dataset.chipId = id;
      chip.textContent = id;
      if (task) {
        chip.dataset.taskId = id;
        chip.title = task.title;
        chip.setAttribute("aria-label", taskChipLabel(task));
        chip.dataset.taskLabel = taskChipSuffix(task);
      } else if (ask) {
        const suffix = askChipSuffix(i18n.t, ask);
        chip.dataset.askChip = id;
        chip.title = askChipTitle(ask);
        chip.setAttribute("aria-label", `${id}${suffix}`);
        chip.dataset.taskLabel = suffix;
      }
      if (chip !== current) current.replaceWith(chip);
    }
    if (unknown.length > 0) askRefs?.request(unknown);
  }, [html, tasks, onOpenTask, askRefs, i18n, redact]);

  // After every html change, find any unprocessed mermaid blocks and hand
  // them to the lazy-loaded mermaid library one at a time. We use
  // mermaid.render() (not run()) so we pass the source explicitly from each
  // node's data-mermaid-source attribute - no reliance on textContent, so
  // we never accidentally feed a "Rendering…" placeholder back to mermaid
  // if this effect ever re-fires while sources are mid-mutation.
  //
  // Three observable end states per node:
  //   - SVG inside .mermaid → success
  //   - .mermaid-wrapper[data-mermaid-error="true"] with "Mermaid error: …"
  //     → mermaid loaded but could not draw the source
  //   - .mermaid-wrapper[data-mermaid-error="load"] with a Reload button and
  //     the source → mermaid, or a later file of it, did not load
  // Until any of those terminal states is reached, .mermaid is empty and CSS
  // shows the cards.markdown.rendering placeholder via ::before, from the
  // data-loading attribute the layout effect above puts on the node.
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    // "div": a raw <svg class="mermaid"> in a message is a picture, not a
    // diagram to draw.
    const nodes = Array.from(
      root.querySelectorAll<HTMLElement>("div.mermaid:not([data-processed])"),
    );
    if (nodes.length === 0) return;
    const sources = nodes.map(
      (n) => n.getAttribute("data-mermaid-source") ?? "",
    );
    let cancelled = false;
    const markError = (
      node: HTMLElement,
      prefix: string,
      msg: string,
      src: string,
    ) => {
      const wrapper = node.closest<HTMLElement>(".mermaid-wrapper");
      if (wrapper) wrapper.setAttribute("data-mermaid-error", "true");
      node.textContent = `${prefix}: ${msg}\n\n${src}`;
      node.setAttribute("data-processed", "true");
    };
    const markLost = (node: HTMLElement, source: string, e: unknown) => {
      console.error("[mermaid] load failed:", e);
      node
        .closest<HTMLElement>(".mermaid-wrapper")
        ?.setAttribute("data-mermaid-error", "load");
      node.setAttribute("data-processed", "true");
      setLost((all) => [...all, { node, source }]);
    };
    getMermaid()
      .then(async (m) => {
        if (cancelled) return;
        for (let i = 0; i < nodes.length; i++) {
          if (cancelled) return;
          const node = nodes[i];
          const id = `mmd-${++mermaidIdCounter}`;
          try {
            // Without a width, a gantt chart is laid out for a wide page and
            // shrunk into the chat, where its text is too small to read.
            const { svg } = await m.render(id, sources[i], {
              availableWidth: node.clientWidth,
            });
            node.innerHTML = svg;
            node.setAttribute("data-processed", "true");
          } catch (e) {
            if (cancelled) return;
            if (isLostFile(e)) {
              markLost(node, sources[i], e);
              continue;
            }
            // Mermaid's own words: they say what is wrong in the diagram.
            // eslint-disable-next-line no-restricted-syntax
            const msg = e instanceof Error ? e.message : String(e);
            markError(
              node,
              i18n.t("cards.markdown.mermaidError"),
              msg,
              sources[i],
            );
          } finally {
            announceLateDraw(node);
          }
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        nodes.forEach((node, i) => markLost(node, sources[i], e));
      });
    return () => {
      cancelled = true;
      // The html is written again, so these nodes leave the page.
      setLost([]);
    };
  }, [html, i18n]);

  // React draws a lost diagram's Reload line and source after setLost, later
  // than the draw loop's own announcement.
  useLayoutEffect(() => {
    if (lost.length > 0 && containerRef.current)
      announceLateDraw(containerRef.current);
  }, [lost]);

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const nodes = Array.from(
      root.querySelectorAll<HTMLElement>(".katex-math:not([data-processed])"),
    );
    if (nodes.length === 0) return;
    ensureKatexStylesheet();
    let cancelled = false;
    getKatex()
      .then((katex) => {
        if (cancelled) return;
        for (const node of nodes) {
          const source = node.dataset.katexSource ?? "";
          try {
            node.innerHTML = katex.renderToString(source, {
              displayMode: node.dataset.katexDisplay === "true",
              throwOnError: false,
              trust: false,
              output: "htmlAndMathml",
            });
          } catch {
            node.dataset.katexError = "";
          } finally {
            node.dataset.processed = "";
          }
        }
        announceLateDraw(root);
      })
      .catch(() => {
        // Keep every source visible when the lazy chunk cannot load.
      });
    return () => {
      cancelled = true;
    };
  }, [html]);

  return (
    <>
      <div
        ref={containerRef}
        className="md-content"
        onClick={(e) => void onClick(e)}
      />
      {lost.map(({ node, source }, i) =>
        createPortal(
          <>
            <LoadFailed />
            <pre>
              <code>{source}</code>
            </pre>
          </>,
          node,
          i,
        ),
      )}
    </>
  );
}
