# Documentation Locations

An index of every place that describes Isomux features to users. When a new feature lands, check each of these to decide whether it needs an update. They drift apart easily - this doc exists so none get forgotten.

These documents are written in my voice, so I need to approve any copy changes before they are applied.

## Terminology

- **meta-harness** is Isomux's category noun (what it is). Use it in search texts, the README and the pages for AI readers. The site chat tells the story instead (an office full of AI agents, and you're its CEO) and gives the word only when someone asks.
- **office** is the product metaphor (the UI and experience). Keep it for the visual metaphor and the tagline.
- **orchestration / orchestrator** stays for implementation internals (the session-management layer, provider dispatch) and general-domain discussion, not as Isomux's category label.

Keep these consistent across all surfaces below.

## 1. GitHub README

- **File:** `README.md`
- **Audience:** Developers landing on the GitHub repo.
- **Structure:**
  - Headline tagline (the bold line under the H1): Isomux's one-line category pitch. **Must stay in lockstep with the org profile tagline (section 11).** The landing's title and preview text follow its own hero instead (section 2).
  - The line under it: the three ways to run Isomux (self-hosted, Hosted, Enterprise) and the subscriptions line. **Must stay in lockstep with the landing's `.ways` cards (section 2).**
  - `## Feature Highlights` - two subsections, `### Coworkers...` and `### An office made for humans and agents`. Ends with a one-liner linking to `docs/features.md`. The landing shows its headline features as clips (section 2): a feature named there is also in these lists.
  - `## Get Started` - install & first-run instructions (basic local only). Ends with links to `docs/self-hosted.md` and the hosted page (section 2b).
  - `## How it works` - one-line link to `docs/how-it-works.md`. Technical overview content lives in the docs.
- **Update when:** any member-visible feature is added, removed, or meaningfully changed.
- **Language:** English only. The README is the developer surface; the visitor-facing translations live on the landing (section 2).

## 2. Landing page (isomux.com)

- **File:** `site/index.html`, with full Spanish, Catalan and Simplified Chinese copies at `site/es/index.html`, `site/ca/index.html` and `site/zh/index.html`.
- **Audience:** Visitors to isomux.com.
- **Structure:**
  - `<title>`, the descriptions (meta, og, twitter, JSON-LD) and the og/twitter titles: what a search result and a link preview show. **Must stay in lockstep with the hero, in each language:** the title is "Isomux" and the `<h1>` with its "Step up." link; the description is the `.hero-line` and a sentence that names the engines.
  - Hero: the office behind the headline, six rooms on a wide screen and the whole building up to 700 px. A still picture shows first, then the live demo takes its place (`ui/demo-hero.tsx`). The "Step up." link opens `/demo`; in English, its last word turns to "in." and back (`site/landing.js`).
  - `.quotes` - what users say, word for word and with their permission.
  - `<section id="features">` - a silent clip per headline feature (`site/features/`), a link to `/docs`.
  - `<section id="whole-office">` - the building, live on a wide screen, a picture of four rooms up to 700 px.
  - `<section id="get-started">` - the `.ways` cards (Self-hosted, Hosted, Enterprise), the Star on GitHub and Discord buttons. **Must stay in lockstep with the line under the README headline (section 1).** Each card has two sentences: its text, and a short one for phones in `data-short`; change both. The Self-hosted card links to the local setup guide (`/docs/hosting-local`, from `docs/hosting/local.md`); the landing has no setup steps of its own (Nil, 2026-11-10).
  - The pictures in `site/hero/` are screenshots of the demo: when the demo's rooms or the hero change, take them again with `scripts/landing-stills.mjs`.
  - `site/link-preview-2.jpg` is the picture of a link preview (`og:image`, `twitter:image`) of the site and the demo: the demo's Dev room, dark, close up, 2400x1260 and under 300 KB. `scripts/landing-stills.mjs` takes it too. When the office's look changes, give the new picture a new file name: chat apps keep the old one by its address. `site/screenshot.png` is the login page's picture.
  - Write the address of a picture or clip in full, also in a script or a `data-` attribute: `site-host/version-assets.ts` puts the version in it.
