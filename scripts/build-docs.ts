#!/usr/bin/env bun
// Builds docs site from docs/*.md (and the section pages in docs/<section>/)
// to site/docs/*.html.
// Renders trusted repo-owned markdown only. If outside contributions to docs/
// are ever accepted, add HTML sanitization (e.g. DOMPurify) at the parse step.

import {
  readdirSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { marked } from "marked";
import {
  HOSTED_WELCOME_FILE,
  renderHostedWelcomePage,
} from "./hosted-welcome-page.ts";
import {
  HOSTING_GUIDES,
  hostingBody,
  hostingNavigation,
  hostingNavigationMarkdown,
  HOSTING_LEGACY_LINKS,
  type HostingId,
} from "./hosting-docs.ts";

const SRC_DIR = "docs";
const SITE_DIR = "site";
const OUT_DIR = "site/docs";
const MARKDOWN_OUT_DIR = "site/_agent/docs";
// The page whose content becomes the docs landing (`/docs`). Its sidebar link
// points to `/docs` instead of `/docs/<slug>`.
const LANDING_SLUG = "features";

// Written into every canonical link, the sitemap, and og:url. Absolute by
// necessity: a canonical has to name one origin, and deriving it from the
// request is what lets www.isomux.com claim to be the original.
const SITE_ORIGIN = "https://isomux.com";

// Sitemap entries that aren't generated from docs/. The Spanish, Catalan and Simplified Chinese
// copies of the landing, hosted and small business pages are listed as their own URLs; each
// page declares its own language versions through its rel=alternate hreflang
// links, which is what tells a crawler they are one page in four languages.
// The docs and the legal pages exist in English only and appear once.
export const STATIC_PATHS = [
  "/",
  "/es",
  "/ca",
  "/zh",
  "/demo",
  "/about",
  "/blog",
  "/compare",
  "/enterprise",
  "/small-business",
  "/es/small-business",
  "/ca/small-business",
  "/zh/small-business",
  "/ai-instructions",
  "/contact",
  "/hosted",
  "/es/hosted",
  "/ca/hosted",
  "/zh/hosted",
  "/hosted-terms",
  "/hosted-privacy",
  "/hosted-refund",
  "/hosted-welcome",
  "/browser-extension-privacy",
];

type TocItem = { depth: number; id: string; text: string };
type Frontmatter = {
  title?: string;
  description?: string;
  order?: number;
  navTitle?: string;
};
type DocPage = {
  slug: string;
  title: string;
  navTitle: string;
  description: string;
  order: number;
  html: string;
  toc: TocItem[];
  // Raw markdown body, embedded into the page as `window.__docContext` so the
  // shared chatbot widget can pass it to /api/chat as page-specific context.
  raw: string;
  hostingId?: HostingId;
  // The section index a page sits under in the sidebar. A page with a parent
  // has no previous or next card.
  parent?: string;
};

// Sub-pages are ordered explicitly; anything not listed sorts after by title.
// The landing page (`features`) is always first.
const NAV_ORDER = [
  "features",
  "use-cases",
  "hosting",
  "how-it-works",
  "access-and-invites",
  "company-sign-in",
  "llm-providers",
  "browser-use",
  "gmail",
  "computer-use",
  "isolation-model",
  "security-audit",
  "data-retention",
];

// Sections whose pages live in docs/<section>/<name>.md, built at
// /docs/<section>-<name> under the docs/<section>.md index.
const SECTIONS = ["use-cases"];
const SECTION_PREFIX = `(?:(?:${SECTIONS.join("|")})/)?`;

// `filename` is a path under docs/: "features.md" or "use-cases/phone.md".
function slugify(filename: string): string {
  const slug = filename.replace(/\.md$/, "").replace("/", "-");
  return slug === "self-hosted" ? "hosting" : slug;
}

function pageUrl(page: DocPage | { slug: string }): string {
  return page.slug === LANDING_SLUG ? "/docs" : `/docs/${page.slug}`;
}

function headingSlug(text: string): string {
  return text
    .replace(/<[^>]+>/g, "")
    .toLowerCase()
    .replace(/&[a-z]+;/g, "")
    .replace(/[^a-z0-9 -]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseFrontmatter(src: string): { fm: Frontmatter; body: string } {
  if (!src.startsWith("---\n")) return { fm: {}, body: src };
  const end = src.indexOf("\n---\n", 4);
  if (end === -1) return { fm: {}, body: src };
  const meta = src.slice(4, end);
  const body = src.slice(end + 5);
  const fm: Frontmatter = {};
  for (const line of meta.split("\n")) {
    const m = line.match(/^(\w+):\s*(.*)$/);
    if (!m) continue;
    if (m[1] === "title") fm.title = m[2].trim();
    else if (m[1] === "description") fm.description = m[2].trim();
    else if (m[1] === "order") fm.order = Number(m[2].trim());
    else if (m[1] === "navTitle") fm.navTitle = m[2].trim();
  }
  return { fm, body };
}

// Rewrites md links so generated pages reference clean /docs/<slug> URLs
// instead of leaking local paths or GitHub blob URLs from inside our own repo.
// The GitHub matcher is pinned to `nmamano/isomux` so links to forks or other
// repos that happen to share the name stay external. Update if the canonical
// repo location changes.
const GITHUB_DOC_LINK = new RegExp(
  `^https?://github\\.com/nmamano/isomux/blob/[^/]+/docs/(${SECTION_PREFIX}[\\w-]+)\\.md(#.*)?$`,
);
// `../` is the form a page in a section folder uses for a top-level page.
const LOCAL_DOC_LINK = new RegExp(
  `^(?:\\.\\.?/)?(?:docs/)?(${SECTION_PREFIX}[\\w-]+)\\.md(#.*)?$`,
);
function rewriteMdLink(href: string): string {
  const gh = href.match(GITHUB_DOC_LINK);
  if (gh) {
    const slug = slugify(gh[1]);
    const anchor = gh[2] || "";
    return slug === LANDING_SLUG ? `/docs${anchor}` : `/docs/${slug}${anchor}`;
  }
  const local = href.match(LOCAL_DOC_LINK);
  if (local) {
    const slug = slugify(local[1]);
    const anchor = local[2] || "";
    return slug === LANDING_SLUG ? `/docs${anchor}` : `/docs/${slug}${anchor}`;
  }
  return href;
}

export function rewriteMarkdownLinks(markdown: string): string {
  return markdown.replace(
    /(\[[^\]]*\]\()([^\s)]+)([^)]*\))/g,
    (_match, opening: string, href: string, closing: string) =>
      `${opening}${rewriteMdLink(href)}${closing}`,
  );
}

function deriveTitle(body: string, slug: string): string {
  const h1 = body.match(/^#\s+(.+?)\s*$/m);
  return h1 ? h1[1].trim() : slug;
}

function deriveDescription(body: string): string {
  const withoutH1 = body.replace(/^#[^\n]*\n+/, "");
  for (const line of withoutH1.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#") || t.startsWith("---")) continue;
    const plain = t
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*`_]/g, "");
    return plain.length > 200 ? plain.slice(0, 197) + "..." : plain;
  }
  return "";
}

function tokensToPlain(tokens: unknown[]): string {
  return tokens
    .map((t) => {
      const tok = t as { tokens?: unknown[]; text?: string };
      if (tok.tokens) return tokensToPlain(tok.tokens);
      return tok.text || "";
    })
    .join("");
}

function renderMarkdown(body: string): { html: string; toc: TocItem[] } {
  const toc: TocItem[] = [];
  const renderer = new marked.Renderer();

  renderer.heading = function ({ tokens, depth }) {
    const inner = this.parser.parseInline(tokens);
    const plain = tokensToPlain(tokens);
    const id = headingSlug(plain);
    if (depth === 2 || depth === 3) toc.push({ depth, id, text: plain });
    return `<h${depth} id="${id}">${inner}<a class="anchor-link" href="#${id}" aria-label="link to section">#</a></h${depth}>\n`;
  };

  renderer.link = function ({ href, title, tokens }) {
    const text = this.parser.parseInline(tokens);
    const newHref = rewriteMdLink(href);
    const isExternal = /^https?:\/\//.test(newHref);
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
    const targetAttr = isExternal ? ` target="_blank" rel="noopener"` : "";
    return `<a href="${escapeHtml(newHref)}"${titleAttr}${targetAttr}>${text}</a>`;
  };

  const html = marked.parse(body, { renderer, async: false }) as string;
  return { html, toc };
}

function loadPage(filename: string): DocPage {
  const slug = slugify(filename);
  const raw = readFileSync(join(SRC_DIR, filename), "utf8");
  const { fm, body } = parseFrontmatter(raw);
  const title = fm.title || deriveTitle(body, slug);
  const navTitle = fm.navTitle || title;
  const description = fm.description || deriveDescription(body);
  // Render the body as-is; the markdown H1 becomes the visible page title.
  // The derived `title` is still used for the <title> tag and meta tags.
  const { html, toc } = renderMarkdown(body);
  if (slug === "hosting") {
    return {
      slug,
      title,
      navTitle,
      description,
      order: NAV_ORDER.indexOf(slug),
      toc: [],
      html:
        html.replace("<!-- hosting-navigation -->", hostingNavigation()) +
        legacyLinksHtml(LEGACY_LINKS.hosting),
      raw:
        body.replace(
          "<!-- hosting-navigation -->",
          hostingNavigationMarkdown(),
        ) + legacyLinksMarkdown(LEGACY_LINKS.hosting),
    };
  }
  const navIdx = NAV_ORDER.indexOf(slug);
  const order = fm.order ?? (navIdx >= 0 ? navIdx : NAV_ORDER.length + 100);
  const legacy = LEGACY_LINKS[slug];
  const section = filename.includes("/") ? filename.split("/")[0] : undefined;
  return {
    slug,
    title,
    navTitle,
    description,
    order,
    html: legacy ? html + legacyLinksHtml(legacy) : html,
    toc,
    raw: legacy ? body + legacyLinksMarkdown(legacy) : body,
    parent: section,
  };
}

// Sections that moved off Access and invites (task 2c9ea8d8). Released offices
// link to some of these fragments from their settings panes.
export const ACCESS_LEGACY_LINKS: Record<string, string> = {
  "use-your-own-provider-account":
    "/docs/llm-providers#use-your-own-provider-account",
  "claude-on-amazon-bedrock":
    "/docs/llm-providers#claude-on-amazon-bedrock-or-google-vertex-ai",
  "connection-variables-and-directories":
    "/docs/llm-providers#connection-variables-and-directories",
  "personal-api-tokens": "/docs/developer-api#personal-api-tokens",
  "state-files": "/docs/security-audit#81-state-files",
  "cookie-semantics": "/docs/security-audit#42-browser-surface",
  "bootstrap-window-exposure": "/docs/security-audit#43-first-owner",
  "trust-model-boundaries": "/docs/security-audit#32-what-follows",
  "operating-notes": "/docs/security-audit#42-browser-surface",
  "lobby-and-members-chat": "/docs#multiple-members",
};

// Old fragments of pages whose sections moved, mapped to their new homes, so
// bookmarks and links from older releases still land on the right section.
// site/legacy-links.js follows the map. The page shows no list of them (Nil,
// 2026-10-07: it confused readers), so no-JS readers stay on the page; the
// agent Markdown lists them.
// Sections that moved off the hosting reference (task d6552c37).
export const HOSTING_REFERENCE_LEGACY_LINKS: Record<string, string> = {
  "desktop-chrome-extension": "/docs/browser-use",
  "provider-api-keys": "/docs/llm-providers#use-your-own-provider-account",
};

// Sections that moved off the features page (tasks 30666e83, da5f61ff).
export const FEATURES_LEGACY_LINKS: Record<string, string> = {
  "several-agents-on-one-project": "/docs/use-cases-one-project",
  "desktop-chrome-extension": "/docs/browser-use",
};

// The access-internals appendix that the security audit cut (task 058ac11e).
export const SECURITY_AUDIT_LEGACY_LINKS: Record<string, string> = {
  "appendix-access-internals":
    "/docs/security-audit#4-access-from-outside-the-office",
  "state-files": "/docs/security-audit#81-state-files",
  "cookie-semantics": "/docs/security-audit#42-browser-surface",
  "link-lifetimes": "/docs/security-audit#41-credentials",
  "public-origin": "/docs/security-audit#42-browser-surface",
  "bootstrap-window-exposure": "/docs/security-audit#43-first-owner",
  "trust-model-boundaries": "/docs/security-audit#32-what-follows",
  "wire-level-notes": "/docs/security-audit#42-browser-surface",
  // Sections that the IT front part moved (task 2ffba883).
  "1-summary": "/docs/security-audit#15-access-control-and-the-trust-model",
  "9-what-is-formally-verified":
    "/docs/security-audit#17-what-is-formally-verified",
  "10-findings": "/docs/security-audit#9-findings",
};

// The Bedrock section that also covers Vertex AI now (task afe428af). Released
// offices link to the old fragment.
export const LLM_PROVIDERS_LEGACY_LINKS: Record<string, string> = {
  "claude-on-amazon-bedrock":
    "/docs/llm-providers#claude-on-amazon-bedrock-or-google-vertex-ai",
};

export const LEGACY_LINKS: Record<string, Record<string, string>> = {
  [LANDING_SLUG]: FEATURES_LEGACY_LINKS,
  hosting: HOSTING_LEGACY_LINKS,
  "access-and-invites": ACCESS_LEGACY_LINKS,
  "hosting-reference": HOSTING_REFERENCE_LEGACY_LINKS,
  "security-audit": SECURITY_AUDIT_LEGACY_LINKS,
  "llm-providers": LLM_PROVIDERS_LEGACY_LINKS,
};

function legacyLinksHtml(links: Record<string, string>): string {
  return `<script id="legacy-fragment-map" type="application/json">${JSON.stringify(links)}</script>
<script src="/legacy-links.js" defer></script>`;
}

function legacyLinksMarkdown(links: Record<string, string>): string {
  return (
    "\n## Previous section links\n\n" +
    Object.entries(links)
      .map(([id, href]) => `- [${id}](${href})`)
      .join("\n") +
    "\n"
  );
}

// Safely embed an arbitrary string as a JS literal inside a <script> block.
// JSON.stringify handles the basic escaping; the </ → <\/ replacement
// prevents a stray "</script>" sequence in the content from terminating the
// <script> element early.
function jsStringLiteral(s: string): string {
  return JSON.stringify(s).replace(/<\//g, "<\\/");
}

// ---- Templates ----

const STYLES = `
:root {
  --bg: #0a0e16;
  --bg-surface: #161b22;
  --bg-card: #1c2128;
  --text: #f0f3f6;
  --text-dim: #bcc5d0;
  --accent: #50b86c;
  --accent-hover: #3da85a;
  --border: #30363d;
  --topbar-bg: rgba(10, 14, 22, 0.92);
  --layout-max: 1180px;
  --sidebar-width: 220px;
  color-scheme: dark;
}

/* Light mode - honored when the OS / browser asks for it. Same variable
   shape as the dark default; accent green is darkened so links and headings
   hit AA contrast on white. Mirrors the landing palette in site/index.html. */
@media (prefers-color-scheme: light) {
  :root {
    --bg: #f4f6f9;
    --bg-surface: #ffffff;
    --bg-card: #eef1f5;
    --text: #1a2030;
    --text-dim: #5a6a80;
    --accent: #16803f;
    --accent-hover: #116932;
    --border: #d8dde6;
    --topbar-bg: rgba(244, 246, 249, 0.92);
    color-scheme: light;
  }
}

/* Explicit user override via the theme toggle (site/theme-toggle.js) or
   the wall moon/sun inside the app - both write the same localStorage key
   and the early script in <head> sets data-theme-mode before paint. The
   data-theme-mode blocks beat :root inside @media on specificity, so the
   user pick wins regardless of OS preference. */
:root[data-theme-mode="dark"] {
  --bg: #0a0e16;
  --bg-surface: #161b22;
  --bg-card: #1c2128;
  --text: #f0f3f6;
  --text-dim: #bcc5d0;
  --accent: #50b86c;
  --accent-hover: #3da85a;
  --border: #30363d;
  --topbar-bg: rgba(10, 14, 22, 0.92);
  color-scheme: dark;
}
:root[data-theme-mode="light"] {
  --bg: #f4f6f9;
  --bg-surface: #ffffff;
  --bg-card: #eef1f5;
  --text: #1a2030;
  --text-dim: #5a6a80;
  --accent: #16803f;
  --accent-hover: #116932;
  --border: #d8dde6;
  --topbar-bg: rgba(244, 246, 249, 0.92);
  color-scheme: light;
}

/* Theme toggle button. Mounted by site/theme-toggle.js inside .topbar-inner
   on docs pages (gets .theme-toggle--inline). The base style is also used
   on the landing where the script mounts the button fixed top-right. */
.theme-toggle {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 90;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-dim);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  transition: color 0.15s, background 0.15s, border-color 0.15s, transform 0.15s;
}
.theme-toggle:hover {
  color: var(--accent);
  border-color: var(--accent);
  transform: scale(1.06);
}
.theme-toggle svg {
  width: 18px;
  height: 18px;
}
.theme-toggle--inline {
  position: static;
  width: 32px;
  height: 32px;
}
.theme-toggle--inline svg {
  width: 16px;
  height: 16px;
}
* { margin: 0; padding: 0; box-sizing: border-box; }
body {
  font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.65;
}
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
h1, h2, h3, h4 { font-family: "Space Grotesk", -apple-system, sans-serif; }

/* ---- Top bar ---- */
.topbar {
  position: sticky;
  top: 0;
  z-index: 50;
  background: var(--topbar-bg);
  backdrop-filter: blur(8px);
  border-bottom: 1px solid var(--border);
}
.topbar-inner {
  max-width: var(--layout-max);
  margin: 0 auto;
  padding: 12px 24px;
  display: flex;
  align-items: center;
  gap: 18px;
}
.topbar-brand {
  font-family: "Space Grotesk", sans-serif;
  font-weight: 700;
  font-size: 1.1rem;
  color: var(--text);
  transition: color 0.15s;
}
.topbar-brand:hover { color: var(--accent); text-decoration: none; }
.topbar-brand, a.topbar-crumb { flex-shrink: 0; }
.topbar-crumb {
  color: var(--text-dim);
  font-size: 0.95rem;
  text-decoration: none;
  transition: color 0.15s;
}
/* The page crumb stays on one line and gives way to the links. */
span.topbar-crumb {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
a.topbar-crumb:hover { color: var(--accent); text-decoration: none; }
.topbar-crumb::before { content: "/ "; margin-right: 4px; color: var(--border); }
.topbar-spacer { flex: 1; }
.topbar-links { display: flex; gap: 16px; font-size: 0.9rem; }
.topbar-links a { color: var(--text-dim); transition: color 0.15s; }
.topbar-links a:hover { color: var(--accent); text-decoration: none; }

/* ---- Docs layout (sidebar + main) ---- */
.docs-layout {
  display: grid;
  grid-template-columns: var(--sidebar-width) minmax(0, 1fr);
  gap: 40px;
  max-width: var(--layout-max);
  margin: 0 auto;
  padding: 32px 24px 64px;
}
.docs-layout > main {
  min-width: 0;
}

.sidebar {
  position: sticky;
  top: 64px;
  align-self: start;
  font-size: 0.93rem;
  max-height: calc(100vh - 80px);
  overflow-y: auto;
  padding: 4px 0 8px;
}
.sidebar-label {
  font-family: "Space Grotesk", sans-serif;
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-dim);
  margin-bottom: 8px;
  padding: 4px 10px;
}
/* The menu folds behind its summary on narrow screens only (see the script
   after it in renderSidebar). */
.sidebar-menu > summary { display: none; }
.sidebar ul { list-style: none; }
.sidebar li { margin-bottom: 1px; }
.sidebar a {
  display: block;
  padding: 6px 10px 6px 12px;
  color: var(--text-dim);
  border-left: 2px solid transparent;
  border-radius: 0 6px 6px 0;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}
.sidebar a:hover {
  color: var(--text);
  background: var(--bg-surface);
  text-decoration: none;
}
.sidebar a.active {
  color: var(--accent);
  background: var(--bg-card);
  border-left-color: var(--accent);
}
.sidebar .sidebar-subpages {
  margin: 2px 0 5px 12px;
  padding-left: 8px;
  border-left: 1px solid var(--border);
}
.sidebar .sidebar-subpages a {
  padding: 5px 8px 5px 10px;
  font-size: 0.86rem;
}
.sidebar a:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

/* ---- TOC ---- */
.toc {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 14px 20px;
  margin-bottom: 32px;
}
.toc-label {
  font-family: "Space Grotesk", sans-serif;
  font-size: 0.8rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-dim);
  margin-bottom: 8px;
}
.toc ul { list-style: none; }
.toc li { font-size: 0.92rem; padding: 2px 0; }
.toc li.depth-3 { padding-left: 20px; font-size: 0.88rem; }
.toc a { color: var(--text-dim); }
.toc a:hover { color: var(--accent); text-decoration: none; }

/* ---- Content ---- */
.content h1 {
  font-size: 2.1rem;
  font-weight: 700;
  letter-spacing: -0.02em;
  margin: 0 0 20px;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--border);
}
.content h2 {
  scroll-margin-top: 72px; /* the sticky .topbar covers the top of the page */
  font-size: 1.4rem;
  font-weight: 700;
  margin: 36px 0 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.content h2:first-child { border-top: none; padding-top: 0; margin-top: 0; }
.content h3 {
  scroll-margin-top: 72px;
  font-size: 1.1rem;
  font-weight: 600;
  color: var(--accent);
  margin: 24px 0 8px;
}
.content h4 {
  font-size: 1rem;
  font-weight: 600;
  margin: 20px 0 6px;
}
.content p { margin-bottom: 14px; color: var(--text-dim); }
.content ul, .content ol { margin: 0 0 14px 22px; color: var(--text-dim); }
.content li { margin-bottom: 4px; }
.content li > ul, .content li > ol { margin-top: 4px; margin-bottom: 4px; }
.content strong { color: var(--text); }
.content em { color: var(--text); }
.content blockquote {
  border-left: 3px solid var(--accent);
  background: rgba(80, 184, 108, 0.06);
  padding: 8px 14px;
  margin: 12px 0;
  color: var(--text-dim);
  border-radius: 0 6px 6px 0;
}
.content blockquote p { margin: 0; }
.content code {
  font-family: "SF Mono", "Fira Code", "Fira Mono", Menlo, monospace;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 1px 6px;
  font-size: 0.86em;
  color: var(--text);
}
.content pre {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 14px 18px;
  overflow-x: auto;
  margin: 12px 0 18px;
  line-height: 1.55;
}
.content pre code {
  background: transparent;
  border: none;
  padding: 0;
  font-size: 0.86em;
  color: var(--accent);
}
.content table {
  border-collapse: collapse;
  margin: 16px 0;
  font-size: 0.92rem;
}
.content th, .content td {
  border: 1px solid var(--border);
  padding: 6px 12px;
  text-align: left;
}
.content th { background: var(--bg-surface); }
.content img { max-width: 100%; border-radius: 6px; margin: 12px 0; }
.content .shots { display: flex; flex-wrap: wrap; gap: 16px; margin: 8px 0 16px; }
.content .shots img { border: 1px solid var(--border); border-radius: 8px; height: auto; margin: 0; }
.content .shots.phone img { width: 260px; }
.content img.diagram { display: block; width: 100%; height: auto; border: 1px solid var(--border); border-radius: 8px; }
.content img.diagram-narrow { width: 70%; }
.content img.diagram-light { display: none; }
@media (prefers-color-scheme: light) {
  .content img.diagram-light { display: block; }
  .content img.diagram-dark { display: none; }
}
:root[data-theme-mode="dark"] .content img.diagram-light,
:root[data-theme-mode="light"] .content img.diagram-dark { display: none; }
:root[data-theme-mode="dark"] .content img.diagram-dark,
:root[data-theme-mode="light"] .content img.diagram-light { display: block; }
.content hr { border: none; border-top: 1px solid var(--border); margin: 24px 0; }

.anchor-link {
  margin-left: 8px;
  color: var(--border);
  font-weight: 400;
  font-size: 0.8em;
  opacity: 0;
  transition: opacity 0.15s;
}
.content h2:hover .anchor-link,
.content h3:hover .anchor-link,
.content h4:hover .anchor-link { opacity: 1; }
.anchor-link:hover { color: var(--accent); text-decoration: none; }

/* ---- Prev/next footer ---- */
.doc-nav {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  margin-top: 48px;
  padding-top: 24px;
  border-top: 1px solid var(--border);
}
.doc-nav-card {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 14px 18px;
  color: var(--text);
  transition: border-color 0.15s;
}
.doc-nav-card:hover {
  border-color: var(--accent);
  text-decoration: none;
}
.doc-nav-card.next { text-align: right; }
.doc-nav-card .doc-nav-dir {
  font-size: 0.78rem;
  color: var(--text-dim);
  text-transform: uppercase;
  letter-spacing: 0.08em;
  margin-bottom: 4px;
}
.doc-nav-card .doc-nav-title {
  font-family: "Space Grotesk", sans-serif;
  font-weight: 600;
  font-size: 1rem;
  color: var(--accent);
}

footer.site-footer {
  max-width: var(--layout-max);
  margin: 32px auto 0;
  padding: 24px;
  border-top: 1px solid var(--border);
  color: var(--text-dim);
  font-size: 0.85rem;
}
.footer-feedback {
  text-align: center;
  margin-bottom: 14px;
}
.footer-bottom {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
footer.site-footer .footer-links { display: flex; gap: 18px; }

@media (max-width: 900px) {
  .docs-layout {
    grid-template-columns: 1fr;
    gap: 20px;
    padding: 24px 16px 48px;
  }
  .sidebar {
    position: static;
    max-height: none;
    overflow-y: visible;
    border-bottom: 1px solid var(--border);
    padding-bottom: 12px;
  }
  .sidebar-label { display: none; }
  .sidebar-menu > summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    cursor: pointer;
    list-style: none;
    padding: 8px 12px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg-surface);
    color: var(--text);
    font-weight: 500;
  }
  .sidebar-menu > summary::-webkit-details-marker { display: none; }
  .sidebar-menu > summary::after {
    content: "";
    width: 7px;
    height: 7px;
    margin: 0 4px 4px 0;
    border-right: 2px solid var(--text-dim);
    border-bottom: 2px solid var(--text-dim);
    transform: rotate(45deg);
  }
  .sidebar-menu[open] > summary { margin-bottom: 8px; }
  .sidebar-menu[open] > summary::after { margin: 4px 4px 0 0; transform: rotate(-135deg); }
  .sidebar-menu > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .topbar-inner { padding: 10px 16px; gap: 12px; }
  .topbar-links { gap: 12px; }
  .content h1 { font-size: 1.6rem; }
  .content h2 { font-size: 1.2rem; }
  .doc-nav { grid-template-columns: 1fr; }
  .doc-nav-card.next { text-align: left; }
  .footer-bottom { flex-direction: column; gap: 10px; text-align: center; }
  /* The side padding keeps the links clear of the chat button. */
  footer.site-footer .footer-links { flex-wrap: wrap; justify-content: center; gap: 6px 18px; padding: 0 56px; }
}
/* Native links keep the decision diagram usable without JavaScript. */
.hosting-picker { margin: 24px 0 32px; }
.hosting-picker a:focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
.content .hosting-flow { --flow-line: var(--accent); margin: 0; padding: 0 2px; font-size: 1rem; line-height: 1.5; }
.hosting-flow a[data-guide] { position: relative; display: block; padding: 12px 32px 12px 14px; border: 1px solid var(--border); border-left: 3px solid var(--accent); border-radius: 3px; background: var(--bg-surface); color: var(--text); text-decoration: none; }
.hosting-flow a[data-guide]:hover { background: var(--bg-card); border-color: var(--accent); }
.hosting-link-arrow { position: absolute; right: 12px; top: 16px; color: var(--accent); }
.hosting-detail { display: block; color: var(--text-dim); margin-top: 4px; }
.hosting-badge { display: inline-block; border: 1px solid var(--border); background: var(--bg-card); border-radius: 3px; padding: 0 4px; margin-top: 4px; }
.content .flow-question { position: relative; margin: 0; padding: 16px 20px; border: 2px solid var(--accent); border-radius: 28px; background: var(--bg-card); color: var(--text); font-size: inherit; font-weight: 600; text-align: center; }
.flow-note { display: block; margin-top: 8px; color: var(--text-dim); font-weight: 400; }
.content .flow-start { max-width: 560px; margin: 0 auto; }
.flow-row { position: relative; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 28px; padding-top: 20px; }
.flow-row::before { content: ""; position: absolute; top: 20px; left: calc(25% - 7px); right: calc(25% - 7px); border-top: 1px solid var(--flow-line); }
.flow-row::after { content: ""; position: absolute; right: calc(25% - 7px); top: 0; height: 20px; border-left: 1px solid var(--flow-line); }
.flow-first::after { right: 50%; }
.flow-branch { position: relative; min-width: 0; }
.flow-row:not(:last-child) > .flow-branch:last-child { display: flex; flex-direction: column; }
.flow-row:not(:last-child) > .flow-branch:last-child > .flow-question { flex: 1; }
.flow-edge { flex-shrink: 0; }
.flow-edge { position: relative; display: grid; place-items: center; height: 56px; }
.flow-edge::before { content: ""; position: absolute; top: 0; bottom: 0; left: 50%; border-left: 1px solid var(--flow-line); }
.flow-edge::after { content: ""; position: absolute; bottom: 2px; left: calc(50% - 5px); width: 9px; height: 9px; border-right: 1px solid var(--flow-line); border-bottom: 1px solid var(--flow-line); transform: rotate(45deg); }
.flow-edge > span { position: relative; background: var(--bg); padding: 2px 8px; }
.flow-leaves { position: relative; margin: 20px 0 0 16px; padding: 12px 0 0 22px; border-left: 1px solid var(--flow-line); }
.flow-question + .flow-leaves::before { content: ""; position: absolute; top: -20px; left: -1px; width: calc(50% - 8px); height: 20px; border-bottom: 1px solid var(--flow-line); border-right: 1px solid var(--flow-line); }
.flow-leaf { position: relative; margin-bottom: 16px; }
.flow-leaf:last-child { margin-bottom: 0; }
.flow-leaf::before { content: ""; position: absolute; left: -23px; top: 23px; width: 23px; border-top: 1px solid var(--flow-line); }
.flow-leaf::after { content: ""; position: absolute; left: -8px; top: 19px; width: 8px; height: 8px; border-top: 1px solid var(--flow-line); border-right: 1px solid var(--flow-line); transform: rotate(45deg); }
.flow-answer { display: block; padding: 0 0 8px 6px; }
.flow-leaf:has(> .flow-answer)::before { top: 12px; }
.flow-leaf:has(> .flow-answer)::after { top: 8px; }
@media (max-width: 650px) {
  span.topbar-crumb { display: none; }
  .content img.diagram-narrow { width: 100%; }
  .content .hosting-flow { padding-left: 12px; }
  .content .flow-question { padding: 14px 12px; border-radius: 24px; }
  .flow-row { grid-template-columns: minmax(0, 1fr); gap: 16px; padding-top: 16px; }
  .flow-row::before { top: 16px; bottom: 0; left: -12px; right: auto; border-top: 0; border-left: 1px solid var(--flow-line); }
  .flow-row::after { top: 0; height: 16px; left: -12px; right: 50%; border-left: 0; border-right: 1px solid var(--flow-line); border-bottom: 1px solid var(--flow-line); }
  .flow-branch::before { content: ""; position: absolute; top: 0; left: -12px; width: calc(50% + 12px); border-top: 1px solid var(--flow-line); }
  .flow-edge { height: 44px; }
  .flow-leaves { margin-left: 6px; padding-left: 14px; }
  .flow-leaf::before { left: -15px; width: 15px; }
  .flow-question + .flow-leaves::before { width: calc(50% - 3px); }
}

`;

function renderSidebar(pages: DocPage[], currentSlug: string): string {
  const link = (p: DocPage) => {
    const isCurrent = p.slug === currentSlug;
    return `<a class="${isCurrent ? "active" : ""}" href="${pageUrl(p)}"${isCurrent ? ' aria-current="page"' : ""}>${escapeHtml(p.navTitle)}</a>`;
  };
  const items = pages
    .filter((p) => !p.parent)
    .map((p) => {
      const children = pages.filter((c) => c.parent === p.slug);
      const subpages = children.length
        ? `<ul class="sidebar-subpages">${children.map((c) => `<li>${link(c)}</li>`).join("")}</ul>`
        : "";
      return `<li>${link(p)}${subpages}</li>`;
    })
    .join("");
  // Open in the HTML, so readers without JavaScript keep the list. The script
  // folds it while the screen is at most 900px wide, the width where the
  // sidebar moves above the article.
  return `<aside class="sidebar">
  <div class="sidebar-label">Docs</div>
  <details class="sidebar-menu" open>
  <summary>Docs menu</summary>
  <nav aria-label="Documentation"><ul>${items}</ul></nav>
  </details>
  <script>
  (function () {
    var menu = document.currentScript.previousElementSibling;
    var narrow = window.matchMedia("(max-width: 900px)");
    var follow = function () { menu.open = !narrow.matches; };
    follow();
    narrow.addEventListener("change", follow);
  })();
  </script>
</aside>`;
}

function htmlShell(opts: {
  title: string;
  description: string;
  path: string;
  crumb?: string;
  body: string;
  docContext: string;
}): string {
  const desc = escapeHtml(opts.description);
  const title = escapeHtml(opts.title);
  const canonical = escapeHtml(SITE_ORIGIN + opts.path);
  const crumb = opts.crumb
    ? `<span class="topbar-crumb">${escapeHtml(opts.crumb)}</span>`
    : "";
  const contextScript = `<script>window.__docContext = ${jsStringLiteral(opts.docContext)};</script>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title} · Isomux docs</title>
<meta name="description" content="${desc}" />
<link rel="canonical" href="${canonical}" />
<link rel="icon" href="/favicon.png" sizes="192x192" type="image/png" />
<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
<meta property="og:type" content="article" />
<meta property="og:url" content="${canonical}" />
<meta property="og:title" content="${title} · Isomux docs" />
<meta property="og:description" content="${desc}" />
<meta property="og:site_name" content="Isomux" />
<meta name="twitter:card" content="summary" />
<meta name="twitter:title" content="${title} · Isomux docs" />
<meta name="twitter:description" content="${desc}" />
<meta name="theme-color" content="#0a0e16" media="(prefers-color-scheme: dark)" />
<meta name="theme-color" content="#f4f6f9" media="(prefers-color-scheme: light)" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@600;700&family=Inter:wght@400;500;600&display=swap" rel="stylesheet" />
<link rel="stylesheet" href="/docs/_styles.css" />
<link rel="stylesheet" href="/chatbot.css" />
<!-- Pre-paint theme resolution. If the user picked a theme (here, on the
     landing, or inside the app), apply it before paint so the page doesn't
     flash the wrong palette. With no saved pick, the @media block in the
     stylesheet takes over. Mirrors site/theme-toggle.js. -->
<script>
(function () {
  try {
    var saved = localStorage.getItem("isomux-theme");
    if (saved) {
      document.documentElement.setAttribute("data-theme", saved);
      var lightIds = ["light", "solarized-light"];
      document.documentElement.setAttribute(
        "data-theme-mode",
        lightIds.indexOf(saved) >= 0 ? "light" : "dark",
      );
    }
  } catch (e) {}
})();
</script>
</head>
<body>
<div class="topbar">
  <div class="topbar-inner">
    <a class="topbar-brand" href="/">Isomux</a>
    <a class="topbar-crumb" href="/docs">docs</a>
    ${crumb}
    <div class="topbar-spacer"></div>
    <div class="topbar-links">
      <a href="https://github.com/nmamano/isomux" target="_blank" rel="noopener">GitHub</a>
    </div>
  </div>
</div>
${opts.body}
<footer class="site-footer">
  <p class="footer-feedback">
    Questions or feedback? Ask in the
    <a href="https://discord.gg/FrjEYyNvYs" target="_blank" rel="noopener">Discord</a>
    or message Nil on
    <a href="https://www.linkedin.com/in/nilmamano/" target="_blank" rel="noopener">LinkedIn</a>
    or
    <a href="https://x.com/Nil053" target="_blank" rel="noopener">X</a>.
  </p>
  <div class="footer-bottom">
    <span>Isomux</span>
    <div class="footer-links">
      <a href="/">isomux.com</a>
      <a href="https://github.com/nmamano/isomux" target="_blank" rel="noopener">GitHub</a>
      <a href="https://www.reddit.com/r/isomux/" target="_blank" rel="noopener">Reddit</a>
      <a href="/blog/isomux">Blog post</a>
    </div>
  </div>
</footer>
<div id="chat-widget"></div>
${contextScript}
<script defer src="/analytics.js"></script>
<script defer src="/theme-toggle.js"></script>
<script defer src="/chatbot.js"></script>
</body>
</html>
`;
}

function renderTocHtml(toc: TocItem[]): string {
  if (toc.length < 2) return "";
  const items = toc
    .map(
      (t) =>
        `<li class="depth-${t.depth}"><a href="#${t.id}">${escapeHtml(t.text)}</a></li>`,
    )
    .join("");
  return `<nav class="toc"><div class="toc-label">On this page</div><ul>${items}</ul></nav>`;
}

function renderDocPage(
  page: DocPage,
  pages: DocPage[],
  prev: DocPage | null,
  next: DocPage | null,
): string {
  const tocHtml = renderTocHtml(page.toc);
  // Insert TOC just after the page's H1 so it reads "title → on this page → body".
  // Fall back to TOC-first if there's no H1 in the body.
  const articleHtml = (() => {
    if (!tocHtml) return page.html;
    const h1Close = page.html.indexOf("</h1>");
    if (h1Close === -1) return `${tocHtml}\n${page.html}`;
    const insertAt = h1Close + "</h1>".length;
    let rest = page.html.slice(insertAt);
    // Availability must precede the TOC: a reader should see it before a link
    // jumps straight to creating a paid resource.
    const notice = page.hostingId
      ? (rest.match(/^\s*(<blockquote>[\s\S]*?<\/blockquote>)/)?.[0] ?? "")
      : "";
    if (notice) rest = rest.slice(notice.length);
    return `${page.html.slice(0, insertAt)}\n${notice}\n${page.hostingId ? hostingNavigation(page.hostingId) : ""}\n${tocHtml}\n${rest}`;
  })();
  const prevCard = prev
    ? `<a class="doc-nav-card prev" href="${pageUrl(prev)}"><div class="doc-nav-dir">&larr; Previous</div><div class="doc-nav-title">${escapeHtml(prev.title)}</div></a>`
    : `<div></div>`;
  const nextCard = next
    ? `<a class="doc-nav-card next" href="${pageUrl(next)}"><div class="doc-nav-dir">Next &rarr;</div><div class="doc-nav-title">${escapeHtml(next.title)}</div></a>`
    : `<div></div>`;
  const sidebar = renderSidebar(pages, page.slug);
  const body = `<div class="docs-layout">
${sidebar}
<main>
<article class="content">
${articleHtml}
</article>
<nav class="doc-nav">
  ${prevCard}
  ${nextCard}
</nav>
</main>
</div>`;
  return htmlShell({
    title: page.title,
    description: page.description,
    path: pageUrl(page),
    crumb: page.slug === LANDING_SLUG ? undefined : page.navTitle,
    body,
    docContext: page.raw,
  });
}

// The sitemap is generated here rather than checked in as a static file
// because this script is the only place that knows which doc pages exist - a
// hand-written list would be wrong the first time a docs/*.md is added or
// renamed. `site/robots.txt` stays static beside it: it names the sitemap and
// nothing else, so it has no page list to drift from.
function renderSitemapXml(pages: DocPage[]): string {
  const paths = [...STATIC_PATHS, ...pages.map(pageUrl)];
  const entries = paths.map(
    (path) => `  <url><loc>${escapeHtml(SITE_ORIGIN + path)}</loc></url>`,
  );
  // No lastmod, changefreq or priority. Google ignores the last two, and a
  // lastmod we can't derive from anything real would just be a date that lies.
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries,
    "</urlset>",
    "",
  ].join("\n");
}

// ---- Main ----

export function main() {
  if (!existsSync(SRC_DIR)) {
    throw new Error(`Source directory "${SRC_DIR}" not found.`);
  }
  if (existsSync(OUT_DIR)) rmSync(OUT_DIR, { recursive: true, force: true });
  if (existsSync(MARKDOWN_OUT_DIR))
    rmSync(MARKDOWN_OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(MARKDOWN_OUT_DIR, { recursive: true });

  const files = [
    ...readdirSync(SRC_DIR).filter((f) => f.endsWith(".md")),
    ...SECTIONS.flatMap((section) =>
      readdirSync(join(SRC_DIR, section))
        .filter((f) => f.endsWith(".md"))
        .map((f) => `${section}/${f}`),
    ),
  ];
  const sourcePages = files.map(loadPage).sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    return a.title.localeCompare(b.title);
  });
  const guidePages: DocPage[] = HOSTING_GUIDES.map((guide) => {
    const raw = hostingBody(guide);
    const { html, toc } = renderMarkdown(raw);
    return {
      slug: `hosting-${guide.id}`,
      hostingId: guide.id,
      parent: "hosting",
      title: deriveTitle(raw, guide.id),
      navTitle: guide.label,
      description: guide.description,
      order: 1000,
      html,
      toc,
      raw,
    };
  });
  const pages = [...sourcePages, ...guidePages];
  const navigationPages = pages.filter((p) => !p.parent);
  if (!pages.some((p) => p.slug === LANDING_SLUG)) {
    throw new Error(
      `Landing slug "${LANDING_SLUG}" not found in docs/ - every build needs ${LANDING_SLUG}.md.`,
    );
  }
  for (const page of pages) {
    if (pages.filter((p) => p.slug === page.slug).length > 1)
      throw new Error(`Two docs pages build to ${pageUrl(page)}.`);
    const index = pages.find((p) => p.slug === page.parent);
    if (page.parent && !index)
      throw new Error(`${pageUrl(page)} has no ${page.parent} index page.`);
    if (
      index &&
      !rewriteMarkdownLinks(index.raw).includes(`](${pageUrl(page)})`)
    )
      throw new Error(`${pageUrl(index)} does not link ${pageUrl(page)}.`);
    // A source link the build cannot place (a sibling link inside a section
    // folder, a `../` link from a top-level page) rewrites to a missing page.
    for (const [, href] of rewriteMarkdownLinks(page.raw).matchAll(
      /\]\((\/docs[^)\s#]*)/g,
    )) {
      if (!pages.some((p) => pageUrl(p) === href))
        throw new Error(
          `${pageUrl(page)} links ${href}, which no page builds.`,
        );
    }
  }

  writeFileSync(join(OUT_DIR, "_styles.css"), STYLES.trim() + "\n");

  for (let i = 0; i < pages.length; i++) {
    const navIndex = navigationPages.indexOf(pages[i]);
    const prev = navIndex > 0 ? navigationPages[navIndex - 1] : null;
    const next =
      navIndex >= 0 && navIndex < navigationPages.length - 1
        ? navigationPages[navIndex + 1]
        : null;
    const html = renderDocPage(pages[i], pages, prev, next);
    if (pages[i].slug === LANDING_SLUG) {
      // The landing page lives at `/docs/` (not `/docs/<slug>/`).
      writeFileSync(join(OUT_DIR, "index.html"), html);
      writeFileSync(
        join(MARKDOWN_OUT_DIR, "index.md"),
        rewriteMarkdownLinks(pages[i].raw),
      );
    } else {
      // Directory-style output (`<slug>/index.html`) so any static server
      // resolves the clean `/docs/<slug>` URL without relying on the site
      // host's `cleanUrls` for local previews.
      const pageDir = join(OUT_DIR, pages[i].slug);
      mkdirSync(pageDir, { recursive: true });
      writeFileSync(join(pageDir, "index.html"), html);
      const markdownDir = join(MARKDOWN_OUT_DIR, pages[i].slug);
      mkdirSync(markdownDir, { recursive: true });
      writeFileSync(
        join(markdownDir, "index.md"),
        rewriteMarkdownLinks(pages[i].raw),
      );
    }
  }

  writeFileSync(join(SITE_DIR, "sitemap.xml"), renderSitemapXml(pages));
  // Not a docs page, but built here so the site build has one step that
  // writes generated pages.
  writeFileSync(join(SITE_DIR, HOSTED_WELCOME_FILE), renderHostedWelcomePage());

  console.log(
    `built ${pages.length} doc pages → ${OUT_DIR}/ (${pages.map((p) => p.slug).join(", ")})`,
  );
  console.log(`built welcome tips → ${SITE_DIR}/${HOSTED_WELCOME_FILE}`);
  console.log(
    `built sitemap → ${SITE_DIR}/sitemap.xml (${STATIC_PATHS.length + pages.length} urls)`,
  );
}

if (import.meta.main) main();