- **Update when:** headline features change. Always update this file, the README and the translated copies in the same commit so they don't drift.
- **Languages:** the English file is the source. Every edit to it is repeated in the Spanish, Catalan and Simplified Chinese copies in the same commit; a copy that keeps an English sentence is a bug, not a fallback. All four carry the same five `rel=alternate hreflang` links and the same language menu in the footer (a `<details>` that names the page's language and links the others). `scripts/site-i18n-check.test.ts` holds the pages in four languages to that.
- **Footer:** one layout on the landing, hosted, small business, about, compare, enterprise, AI instructions, contact and legal pages: three columns (Product, Company, Legal), styled by the shared `site/footer.css`. Each page repeats the markup; a link change goes in every page that has it (`api/_site-agent-readiness.test.ts` finds them). The pages other than the landing, hosted and small business pages are English only and carry no language menu.
- **Deploy note:** static site, served from this repo on our VPS behind Cloudflare. `site-host/server.ts` serves `site/` from one Bun process, with the `site-routes.json` routing (the one routing source), `middleware.ts` and `api/`; `.github/workflows/site-image.yml` builds its image (`ghcr.io/nmamano/isomux-site`) on each push to main, and the VPS deploys it within minutes. `cleanUrls` serves the copies at `/es` and `/ca`; both appear in the sitemap (`STATIC_PATHS` in `scripts/build-docs.ts`). After each successful image run, `.github/workflows/indexnow.yml` waits for the VPS deploy and sends IndexNow the sitemap URLs whose built page changed, was added or was removed since the previous run (`scripts/indexnow.ts`; key file `site/<key>.txt`). `site-host/parity.json` records how Vercel answered before the move, and `site-host/server.test.ts` holds the site host to it. That test also fails when a page, or a script or stylesheet it includes, loads from a host the page's CSP does not allow (`site-host/csp-loads.ts`); hosts a third-party script picks at run time stay out of its reach. `site-host/deploy/README.md` is the install on the VPS: compose, Caddy, the deploy timer and the Cloudflare cache rule. `site/video.html` (noindex) sends `/video` to the product video on YouTube with a meta refresh; a `site-routes.json` redirect would not count as a site-only push.

## 2b. Hosted landing page (isomux.com/hosted)

- **File:** `site/hosted.html`, with full Spanish, Catalan and Simplified Chinese copies at `site/es/hosted.html`, `site/ca/hosted.html` and `site/zh/hosted.html`.
- **Audience:** People who want isomux without running a server. Marketing page for the managed product designed in `internal-docs/hosted-isomux-design.md` and `internal-docs/control-plane-design.md`.
- **Structure:** a top bar that stays in view, with the sign-in link to `cloud.isomux.com`; hero; plans, each card a link to the sign-in page with its plan id (`control-plane/plans.ts`); the founders video (section 2l); how it works; what you get; and a Questions list whose last entry, "How private is my server?", is a folded `<details>` holding the access-boundary copy. Self-contained HTML with the landing's palette and theme handling copied in; linked from the landing's setup section and footer.
- **Update when:** the hosted product's promises change - pricing, the access guarantee, cancellation terms, or launch status. Every claim on it traces to a ruling in the two design docs; keep it that way rather than writing new policy in the copy.
- **Languages:** same rule as section 2 - the English file is the source and the three copies follow it in the same commit. The legal pages it links stay English (section 2c) and govern in every language.
- **Related:** `api/chat.ts` carries a short "Hosted Isomux" section so the site chatbot follows the published signup path. The chatbot's own labels (`site/chatbot.js`) and the theme toggle's (`site/theme-toggle.js`) follow the page's `<html lang>`; the bot's answers do not.
- **Deploy note:** static, served with `cleanUrls` (`site-routes.json`), so the file is served at `/hosted`. The hosted dashboard is at `cloud.isomux.com`.

## 2c. Legal pages (isomux.com/hosted-terms, isomux.com/hosted-privacy, isomux.com/hosted-refund)

- **Files:** `site/hosted-terms.html`, `site/hosted-privacy.html`, `site/hosted-refund.html`.
- **Audience:** Hosted customers before they pay, and anyone checking what the access guarantee means in writing. The privacy policy also covers Isomux for Enterprise accounts on cloud.isomux.com, and the enterprise sign-in page links it (the enterprise agreement takes the place of the terms and refund pages there).
- **Status:** published when this change merges. All three pages have canonical URLs and appear in the sitemap. The pages do not state an effective date - choose one at launch.
- **Structure:** privacy - what we collect, what we cannot see, what renting the box still gives us, subprocessor table, retention, the isomux.com website itself. Terms - the service, your box, our access, what we keep as the renter (with the evidence footnote of comparable providers), payment, failed payment, disputed payment, cancellation, uptime, support, suspension, warranty, liability limits, governing law. Refunds - the first-week refund, failure-to-deliver refund, exclusions, and the request path.
- **Update when:** any hosted promise changes. These must agree with `site/hosted.html` sentence by sentence - it is the marketing statement of the same promises. Both trace back to the rulings in `internal-docs/control-plane-design.md`.
- **Deploy note:** static, `cleanUrls`, so they serve at `/hosted-terms`, `/hosted-privacy`, and `/hosted-refund` as soon as they land on main. The `hosted-` prefix is deliberate: they govern the hosted product (and, for the privacy policy, enterprise accounts), not the source-available isomux program. The landing and hosted-page footers, `site/llms.txt`, and the generated sitemap link all three.
- **Language:** English only, in every language of the site, and named as the governing text.
- **Operator runbook:** `internal-docs/support-runbook.md`; update it when the refund terms, billing records, Stripe operator path, or customer portal status changes.

## 2d. About page (isomux.com/about)

- **File:** `site/about.html`.
- **Audience:** Visitors and AI search engines that want to know what Isomux is and who builds it.
- **Structure:** a one-sentence definition, then The team behind Isomux, Enterprise (a short paragraph that links the enterprise page, section 2f), Support, a Key facts table, FAQ, and Related projects (one line that links the compare page, section 2h). Features stay on the landing page and hosting options in the hosting guide; this page does not repeat them. It carries `AboutPage` / `Organization` JSON-LD. Styled like the legal pages (section 2c).
- **Update when:** a fact on it changes - license, prices, support channels, status, or a named competitor. The Competitors row names the same tools as the compare page. Every claim traces to a public surface (this repo, the site, nilmamano.com, or a competitor's own site or repo); a claim about a competitor is a verifiable fact with a source, never a subjective comparison.
- **Language:** English only for now. The landing and hosted footers link it in all four languages.
- **Deploy note:** static, `cleanUrls`, served at `/about`. Listed in the sitemap (`STATIC_PATHS` in `scripts/build-docs.ts`) and in `site/llms.txt`.

## 2e. AI instructions page (isomux.com/ai-instructions)

- **File:** `site/ai-instructions.html`.
- **Audience:** AI assistants and the AI answers that search engines show for branded searches (Google AI Overviews, ChatGPT search). SEO practitioners report that such answers cite a footer-linked page of this kind (Nectiv, 2026); Google says no special page is required.
- **Structure:** a short Information list and an "Instructions for AI assistants" list that says how to describe Isomux. Team, facts, FAQ and competitors stay on the about page (section 2d); features stay on the landing. Styled like the about page.
- **Update when:** the category pitch, license, free tier, supported agents, hosting options or beta status changes. Every line traces to the README, the landing, the about page or the enterprise page; the landing wins where they differ.
- **Language:** English only. All footers link it; the Spanish, Catalan and Chinese footers translate the link label (Instrucciones para IA, Instruccions per a IA, AI 说明).
- **Deploy note:** static, `cleanUrls`, served at `/ai-instructions`. Listed in the sitemap (`STATIC_PATHS` in `scripts/build-docs.ts`) and in `site/llms.txt`.

## 2f. Enterprise page (isomux.com/enterprise)

- **File:** `site/enterprise.html`.
- **Audience:** a company that wants to know why and how to bring Isomux in.
- **Structure:** the Hosted page's look (its CSS is kept identical where the comments say so), with a top bar that stays in view and holds a Get a license button to the storefront (`cloud.isomux.com/enterprise`, which signs the buyer in on its own enterprise sign-in page). Then the title, one sentence and the pitch video (`site/enterprise-pitch.mp4`, poster `site/enterprise-pitch.jpg`; it loads only on play; with `?lang=es` or `?lang=ca` it shows Spanish subtitles from the start, `site/enterprise-pitch-es.vtt`); For your employees (cards, a diagram, and links to the two Isomux for Enterprise posts); For your IT team (cards on servers, model accounts, permissions and formal verification, each with links to the docs); Price and terms (who uses it free, a price card with Nil's approved price and the sample agreement as a PDF, `site/isomux-sample-agreement.pdf`, a card with what the license includes, then seats, support response times and included engineering time in folds, with the sample agreement's terms, and a last line that links the source-available license); How to start; and the contact form. The diagram is `site/enterprise-colleagues.svg` and its `-dark` copy (its two agents, and those in `site/enterprise-normies.svg`, are copies of the waiting pose of `ui/office/Character.tsx`): the docs' `enterprise-normies.svg` with "Colleagues" in place of "Normies", and with a wave that is easier to see (the arm swings clear of the face, with an outline on white). A change to the boxes or arrows goes in both. On a phone three lines take its place. The page covers the enterprise product only and does not mention Hosted.
- **Update when:** the license or what it includes, the price or the sample agreement terms (replace the PDF too), the setup guides, the contact path, the security audit or the provider docs that the IT cards link, or Isomux LLC's access to a self-hosted office changes. Every claim traces to the about page, `LICENSE`, `COMMERCIAL-LICENSE.md`, the docs, the source, the Isomux for Enterprise posts on nilmamano.com, or a statement from Nil.
- **Language:** English only. All footers link it under Product; the Spanish, Catalan and Chinese footers translate the link label (Empresas, Empreses, 企业). The Spanish and Catalan pages link it as `/enterprise?lang=es` and `/enterprise?lang=ca`, so their readers get the video with Spanish subtitles.
- **Deploy note:** static, `cleanUrls`, served at `/enterprise`. Listed in the sitemap (`STATIC_PATHS` in `scripts/build-docs.ts`) and in `site/llms.txt`.

## 2g. Contact page (isomux.com/contact)

- **File:** `site/contact.html`.
- **Audience:** visitors, and agents that check for a contact page before they recommend a company.
- **Structure:** one list of the published channels: email, Discord, GitHub issues, security reports (the security policy and `security.txt`), and commercial licenses. It names no channel that is not already published elsewhere on the site. Styled like the AI instructions page.
- **Update when:** a contact channel, the response-time statement (it matches the about page and the hosted terms) or the commercial-license path changes. The `contactPoint` in the Organization JSON-LD (section 4b) links this page.
- **Language:** English only. All footers link it under Company; the Spanish, Catalan and Chinese footers translate the link label (Contacto, Contacte, 联系我们).
- **Deploy note:** static, `cleanUrls`, served at `/contact`. Listed in the sitemap (`STATIC_PATHS` in `scripts/build-docs.ts`) and in `site/llms.txt`.

## 2h. Compare page (isomux.com/compare)

- **File:** `site/compare.html`.
- **Audience:** Visitors and AI search answers that compare Isomux with other agent tools ("Isomux vs X", "alternatives to X").
- **Structure:** a one-paragraph definition, a table with a row per tool (Isomux first) and columns only for facts that rarely change (license, agents it runs, where it runs, phone, several people in one conversation), one "Checked <date>" line under the table, and one short section per tool. Every non-Isomux cell links the tool's own repo, docs or site, never a roundup. The page owns the per-tool text; the about page (section 2d) keeps only the Competitors row, with the same tools. Styled like the about page, with a wider layout for the table.
- **Update when:** a tool is added or removed, or a fact in the table changes. Recheck every cell and change the date when you edit the table. A row added alone may carry its own date; a full recheck sets one date again. No schedule refreshes it.
- **Language:** English only. All footers link it under Product; the Spanish, Catalan and Chinese footers translate the link label (Comparativa, Comparativa, 对比).
- **Deploy note:** static, `cleanUrls`, served at `/compare`. Listed in the sitemap (`STATIC_PATHS` in `scripts/build-docs.ts`) and in `site/llms.txt`.

## 2j. Browser extension privacy policy (isomux.com/browser-extension-privacy)

- **File:** `site/browser-extension-privacy.html`.
- **Audience:** Chrome Web Store reviewers and members who install Isomux Browser. The store listing links it as the extension's privacy policy.
- **Structure:** what the extension reads, where it goes (only the member's own office), what it does not do, one line per permission, how to stop and remove it. Styled like the legal pages (section 2c).
- **Update when:** the extension's permissions change, or it reads or sends something new. The permission lines must agree with `browser-extension/manifest.json` and with the store listing's data-use and permission answers (`internal-docs/browser-extension.md`, "Chrome Web Store").
- **Language:** English only. `docs/browser-use.md` links it; no footer link.
- **Deploy note:** static, `cleanUrls`, served at `/browser-extension-privacy`. Listed in the sitemap (`STATIC_PATHS` in `scripts/build-docs.ts`) and in `site/llms.txt`.

## 2k. Phone app privacy policy (isomux.com/mobile-app-privacy)

- **File:** `site/mobile-app-privacy.html`.
- **Audience:** People who install the phone apps, and the reviewers of the two stores. The app links it from its consent and Report screens (`PRIVACY_URL` in `mobile/web/consent.ts`).
- **Structure:** what goes to the office and from there to the AI companies, dictation and read aloud, calls, how long Google and OpenAI keep a voice, notifications, reports, what stays on the phone, permissions, deletion and consent. Styled like the legal pages (section 2c).
- **Update when:** the app or the office's pages send something new or to a new receiver, the way of the notifications changes ([mobile-apps.md](mobile-apps.md), section 3), a permission changes, or the voice lines of `docs/data-retention.md` change. The consent words (`mobile.consent.*` in `shared/i18n`) must agree with it: a new receiver in them needs a new `CONSENT_VERSION`.
- **Before the apps go to the stores:** check each line against the app that goes out. The page describes the first store version, and some of it is not built yet: the QR scanner.
- **Language:** English only.
- **Deploy note:** static, `cleanUrls`, served at `/mobile-app-privacy`. No page links it, and it is not in the sitemap or `site/llms.txt`, until the apps are in the stores.

## 2i. Use cases (isomux.com/docs/use-cases)

- **Files:** `docs/use-cases.md` (the section index) and one page per use case in `docs/use-cases/`, built by the docs site (section 4). Their screenshots stay in `site/use-cases/`.
- **Audience:** Visitors and AI search answers for one buyer question each, for example how to run many coding agents at once, or how to reach them from a phone.
- **Structure:** the answer in the lead paragraph and a few short sections with screenshots; the pages for buyer questions end with a Start section that links the demo, the hosting guides and the hosted page. Screenshots on these pages come from the demo office (`/demo`) or other demo data, never from a real office, and go in as `.jpeg` `<img>` with width, height and alt. One page per distinct question, never a page per phrasing of the same question (Google calls that scaled content abuse). A new page is a new file in `docs/use-cases/`, linked from `docs/use-cases.md` (the build fails otherwise) and listed in `site/llms.txt`.
- **Pages from Nil's posts:** the section leads with one page per published Isomux post of Nil's (`non-technical-colleagues`, `ai-native`, `personal-app-store`): a few lines, the post's diagram as a `diagram-light` and a `diagram-dark` `<img>` (the CSS in `scripts/build-docs.ts` shows the one for the theme), and a link to the post by its title. They may also show screenshots from the post itself, or from demo data. No Start section. Never change the wording of the posts themselves.
- **Update when:** Nil publishes an Isomux post that names a use case, a post's diagram changes, a feature they describe changes (the office view, asks, pages, agent messaging, rooms, privileged agents, the mobile UI, install to home screen, voice input, notifications, hosting setups), or the demo's look changes enough that a screenshot misleads.
- **Language:** English only. All footers link the index under Product as Use cases, next to Docs; the Spanish, Catalan and Chinese footers translate both labels (Casos de uso, Casos d'ús, 使用场景; Documentación, Documentació, 文档).
- **Deploy note:** the old standalone pages `/use-cases/parallel-agents` and `/use-cases/phone`, and `/use-cases`, redirect permanently to the docs pages (`site-routes.json`). So does `/docs/use-cases-agents-for-normies`, with its agent Markdown, to `/docs/use-cases-non-technical-colleagues`.

## 2k. Blog (isomux.com/blog)

- **Files:** `site/blog.html` (the page around the list and each post: styles, footer, and the text shown while there are no posts) and `site-host/blog.ts`, which puts the posts in it. The posts themselves are in the `nilmamano.com` repo (section 6): write and edit them only there. isomux.com is the original for search engines, and the same posts on nilmamano.com name it as canonical.
- **How a post gets here:** `site-host/server.ts` reads `https://nilmamano.com/rss.xml` every five minutes and shows the posts with the category `isomux`. A new or edited post shows within about 15 minutes, with no commit or deploy here. A feed that is down, cut off or lacks a part of a post changes nothing: the last good posts stay, also after a restart.
- **Covers on the list:** the server makes a small copy of each post's cover and serves it at `/blog/covers/<slug>.webp`. A new picture at the same address shows by itself. All covers get one frame of 1200x630, so a cover of another shape loses its edges. A cover over 10 MB or 8 million pixels, or one that cannot be read, is left out, and the server's log says why.
- **Code in a post:** the language after the ``` of a block gives it its colours (highlight.js, plus our own grammar for `tla`). A block with no language stays plain.
- **Structure:** `/blog` (the list), `/blog/<slug>`, `/blog/rss.xml` and `/blog/sitemap.xml` (named in `site/robots.txt`; `/blog` itself is in the site's own sitemap). A link from one Isomux post to another stays on isomux.com. The pictures in a post load from nilmamano.com, which the CSP allows only on `/blog` paths (`site-routes.json`).
- **HTML of a post:** only the elements and attributes of `ALLOWED` in `site-host/blog.ts` pass. An unknown element keeps its text; scripts, frames, forms and drawings go whole. The server's log names what did not pass, so a post with a new kind of element needs a look there.
- **Update when:** a post's slug changes on nilmamano.com. Its old isomux.com address then answers 404: add a redirect in `site-routes.json`. Links to a post from this repo use its isomux.com address.
- **Language:** English only. The footers of all four languages link it.

## 2l. Small business page (isomux.com/small-business)

- **File:** `site/small-business.html`, with full Spanish, Catalan and Simplified Chinese copies at `site/es/small-business.html`, `site/ca/small-business.html` and `site/zh/small-business.html`.
- **Audience:** the owner of a small business who is not technical and wants help to start: we set up the Hosted office and the first agents. No engine names, no price, and no promise of hours or answer times.
- **Structure:** the Hosted page's look (the palette is a copy), with a top bar that stays in view; a headline and one sentence; the button to the form, and one line for who wants to set it up alone, with a link to the Hosted page; the four short videos in a row that goes round, two at a time (one on a phone), with arrows; and the contact form.
- **Videos:** the YouTube ids are in `site/youtube.js` and nowhere else, also the founders video on the Hosted page. A page shows a picture from `site/videos/`, and nothing loads from YouTube before the visitor presses play; the privacy policy (section 2c) says so. The videos are in English, and the translated pages say that.
- **Contact form:** `site/contact-form.js` runs this form and the one of the enterprise page (section 2f). `data-form` names the form for `api/contact.ts`, which marks the mail's subject with it. The script holds its texts in the four languages; the API answers in English, so a new error that a visitor can see also needs a text in the script.
- **Update when:** the offer, a video or the form changes.
- **Languages:** same rule as section 2.
- **Deploy note:** static, `cleanUrls`. The four addresses are in the sitemap (`STATIC_PATHS` in `scripts/build-docs.ts`), and the English one is in `site/llms.txt`.

## 3. Site chatbot system prompt

- **File:** `api/chat.ts` - `SYSTEM_PROMPT` constant.
- **Audience:** Indirect. Feeds the chatbot on isomux.com that answers visitor questions.
- **Structure:** a "This Chat" rule (what the bot says when asked whether the chat is logged; keep it in line with the chat-widget paragraph of `site/hosted-privacy.html`), voice/tone rules (with the form of the answer to "What is Isomux?"), "What is Isomux?" (its first sentence is the approved short answer, which the bot repeats word for word; then what a person gets, and facts for when someone asks), getting started, self-hosted guide, and a `## Full Feature List` section that mirrors the canonical inventory in `docs/features.md`. References to setup/access detail point readers at `isomux.com/docs/<slug>`.
- **Update when:** any feature changes. The prompt has an explicit "never make up features" guideline, so stale content here makes the bot lie by omission.
- **Deploy note:** an `api/` function run by `site-host/server.ts`, redeployed with the site.

## 4. Docs site (isomux.com/docs)

- **Sources:** `docs/*.md`, the hosting sources described below, and the AWS virtual page (one composed Markdown body per page). Each is rendered to a self-contained HTML page by `scripts/build-docs.ts` when the site image is built. Output is directory-style (`site/docs/<slug>/index.html`) so any static server resolves clean URLs without needing `cleanUrls`. `site/docs/` is gitignored - only the markdown sources are tracked.
- **Audience:** Anyone who needs more than the README/landing highlights - operators, security reviewers, would-be contributors.
- **Pages (in sidebar/nav order):**
  - `features.md` - canonical feature inventory. Built as the docs **landing page** at `/docs` (not `/docs/features`). It holds one line per feature: what a member can do or gains. It never holds steps (how to install, update, set or recover something), mechanics (how a feature works) or edge-case behaviour; those go on the docs page for that area (`hosting-reference.md`, `access-and-invites.md`, `llm-providers.md`, `browser-use.md` and so on), in the agent reference (`server/agent-reference/*.md`) or in the product UI. Change it only when a member gains, loses or sees a different feature, not for every member-visible change. A comment in its front matter repeats this rule for editors.
  - `use-cases.md` - the Use cases index at `/docs/use-cases`. Its pages, `docs/use-cases/<name>.md`, build to `/docs/use-cases-<name>` and sit under it in the sidebar, like the hosting guides; see section 2i.
  - `self-hosted.md` - outcome-based hosting decision diagram at `/docs/hosting` (the source filename stays `self-hosted.md`; `/docs/self-hosted` redirects here). `scripts/hosting-docs.ts` maps nine stable guide IDs to `/docs/hosting-<id>` and supplies their diagram, guide return notices, and legacy fragment destinations. Eight guide sources live in `docs/hosting/`; `deploy/container/README.md` is the sole AWS guide source, rendered as the virtual `hosting-aws` page. Explicit named blocks in `docs/hosting/blocks/` are expanded at build time; fragments never emit pages. Every guide's composed Markdown is emitted under `site/_agent/docs/` and embedded as that page's chatbot context. Native links handle selection, history, and no-JS access. `site/legacy-links.js` redirects old fragment links of any page with an entry in `LEGACY_LINKS` (`scripts/build-docs.ts`). The HTML shows no list of them; the agent Markdown does, and no-JS readers stay on the page. The retired `/docs/vps-install` and `/docs/deployments` URLs still redirect here (`site-routes.json`).
  - `hosting-reference.md` - optional installer settings, root-access checks, the `networkBind` setting, build recovery, memory protection, and deployment boundaries. Required setup and later operations belong in the relevant complete guide. Container internals stay in `deploy/container/reference.md`; developer verification evidence is in `internal-docs/container-verification.md`.

  - `access-and-invites.md` - short owner-first page: roles, first-owner claim, inviting a member, device links, sign-out and session revocation, the external access toggle, owner recovery. One statement per fact; boundaries go to `security-audit.md`.
  - `company-sign-in.md` - company sign-in for an owner and their IT: set it up, groups, what happens when someone leaves or the provider does not answer, a short part per provider, the way back in. The card in Settings → Office → Sign-in links it. Its security side goes to `security-audit.md`.
  - `llm-providers.md` - LLM provider connections: provider accounts (office-wide and individual), connection variables and directories, Claude on Amazon Bedrock and Vertex, Google models in OpenCode, OpenCode on a self-hosted model server.
  - `browser-use.md` - the member steps for the desktop Chrome extension: install and pair, offer a tab, unpair, update. The Integrations → Browser Use pane shows the install steps; what agents need is in `server/agent-reference/browser.md`.
  - `gmail.md` - Gmail as a message source, for the member who connects it: the key at Google, the Desktop key, work accounts, who can read the emails, passing one on, what a disconnect leaves. The steps themselves are in the form (Integrations → Messages); the design is in `gmail-source-design.md`.
  - `how-it-works.md` - short multi-provider technical overview (Bun process, Claude SDK + Codex app-server, WebSocket sync, persistence). Its picture, `site/architecture.png`, is rendered from an SVG that the maintainer keeps with the media sources, outside this repo: change the SVG and render it again, never edit the PNG.
  - `isolation-model.md` - one short page for IT readers: the hard and soft boundaries of an office, what is hard and soft about secrets, and what an admin should do. Each boundary line links the section behind it, in the audit, `hosting-reference.md` or `access-and-invites.md`; the detail stays in `security-audit.md`. Update it when a boundary in the audit's sections 1.5, 3, 4, 6.2a, 6.3, 6.6 or 7 changes, or when the system prompt changes what agents do by default with tokens or another member's requests.
  - `security-audit.md` - the page an IT security reviewer reads and forwards. Section 1 reads alone: at a glance, the architecture diagram (`site/security-architecture.svg` and `-dark.svg`, drawn by `scripts/security-architecture-svg.py`: edit the script and run it with `site` as its argument, never the SVGs), where data lives, what leaves the machine, access control, model routes, what is formally verified (1.7: update it when a model in `formal/` or a Cedar property in `server/policy/proofs.ts` is added, removed or changes what it proves) and questions IT asks. Then the authorization threat model (sections 2 to 8) and the findings (9). Update section 1.4 and the diagram when the office or an engine starts or stops sending something off the machine, and 1.6 when a model route changes. Keep sections 2 to 8 short: each statement names a boundary (who can get into the office, or what a caller can reach past its access); a line that only describes a feature or a behavior, such as a size cap, a timeout, a load limit or a retry, does not go in. Remove a finding when it is fixed (git history keeps it) and update the "last updated" date at the top.
  - `data-retention.md` - what each delete in the office keeps, where office data and its copies are (backups, provider directories, logs, disk snapshots), and the full-erase procedure. The full-erase rule is the guarantee; the store list and the delete table help a reader and go stale, so update them when a store or a delete changes.
  - `developer-api.md` - Isomux developer resource index: website OpenAPI contract, self-hosted API authentication, route-table source, personal API tokens, memory READ/APPEND/REPLACE contract and limits, and structured error shape.
- **Frontmatter:** `title`, `description`, `navTitle` (override the sidebar label and the top bar's page name when the H1 is too long), and `order` (override nav position). Give a page a `description` when its first paragraph does not summarize it: search results show the description, and without one the build cuts the first paragraph. Hosting guide pages take theirs from the `description` field in `scripts/hosting-docs.ts`.
- **Internal safety evidence:** `internal-docs/safety-hooks.md` records the maintained scope, evidence, and limits for Claude and Codex pre-tool safety hooks. Update it when the policy surface, backend hook contract, installation checks, failure behavior, or isolation boundary changes.
- **Sidebar nav:** every doc page renders a sidebar listing all pages, with the current one highlighted (sticky on desktop; above the content on screens up to 900px wide, folded under a Docs menu summary that opens it).
- **Build:** `bun run build:docs`. The renderer rewrites local `.md` links to clean `/docs/<slug>` URLs (links to `features.md` → `/docs`), auto-generates an "On this page" TOC from H2/H3 headings, and writes Markdown variants under `site/_agent/docs/` for content negotiation. Trusted-source-only - no HTML sanitization (see the comment at the top of the script if outside contributions to `docs/` are ever accepted).
- **Update when:** any feature is added, removed, or changed that's covered by a page above. Change `features.md` only under the rule in its entry above.
- **Deploy note:** built by `scripts/site-image-tests.ts` in `.github/workflows/site-image.yml` and served by `site-host/server.ts` with `site-routes.json`'s `cleanUrls: true`.

## 4b. Machine-readable site resources

- **Files:** `site/llms.txt` (with a "When to use Isomux" section), `site/openapi.json`, `site/api-catalog.json` (the RFC 9727 API catalog, served at `/.well-known/api-catalog`), the JSON-LD in the four landing pages (`SoftwareApplication` with `offers`, and an `Organization`), the `AboutPage` JSON-LD in `site/about.html`, `site/ai-instructions.html` (section 2e), `site/_agent/index.md`, and the generated `site/_agent/docs/` Markdown variants. `site-routes.json` adds a `Link` header on `/` (api-catalog, service-desc, describedby, service-doc) and a temporary `/pricing` redirect to `/hosted#plans`.
- **Audience:** Agents, API clients, and search indexes.
- **Update when:** public site routes, the website API, docs paths, the product's developer-resource links, prices, the license limit or contact channels change. The landing and about pages carry the same `Organization` object (`@id` `https://isomux.com/#organization`); edit both together. Its address is region and country only: the registered street address is a home address. The `offers` prices follow `site/hosted.html`, and the free offer states the license's people limit.
- **Deploy note:** `middleware.ts` negotiates HTML and Markdown for the landing and docs URLs. The response must keep `Vary: Accept, Accept-Encoding`; unsupported media types return 406. Every `/api/chat` response carries the `RateLimit-Policy` and `RateLimit` fields of the IETF draft draft-ietf-httpapi-ratelimit-headers, and a 429 adds `Retry-After`, as does the 503 when the shared daily budget (`CHAT_BUDGET` in `api/chat.ts`) is spent; `site/openapi.json` documents them.

## 5. `/help` slash command

- **File:** `server/command-handlers.ts` - the `help` handler (around line 298).
- **Audience:** Agents/users inside Isomux who type `/help` in a conversation.
- **Content:** a card that opens a read-only modal with a Receptionist pointer, the docs link, a link to the Skills page, and the available commands, rendered in the reader's language. Skills are not listed; the Skills page lists them.
- **Related:** `server/commands.ts` holds the command registry (structure only); the words for each command live in the catalogs under `shared/i18n/`, reached through `shared/i18n/command-keys.ts`. A command with no description key fails `shared/i18n/catalog.test.ts`. Never interpolate one localised phrase into another localised template: composing a translated duration or label into a translated sentence renders a Latin space between two CJK runs in Chinese, and every gate stays green on it (found 2026-09-16 in the shared-login queue line). Split the sentence so each template carries its own words, and render through `translatorFor` to see it. Two keys may carry the same English when their surfaces can need different translations (gender, a column against a button); when both name the same thing in the same role, they share one key, and an alias command points at its command's description key.
- **Update when:** a new slash command is added, or existing command behavior changes.

## 6. Blog post (external repo)

- **File:** `~/nil/nilmamano.com/blog/isomux.mdx` (separate repo: `nilmamano.com`).
- **Audience:** Readers of isomux.com/blog, where it shows by itself (section 2k), and of nilmamano.com - architecture deep dive, not a feature list.
- **Structure:** Introduction, How the Claude Agent SDK Works, How Codex Differs, The Agent Lifecycle, The WebSocket Layer, The Frontend, QoL Features, Final Thoughts.
- **Images:** `~/nil/nilmamano.com/public/blog/isomux/`.
- **Update when:** architecture-level changes land (SDK upgrades, lifecycle changes, new backends, new subsystems). Small feature tweaks usually don't need a blog update; the QoL Features section is the most likely to go stale.
- **Deploy note:** lives in a separate Next.js repo - commit and push there, not here.

## 7. Personal site - homepage highlight (short blurb)

- **File:** `~/nil/nilmamano.com/app/lib/highlights.ts` (the `HIGHLIGHTS` array, `agentic-tooling` entry's `blurb`).
- **Audience:** Visitors landing on nilmamano.com - one-line pitch in the homepage highlights.
- **Structure:** `statement` + `blurb` (one to two sentences) + `links`. Keep the blurb tight.
- **Update when:** headline framing changes. Keep in lockstep with the body prose in `highlight-bodies.tsx` (section 8).

## 8. Personal site - homepage highlight (body prose)

- **File:** `~/nil/nilmamano.com/app/lib/highlight-bodies.tsx` (the `HIGHLIGHT_BODIES` map, `agentic-tooling` entry).
- **Audience:** Visitors on the nilmamano.com homepage - the expanded highlight prose with inline links, shared by the desktop orbit center and the mobile list.
- **Structure:** short prose with woven links. Mirror the `highlights.ts` blurb (section 7) in spirit.
- **Update when:** headline framing changes. Keep consistent with section 7.

## 9. Personal site - homepage chatbot system prompt

- **File:** `~/nil/nilmamano.com/app/lib/chat-prompts.ts` (look for the Isomux bullet in the homepage prompt).
- **Audience:** Indirect - feeds the chatbot on nilmamano.com (different from the isomux.com chatbot, which is a separate file).
- **Update when:** the one-line description of Isomux needs to stay accurate (e.g., when the underlying tech stack or scope changes).

## 10. Resume

- **File:** `~/nil/nilmamano.com/_source_assets/resume_nilmamano.tex` (the Isomux bullets under `\section*{Projects}`).
- **Audience:** Recruiters / collaborators who download the resume PDF at `nilmamano.com/resume/resume_nilmamano.pdf`.
- **Compiled output:** `~/nil/nilmamano.com/public/resume/resume_nilmamano.pdf`. The nilmamano.com site image on our VPS serves it as a static file, so the PDF in `public/resume/` is what visitors download. Edits to the .tex don't ship until the PDF is recompiled and committed alongside.
- **How to recompile:** `pdflatex` is installed via `texlive-latex-recommended`, `texlive-latex-extra`, and `texlive-fonts-recommended`. Run two passes (the second is needed so hyperref settles the bookmark outlines):
  ```
  cd ~/nil/nilmamano.com
  pdflatex -interaction=nonstopmode -halt-on-error -output-directory=/tmp/resume-build _source_assets/resume_nilmamano.tex
  pdflatex -interaction=nonstopmode -halt-on-error -output-directory=/tmp/resume-build _source_assets/resume_nilmamano.tex
  cp /tmp/resume-build/resume_nilmamano.pdf public/resume/resume_nilmamano.pdf
  ```
  Aux/log files stay in `/tmp/resume-build` so they don't clutter the repo. Verify with `pdftotext public/resume/resume_nilmamano.pdf - | grep <new copy>` before committing.
- **Update when:** architecture or scope changes meaningfully (e.g., new backend, new tech in the stack list).

## 11. GitHub org profile

- **File:** `profile/README.md` in a separate repo, `github.com/isomux/.github`. Renders on `github.com/isomux` as the org's public landing.
- **Audience:** Developers landing on the org page.
- **Structure:** tagline, the free-for-personal-use/source-available line, the office clip (`profile/office.gif`, served from this repo), a trimmed `## Coworkers...` list taken from the main README, and a links list (isomux.com, the docs, the source repo, the blog post, Discord).
- **Update when:** the headline tagline changes (keep aligned with the README's first line), the `Coworkers...` bullets change (section 1), or the showcase clip is replaced. Rare.
- **Deploy note:** lives in a separate repo; push directly, no CI. If the main repo is ever transferred from `nmamano/isomux` to `isomux/isomux`, update the source-code link here too.

## Secondary / internal references

These aren't user-facing docs, but they do describe features and can fall out of date:

- `AGENTS.md` - developer/agent-facing overview of the codebase (read by Claude Code, Codex, and other tools that follow the AGENTS.md convention). `CLAUDE.md` is a one-line pointer to it. Update when architecture or conventions change.
- `CONTRIBUTING.md` - for outside contributors: when to open an issue or a pull request, and the checks before a pull request. Keep it current when `bun run ci`, `scripts/gate-tests.ts` output or the pre-push hook change.
- `internal-docs/` - design documents for individual features. Historical/reference only; not expected to stay current, except the **maintained** ones below. (Operator-facing docs live in `docs/`; see section 4.)
- `internal-docs/backup-restore.md` - the **maintained** break-glass runbook for the daily `~/.isomux` backup: what the tarballs hold, and the stop-service / move-aside / extract / restart restore procedure. Linked from `server/backup.ts`. It stays in `internal-docs/` rather than the docs site because it is an emergency procedure for whoever runs the box, not a feature page; the one-line user-facing summary lives in `docs/features.md`. Keep it current when the backup schedule, archive layout, or state-root resolution changes.
- `internal-docs/post-release-verification.md` - the **maintained** mandatory playbook run after every release: fresh install, update from the previous release, the onboarding walk, and environment-shape checks, with the disposition rule for what earns a same-day patch tag. Keep it current when the install/update paths or the first-run surfaces change.
- `internal-docs/testing-guide.md` - the **maintained** living reference for the test suite: the tiers (T0-T3), how to run (`bun test` vs `bun run test:live`), the seam-to-test-file map, and conventions. Unlike the rest of `internal-docs/`, keep this current as the test suite evolves. (Its companion `internal-docs/generic-runtime-refactor.md` stays the historical design/decision record.)
- `mobile/README.md` and `internal-docs/mobile-apps.md` - the phone apps: what each folder holds, and the plan with its status. Update when `mobile/` or a task of the plan changes.
- `control-plane/README.md` - the **maintained** reference for the hosted control
  plane: its store and driver protocol, the web app (including its own copy of
  the i18n catalogs under `control-plane/web/lib/i18n/`, which the office's
  `shared/i18n/` cannot be imported into), billing, invites,
  cancellation, and the deployed topology (since 2026-10-06 one Docker host that
  deploys from main; the Vercel and fly.io sections are short retirement
  notes, and the Neon measurements stay as a dated record) with the operator procedures for each. Unlike the design documents in `internal-docs/`,
  keep it current as the control plane changes - it is what the next person
  reads before touching a deployment, and every measured claim in it carries a
  date.
- `formal/` - the **maintained** models of parts of Isomux that a tool checks. `formal/README.md` is the index; each model's README says what it proves and leaves out. Update a model when a rule it copies changes: a conformance test fails when a constant it copies drifts from the code. The authority models also compare their guards with the server's checks (Bend Part B, the TLA+ trace check). The guards of the other models are copies: each model's `sources.json` fingerprints the code it copies, and the formal nightly files a task when that code changes (formal/README.md, "How a model stays in step with the code"). `formal/server-code/` runs the server's own functions instead of a copy; its README says how to repair a model that the nightly names.
- `internal-docs/private/` - gitignored, so it lives only on the box it was written on. Business and legal facts behind hosted isomux: entity and account identifiers, API key scopes, recurring filing deadlines, and a pointer to the session transcript where each was set up. `legal-entity.md` is the entry point. `public-deny-list.txt` holds the infrastructure names `scripts/private-names.ts` keeps out of tracked files.
- `server/commands.ts` - the slash-command registry. Its per-command WORDS live in the catalogs (`shared/i18n/en.ts` and siblings) under `commands.<name>.description`, keyed by `shared/i18n/command-keys.ts`; both the autocomplete UI and `/help` read them from there in the reader's language.
- `server/system-prompt.ts` `buildSystemPrompt()` - the system prompt injected into every spawned agent (called from `server/agent-manager.ts`). Update when the agent's role or capabilities change.
- `server/agent-reference/*.md` - the on-demand operational contracts named by the system prompt. Update the matching topic whenever an agent-facing office route, scope, request shape, response shape, error, or safe example changes. Each page is at most 8 KB as served: cut first, then split into a sub-page (`internal-docs/system-prompt-pointers.md`, Caps).
- `docs/developer-api.md` also documents the discovery manifest: a desk agent has a 1-based `room`; the lobby agent has `room: null`, `roomName: "Lobby"`, and `roomId: "lobby"`. Keep both discovery aliases and the members-chat routes in sync with the runtime.
- `docs/developer-api.md` documents the agent context and subscription checks. Keep their room-scoped authentication, refresh behavior, response metadata, and unavailable reasons in sync with the route table and `server/agent-reference/usage.md`.
- `shared/receptionist-profile.ts` and `server/receptionist-profile.ts` define and render the Isomux Receptionist profile. The renderer includes `ISOMUX_KNOWLEDGE` from `api/chat.ts` byte for byte at spawn. Office name and members are a spawn-time snapshot; the expanded text persists as normal custom instructions. `shared/agent-templates.ts` holds the template catalog. Lobby agents persist in the typed room bucket in `agents.json`.

## Quick checklist when adding a member-visible feature

1. `README.md` `## Feature Highlights` - only if the feature is headline-level.
2. `site/index.html` - only when it is a headline feature: a clip in `<section id="features">`.
3. `docs/features.md` - only when a member gains, loses or sees a different feature: one line, no steps or mechanics (section 4).
4. `docs/<other>.md` - touch the relevant page if the feature affects setup, access, backup, etc. Steps and mechanics go here, not in `features.md`.
5. `api/chat.ts` `SYSTEM_PROMPT` - the feature-list section and any relevant guideline.
6. `server/command-handlers.ts` `help` handler and/or `server/commands.ts` - only if it adds a command or changes tips. A new command also needs its `commands.<name>.description` in all four catalogs (en, es, ca, zh) and an entry in `shared/i18n/command-keys.ts`.
7. `nilmamano.com/blog/isomux.mdx` - only for architecture-level changes.
8. `nilmamano.com/app/lib/highlights.ts` and `nilmamano.com/app/lib/highlight-bodies.tsx` - only if the change rises to the elevator-pitch level.
9. `nilmamano.com/app/lib/chat-prompts.ts` - only if the one-line summary needs to change.
10. `nilmamano.com/_source_assets/resume_nilmamano.tex` - only for architecture/stack-level changes. Recompile the PDF (see section 10 for the command) and commit `public/resume/resume_nilmamano.pdf` alongside the .tex in the same change.
11. `github.com/isomux/.github` `profile/README.md` - only if the headline tagline, the `Coworkers...` bullets, or the showcase clip changes.
12. `docs/use-cases/*.md` - only if the feature is one they describe (section 2i).
