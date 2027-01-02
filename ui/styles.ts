import { emitThemesCss } from "./themes.ts";
import { disabledButtonCss } from "./components/dialog-styles.ts";
import { PHONE_TOP } from "./safe-area.ts";
import { FIGURE_CSS } from "./office/Character.tsx";

export const CSS = `
  * { margin:0; padding:0; box-sizing:border-box; }
  ::-webkit-scrollbar { width:6px; }
  ::-webkit-scrollbar-track { background:transparent; }
  ::-webkit-scrollbar-thumb { background:var(--bg-hover); border-radius:3px; }
  .hide-scrollbar::-webkit-scrollbar { display:none; }
  .hide-scrollbar { scrollbar-width:none; -ms-overflow-style:none; }
  /* ui/office/RoomTabBar.tsx: the tab scroller reaches below the bar for the
     ghost stickers. Only its track takes pointer events, so that strip passes
     clicks to the office. iOS does not scroll an overflow box with
     pointer-events none (WebKit bug 183870), so there the scroller keeps them
     (tasks 17537680, d4f9210e). */
  .room-tab-scroller { pointer-events:none; }
  @supports (-webkit-touch-callout: none) {
    .room-tab-scroller { pointer-events:auto; }
  }

${FIGURE_CSS}
  @keyframes dotPulse { 0%,100%{opacity:1;transform:scale(1)} 50%{opacity:0.7;transform:scale(1.15)} }
  @keyframes termEnter { from{opacity:0} to{opacity:1} }
  @keyframes hudIn { from{opacity:0;transform:translateY(4px) scale(0.97)} to{opacity:1;transform:translateY(0) scale(1)} }
  @keyframes toastSlide { from{opacity:0;transform:translateY(14px)} to{opacity:1;transform:translateY(0)} }
  @keyframes dotBounce { 0%,80%,100%{opacity:0.3;transform:scale(0.8)} 40%{opacity:1;transform:scale(1.2)} }
  @keyframes fadeIn { from{opacity:0} to{opacity:1} }
  @keyframes topicSpin { from{transform:rotate(0deg)} to{transform:rotate(360deg)} }
  @keyframes mic-pulse { 0%,100%{box-shadow:0 0 0 0 rgba(255,50,50,0.4)} 50%{box-shadow:0 0 0 6px rgba(255,50,50,0)} }

${emitThemesCss()}

  /* Mode-dependent visuals (independent of which specific theme is active). */
  [data-theme-mode="light"] .lamp-glow { display: none; }
  [data-theme-mode="light"] .lobby-dark-only { display: none; }
  [data-theme-mode="light"] .window-night { display: none; }
  :root .window-day, [data-theme-mode="dark"] .window-day { display: none; }
  [data-theme-mode="light"] .window-day { display: block; }
  .sunrays { display: none; }
  [data-theme-mode="light"] .sunrays { display: block; }
  .neon-sign-on { display: none; }
  .neon-sign-off { display: block; }
  [data-theme-mode="dark"] .neon-sign-on { display: block; }
  [data-theme-mode="dark"] .neon-sign-off { display: none; }

  @keyframes neonFlicker {
    0%, 100% { opacity: 1; }
    4% { opacity: 0.85; }
    6% { opacity: 1; }
    40% { opacity: 1; }
    42% { opacity: 0.7; }
    43% { opacity: 1; }
    80% { opacity: 1; }
    82% { opacity: 0.9; }
    83% { opacity: 1; }
  }

  /* Two font stacks. Code, tool output, terminals and diffs use --font-mono;
     everything else uses --font-ui. ui/fonts/fonts.css declares both. */
  :root {
    --font-ui: 'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif;
    --font-mono: 'JetBrains Mono', ui-monospace, monospace;
  }
  body { background: var(--bg-base); overflow:hidden; font-family: var(--font-ui); }
  html, body { max-width: 100vw; overflow-x: hidden; }
  /* Editable controls need one visible glyph per character. Disable calt too;
     select and button share this rule harmlessly so typography stays centralized. */
  input, select, textarea, button { font-family: inherit; font-variant-ligatures: none; }
  /* Every disabled button looks disabled (dialog-styles.ts, OWN_DISABLED_LOOK_ATTR). */
  ${disabledButtonCss()}
  select option, select optgroup { background: var(--bg-base); color: var(--text-primary); }
  /* The browser default is a fixed grey; the floor text colour holds 4.5:1 in every theme. */
  ::placeholder { color: var(--text-hint); opacity: 1; }
  /* A composer that is off: its buttons are icons and small tools, which
     disabledLook alone leaves close to their normal look. */
  [data-composer-off] button:disabled, button[data-composer-off]:disabled, [data-composer-off] [data-composer-prompt] { opacity: 0.5; }
  /* On the narrowest phones the call button leaves the composer's hint less
     than a word of room. A field that is off keeps its line: it says why. */
  @media (max-width: 359px) {
    [data-chat-input-row]:has([data-call-start]) textarea:enabled::placeholder {
      color: transparent;
    }
  }

  /* Markdown content styles */
  /* Reply content can carry raw HTML with inline styles (task 1b92a224).
     transform makes the box the containing block for fixed and absolute
     descendants and a stacking context; overflow: clip then cuts everything
     at its edge. Unlike contain or overflow: hidden, neither makes a
     formatting context, so the text still wraps around the bubble's corner.
     The raw block wrapper below is not positioned, so this still applies
     inside it. */
  .md-content {
    font-size: 13px; line-height: 1.7; color: var(--text-secondary);
    transform: translate(0); overflow: clip; overflow-clip-margin: 2px;
  }
  /* The corner (BubbleCorner in ui/log-view/bubble-corner.tsx) paints above
     the reply, and an open Speak error above the next bubble's corner. */
  .bubble-corner { position: relative; z-index: 1; }
  .bubble-corner:has([role="alert"]) { z-index: 2; }
  .md-content p { margin: 0 0 8px 0; }
  .md-content p:last-child { margin-bottom: 0; }
  .md-content strong { color: var(--text-primary); font-weight: 600; }
  .md-content em { color: var(--text-dim); }
  .md-content .katex-math[data-katex-display="true"] { display: block; overflow-x: auto; overflow-y: hidden; }
  .md-content h1, .md-content h2, .md-content h3, .md-content h4 {
    color: var(--text-primary); margin: 12px 0 6px 0; font-weight: 600;
  }
  .md-content h1 { font-size: 16px; }
  .md-content h2 { font-size: 15px; }
  .md-content h3 { font-size: 14px; }
  .md-content code {
    font-family: var(--font-mono); font-size: 12px;
    background: var(--bg-code); padding: 1px 5px; border-radius: 4px; color: var(--text-dim);
  }
  /* The box of a code block is drawn by its wrapper, and the pre scrolls
     inside it, short of a right column that holds the copy button, so the
     button never covers code at any scroll position. */
  .code-block-wrapper {
    position: relative; margin: 8px 0; overflow: hidden;
    background: var(--bg-code-block); border-radius: 8px; border: 1px solid var(--border-subtle);
  }
  /* A chat bubble floats its date and buttons top right (BubbleCorner in
     ui/log-view/bubble-corner.tsx). A box that scrolls is a block formatting
     context, and a browser narrows one beside a float, so these blocks start
     below the float and keep the full width. */
  .code-block-wrapper, .md-content .table-wrapper, .md-content .mermaid-wrapper,
  .md-content .raw-html-wrapper,
  .md-content .katex-math[data-katex-display="true"] { clear: both; }
  /* Each top-level raw HTML block (wrapRawBlocks in ui/log-view/Markdown.tsx)
     scrolls sideways when it is wider than the message. */
  .md-content .raw-html-wrapper { overflow-x: auto; overflow-y: hidden; max-width: 100%; }
  .md-content pre {
    background: var(--bg-code-block); border-radius: 8px; padding: 10px 14px;
    margin: 0; overflow-x: auto; border: 1px solid var(--border-subtle);
    position: relative;
  }
  .code-block-wrapper > pre {
    background: transparent; border: 0; border-radius: 0; margin-right: 36px; padding-right: 0;
  }
  .md-content pre code {
    background: transparent; padding: 0; font-size: 12px; line-height: 1.5; color: var(--text-dim);
  }

  /* Syntax highlighting tokens */
  .hljs-keyword, .hljs-selector-tag, .hljs-built_in, .hljs-name { color: var(--hljs-keyword); }
  .hljs-string, .hljs-attr, .hljs-addition { color: var(--hljs-string); }
  .hljs-comment, .hljs-quote { color: var(--hljs-comment); font-style: italic; }
  .hljs-number, .hljs-literal, .hljs-boolean { color: var(--hljs-number); }
  .hljs-function .hljs-title, .hljs-title.function_, .hljs-title.class_ { color: var(--hljs-function); }
  .hljs-type, .hljs-template-variable { color: var(--hljs-type); }
  .hljs-variable, .hljs-template-tag { color: var(--hljs-variable); }
  .hljs-regexp, .hljs-link { color: var(--hljs-regexp); }
  .hljs-symbol, .hljs-bullet { color: var(--hljs-symbol); }
  .hljs-meta, .hljs-meta .hljs-keyword { color: var(--hljs-meta); }
  .hljs-deletion { color: var(--hljs-deletion); }
  .hljs-section, .hljs-title { color: var(--hljs-function); font-weight: 600; }
  .hljs-attribute { color: var(--hljs-type); }
  .hljs-params { color: var(--text-dim); }
  .md-content ul, .md-content ol { margin: 4px 0 8px 20px; }
  .md-content li { margin: 2px 0; }
  .md-content a { color: var(--accent-text); text-decoration: none; }
  .md-content a:hover { text-decoration: underline; }
  /* A click opens the image in the lightbox (linked-image.ts). */
  .md-content img { cursor: zoom-in; }
  .md-content a img { cursor: pointer; }
  /* An image from an outside site, shown as a link (html-sanitize.ts). */
  .md-content a.md-outside-image::before {
    content: ""; display: inline-block; width: 0.95em; height: 0.95em;
    margin-right: 0.3em; vertical-align: -0.12em; background: currentColor;
    -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.5' stroke-linejoin='round'%3E%3Crect x='1.75' y='2.75' width='12.5' height='10.5' rx='1.5'/%3E%3Ccircle cx='5.5' cy='6.5' r='1.25'/%3E%3Cpath d='M2 12l4-4 3 3 2-2 3 3'/%3E%3C/svg%3E") center / contain no-repeat;
    mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.5' stroke-linejoin='round'%3E%3Crect x='1.75' y='2.75' width='12.5' height='10.5' rx='1.5'/%3E%3Ccircle cx='5.5' cy='6.5' r='1.25'/%3E%3Cpath d='M2 12l4-4 3 3 2-2 3 3'/%3E%3C/svg%3E") center / contain no-repeat;
  }
  .task-id-chip {
    display: inline-flex; align-items: center; max-width: 100%;
    padding: 1px 6px; border: 1px solid var(--border-medium); border-radius: 5px;
    background: var(--bg-subtle); color: var(--accent-text); cursor: pointer;
    font: inherit; font-size: 0.9em; line-height: 1.35; vertical-align: baseline;
  }
  .task-id-chip::after { content: attr(data-task-label); white-space: pre; }
  .task-id-chip:hover { background: var(--bg-hover); }
  .task-id-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  /* The back room strip's link to the front (BackRoomStrip.tsx). */
  .back-room-front-link {
    display: inline-flex; align-items: center; gap: 5px; vertical-align: middle;
    padding: 2px 8px 2px 6px; border: 1px solid var(--border-medium);
    border-radius: 6px; background: var(--btn-surface); color: var(--text-primary);
    font: inherit; font-weight: 600; line-height: 1.4; cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
  }
  .back-room-front-link svg { width: 13px; height: 13px; color: var(--text-dim); }
  .back-room-front-link:hover { background: var(--bg-hover); border-color: var(--border-light); }
  .back-room-front-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .md-content blockquote {
    border-left: 3px solid var(--border-light); margin: 8px 0; padding: 4px 12px; color: var(--text-dim);
  }
  .md-content hr { border: none; border-top: 1px solid var(--border); margin: 12px 0; }
  .md-content .table-wrapper { overflow-x: auto; margin: 8px 0; max-width: 100%; }
  .md-content table { border-collapse: collapse; }
  .md-content th, .md-content td {
    border: 1px solid var(--border); padding: 6px 10px; text-align: left; font-size: 12px; white-space: nowrap;
  }
  .md-content th { background: var(--bg-subtle); color: var(--text-primary); font-weight: 600; }

  @media (pointer: coarse) {
    /* Keep iOS selection handles in charge of message text. The chat's swipe
       listener separately yields as soon as a text range exists. */
    .chat-messages { -webkit-user-select: text; user-select: text; }
  }

  /* Mermaid diagrams: the wrapper is the responsive boundary AND a horizontal
     scroller. body has overflow-x:hidden, so without a local scroll context
     any diagram wider than the column would be clipped to invisibility.
     overflow-x:auto only paints a scrollbar when the SVG actually exceeds
     the column, so on normal-sized diagrams it stays invisible. */
  .md-content .mermaid-wrapper {
    position: relative;
    margin: 8px 0;
    max-width: 100%;
    overflow-x: auto;
    /* Defensive: -webkit-overflow-scrolling is a no-op on iOS 13+ but
       keeping it preserves smooth-momentum horizontal scroll on any older
       device where the user hits a diagram wider than the column. */
    -webkit-overflow-scrolling: touch;
  }
  /* mermaid emits SVGs with width="100%" HTML attr + inline max-width:Npx
     matching the diagram's intrinsic width. That responsive default scales
     correctly with the column. We only center the SVG; deliberately NOT
     overriding mermaid's max-width, so small diagrams keep their intended
     size instead of stretching to fill the chat column. */
  .md-content .mermaid-wrapper > .mermaid > svg {
    display: block;
    margin: 0 auto;
  }
  /* Mermaid draws the label of an active gantt bar in the colour for text on
     the bar (taskTextDarkColor, set in ui/log-view/Markdown.tsx), also when
     the label does not fit and lies beside the bar, on the dark page. */
  .md-content .mermaid text[class*="taskTextOutside"][fill="#2c2c2c"] {
    fill: var(--text-primary);
  }
  /* The wrapper-data-attribute carries the diagram source; .mermaid is
     empty until the effect renders SVG or writes an error message. Empty
     ::before shows a placeholder string so cold loads don't show a blank
     gap. Once .mermaid has either an SVG or error text inside, :empty no
     longer matches and the placeholder is gone. Font/color rules live here
     (not on .mermaid itself) so they don't inherit into the rendered SVG's
     text labels. */
  .md-content .mermaid { display: block; }
  .md-content .mermaid:empty::before {
    /* The words are catalog-fed: ui/log-view/Markdown.tsx puts them on the
       node as data-loading, because a stylesheet cannot read the catalog. */
    content: attr(data-loading);
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-dim);
  }
  /* Visible failure state. The Markdown effect sets data-mermaid-error to
     "true" on the wrapper when mermaid cannot draw a diagram, so the user
     sees what failed (and we get diagnostic info from a screenshot) instead
     of a silently-blank wrapper. A diagram whose files did not load has the
     value "load" and keeps the normal look. */
  .md-content .mermaid-wrapper[data-mermaid-error="true"] {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--red-text);
    background: var(--red-bg);
    border: 1px dashed var(--red);
    border-radius: 4px;
    padding: 6px 8px;
    white-space: pre-wrap;
    overflow-wrap: break-word;
  }

  /* Mobile: ensure code blocks don't overflow horizontally */
  @media (max-width: 767px) {
    .md-content pre, .code-block-wrapper { max-width: calc(100vw - 48px); }
    .code-block-wrapper > pre { max-width: none; }
    .md-content .table-wrapper { max-width: calc(100vw - 48px); }
    .md-content code { word-break: break-all; }
    .md-content pre code { word-break: normal; }
  }

  /* Narrow log view: drop labels from header action buttons (icons + tooltips remain).
     Container query keys off the chat column's actual width so opening the side
     editor/terminal collapses labels even when the window itself is wide. */
  .log-view-shell {
    --log-header-controls-gap: clamp(4px, 0.8cqi, 10px);
    --nav-actions-gap: clamp(2px, 0.5cqi, 6px);
    --nav-action-inner-gap: clamp(3px, 0.5cqi, 6px);
    --nav-action-inline-padding: clamp(5px, 0.8cqi, 10px);
  }
  @container (max-width: 1199px) {
    .log-view-column .nav-action-label { display: none; }
  }

  /* The desktop chat sidebar's rows (ui/components/ChatSidebar.tsx): a
     background on hover and on the highlighted search hit, and a filled one
     on the open agent and page. The rows of the share sheet
     (ui/components/AppShareSheet.tsx) and of a searchable menu
     (ui/components/SearchPicker.tsx) look the same. */
  .chat-sidebar-row { background: transparent; }
  .app-share-row { background: transparent; }
  .search-picker-row { background: transparent; }
  .chat-sidebar-row:hover,
  .chat-sidebar-row[data-sidebar-search-active],
  .app-share-row:hover,
  .app-share-row:active,
  .search-picker-row[data-picker-active] {
    background: color-mix(in srgb, var(--text-primary) 7%, transparent);
  }
  /* A touch screen keeps the hover after a tap. */
  @media (hover: hover) {
    .search-picker-row:hover { background: color-mix(in srgb, var(--text-primary) 7%, transparent); }
  }
  /* Tasks 5dac6b9b, c921308f, 4bf1571c. A row's actions (room header:
     sliders and "+"; agent and member row: sliders and pin; Office row: an
     owner's sliders): over the row's right end on
     hover and on keyboard focus, so they take no room in the row and the
     folded summary keeps one right edge.
     Task 4eea73fc: with no hover (touch screens), the open room in view
     shows its buttons, so they stay reachable. */
  .chat-sidebar-row-actions {
    position: absolute;
    top: 50%;
    right: 4px;
    transform: translateY(-50%);
    display: flex;
    gap: 2px;
    opacity: 0;
    pointer-events: none;
  }
  .chat-sidebar-row-actions:has(:focus-visible) {
    opacity: 1;
    pointer-events: auto;
  }
  /* Task 814f0136: only where a pointer hovers. A touch screen that reveals
     the actions on a tap (iOS) holds back that tap's click, so a row took
     two taps to open. */
  @media (hover: hover) {
    .chat-sidebar-room-row:hover .chat-sidebar-row-actions,
    .chat-sidebar-agent:hover .chat-sidebar-row-actions,
    .chat-sidebar-member:hover .chat-sidebar-row-actions,
    .chat-sidebar-office:hover .chat-sidebar-row-actions {
      opacity: 1;
      pointer-events: auto;
    }
  }
  @media (hover: none) {
    .chat-sidebar-row-actions[data-in-view] {
      opacity: 1;
      pointer-events: auto;
    }
    /* Task 814f0136: the open agent or member row keeps its actions in
       view, so its name, topic and badges end before them. */
    .chat-sidebar-agent:has(> .chat-sidebar-row-actions[data-in-view]) > .chat-sidebar-row,
    .chat-sidebar-member:has(> .chat-sidebar-row-actions[data-in-view]) > .chat-sidebar-row {
      padding-right: calc(var(--row-action-size) + 10px) !important;
    }
    .chat-sidebar-agent:has(> .chat-sidebar-row-actions[data-in-view] > :nth-child(2)) > .chat-sidebar-row,
    .chat-sidebar-member:has(> .chat-sidebar-row-actions[data-in-view] > :nth-child(2)) > .chat-sidebar-row {
      padding-right: calc(2 * var(--row-action-size) + 12px) !important;
    }
  }
  .chat-sidebar-agent,
  .chat-sidebar-member,
  .chat-sidebar-office,
  .chat-sidebar-room-row,
  .chat-sidebar-drop-into { position: relative; border-radius: 7px; }
  /* A drag's drop place: a blue line above or below the row, or a ring on
     Tucked rooms. Over the row, so the hover background never hides it. */
  [data-drop="before"]::before,
  [data-drop="after"]::after {
    content: "";
    position: absolute;
    left: 6px;
    right: 6px;
    height: 2px;
    border-radius: 1px;
    background: var(--accent);
    z-index: 3;
    pointer-events: none;
  }
  [data-drop="before"]::before { top: -1px; }
  [data-drop="after"]::after { bottom: -1px; }
  [data-drop="into"] { box-shadow: 0 0 0 2px var(--accent); }
  /* --row-action-size: a row action's width and height (44 px in the
     phone drawer). The one source of it, also for the room a row keeps for
     its actions (task 814f0136). */
  :root { --row-action-size: 26px; }
  .phone-sidebar { --row-action-size: 44px; }
  /* --settings-knob: the sliders icon's knobs (NavIcons SettingsIcon) take
     the button's own background, so they hide the line behind them and show
     no disc. The solid surface keeps the button opaque: an unread badge
     under it does not show through. */
  .chat-sidebar-row-action {
    --settings-knob: color-mix(in srgb, var(--text-primary) 7%, var(--bg-surface-solid));
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: var(--row-action-size);
    min-height: var(--row-action-size);
    padding: 5px;
    border: none;
    border-radius: 6px;
    color: var(--text-dim);
    cursor: pointer;
    background: var(--settings-knob);
  }
  .chat-sidebar-row-action:hover {
    --settings-knob: color-mix(in srgb, var(--text-primary) 14%, var(--bg-surface-solid));
    color: var(--text-primary);
  }
  /* Task c1b3113e. A hovered agent, member or Office row already has the 7%
     background, so its buttons take one more step of it to stand out, as
     the room header's do from the bare sidebar. */
  .chat-sidebar-agent .chat-sidebar-row-action,
  .chat-sidebar-member .chat-sidebar-row-action,
  .chat-sidebar-office .chat-sidebar-row-action {
    --settings-knob: color-mix(in srgb, var(--text-primary) 14%, var(--bg-surface-solid));
  }
  .chat-sidebar-agent .chat-sidebar-row-action:hover,
  .chat-sidebar-member .chat-sidebar-row-action:hover,
  .chat-sidebar-office .chat-sidebar-row-action:hover {
    --settings-knob: color-mix(in srgb, var(--text-primary) 21%, var(--bg-surface-solid));
  }
  .chat-sidebar-pin[aria-pressed="true"] { color: var(--accent); }

  /* The sidebar's slot (ui/components/SidebarSlot.tsx): it opens and closes
     over 200 ms, not while its edge is dragged, and not with reduced
     motion. Its edge shows a line only on hover or drag; the sidebar's own
     border is the edge otherwise. */
  .chat-sidebar-slot { transition: width 0.2s ease-out; }
  .chat-sidebar-slot[data-dragging] { transition: none; }
  @media (prefers-reduced-motion: reduce) {
    .chat-sidebar-slot { transition: none; }
    /* The twins' fade: !important over NavActions' inline transition. */
    .nav-action-fade-in { animation: none; }
    .nav-action-fade-out { transition: none !important; }
  }
  .chat-sidebar-resizer::after {
    left: auto;
    right: 0;
    background: transparent;
  }

  /* A top-bar button the open sidebar repeats fades out as it opens and in
     as it closes (ui/hooks/useTwinFade.ts). */
  .nav-action-fade-out {
    opacity: 0;
    pointer-events: none;
  }
  .nav-action-fade-in { animation: navActionFadeIn 0.2s ease-out; }
  @keyframes navActionFadeIn { from { opacity: 0; } to { opacity: 1; } }
  .chat-sidebar-row[aria-current="page"] {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
  }

  /* The phone's sidebar drawer (task 3cced5be; App.tsx): the sidebar slides
     in from the left over a dimmed view, at most 85% of the width. Its rows
     and the room actions are 44 px touch targets, the page rows at the top
     32 px. */
  .phone-sidebar { position: fixed; inset: 0; z-index: 800; }
  .phone-sidebar-backdrop {
    position: absolute;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    animation: phoneSidebarFade 0.2s ease-out;
  }
  .phone-sidebar-panel {
    --chat-sidebar-w: min(320px, 85vw);
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: var(--chat-sidebar-w);
    box-sizing: border-box;
    padding-top: ${PHONE_TOP};
    padding-bottom: env(safe-area-inset-bottom, 0px);
    background: var(--bg-surface);
    box-shadow: 4px 0 24px rgba(0, 0, 0, 0.4);
    animation: phoneSidebarIn 0.2s ease-out;
  }
  @keyframes phoneSidebarIn { from { transform: translateX(-100%); } to { transform: none; } }
  @keyframes phoneSidebarFade { from { opacity: 0; } to { opacity: 1; } }
  @media (prefers-reduced-motion: reduce) {
    .phone-sidebar-backdrop,
    .phone-sidebar-panel { animation: none; }
  }
  /* The OS user section's status dot (MemberOsUserSection.tsx) pulses while
     a command runs, not with reduced motion. */
  .os-user-status-dot[data-pulse] { animation: dotPulse 1.4s ease-in-out infinite; }
  @media (prefers-reduced-motion: reduce) {
    .os-user-status-dot[data-pulse] { animation: none; }
  }
  /* The call bar (CallBar.tsx): the ring turns while the member is not heard,
     and "Talk now" pops when it appears. */
  .call-wait-ring { animation: topicSpin 0.9s linear infinite; }
  .call-talk-now { animation: callTalkNow 0.45s ease-out; }
  @keyframes callTalkNow {
    0% { transform: scale(0.8); box-shadow: 0 0 0 0 var(--green); }
    50% { transform: scale(1.08); }
    100% { transform: scale(1); box-shadow: 0 0 0 10px transparent; }
  }
  @media (prefers-reduced-motion: reduce) {
    .call-wait-ring, .call-talk-now { animation: none; }
  }
  /* The row of the Voice page that a chat's phone or mic button opened
     (VoiceSection.tsx): it pulses twice, then keeps its still mark. The mark is
     a layer behind the row, so it moves nothing. The Mic row has no padding of
     its own: there the mark reaches past it. */
  [data-voice-marked] { position: relative; z-index: 0; }
  [data-voice-marked]::before {
    content: "";
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: 8px;
    background: var(--accent-bg);
    box-shadow: 0 0 0 1px var(--accent);
    animation: voiceMarkPulse 0.7s ease-in-out 0.2s 2;
  }
  [data-voice-mic][data-voice-marked]::before { inset: -6px -10px; }
  @keyframes voiceMarkPulse {
    50% {
      background: color-mix(in srgb, var(--accent) 32%, transparent);
      box-shadow: 0 0 0 5px color-mix(in srgb, var(--accent) 65%, transparent);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    [data-voice-marked]::before { animation: none; }
  }
  .phone-sidebar .chat-sidebar-row { min-height: 44px; }
  /* Task 25c4f64b: the page rows above the room list and the Office row's
     sliders are 32 px, so the rows take a third of a phone screen, not half. */
  .phone-sidebar [data-sidebar-block="top"] { --row-action-size: 32px; }
  .phone-sidebar [data-sidebar-block="top"] .chat-sidebar-row { min-height: 32px; }
  .phone-sidebar [data-sidebar-collapse] {
    min-width: 44px;
    min-height: 44px;
    justify-content: center;
  }

  /* Side panel resizer: invisible 6 px hit target with a 1 px visible line
     drawn via ::after so the line tints on hover/drag without layout reflow. */
  .panel-resizer { background: transparent; }
  .panel-resizer::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: 3px;
    width: 1px;
    background: var(--border-strong);
    transition: background 0.15s, width 0.1s;
    pointer-events: none;
  }
  .panel-resizer:hover::after,
  .panel-resizer:active::after {
    background: var(--accent);
    width: 2px;
    left: 2.5px;
  }
  @media (max-width: 1199px) {
    .nav-action-label { display: none; }
  }

  /* The spawn dialog and the Agent settings page share one form. */
  .spawn-agent-dialog-desktop { width: min(640px, 94vw); }
  .engine-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .agent-dialog-grid { display: block; }
  .agent-settings-group { margin-bottom: 24px; min-width: 0; }
  .agent-settings-group-title {
    margin: 0 0 12px;
    padding-bottom: 5px;
    border-bottom: 1px solid var(--border-subtle);
    color: var(--text-primary);
    font-size: 13px;
    font-weight: 700;
  }
  .agent-settings-fields { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px 28px; }
  .agent-settings-fields > * { min-width: 0; }
  .agent-instructions-section > button { margin-top: 12px; }
  .outfit-options { border: 0; padding: 0; margin: 0 0 14px; min-width: 0; }
  .outfit-options legend { font-size: 12px; font-weight: 600; color: var(--text-muted); margin-bottom: 6px; padding: 0; }
  .outfit-tiles { display: flex; flex-wrap: wrap; gap: 4px; }
  .outfit-tile { width: 44px; height: 44px; padding: 0; flex: 0 0 44px; border: 2px solid var(--border); border-radius: 8px; background: var(--bg-input); color: var(--text-primary); cursor: pointer; font: inherit; }
  .outfit-tile[aria-pressed="true"], .outfit-colors button[aria-pressed="true"] { border-color: var(--accent); background-color: var(--bg-elevated); }
  .outfit-tile:focus-visible, .outfit-colors button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .outfit-tile-picture { height: 40px; display: flex; align-items: center; justify-content: center; overflow: hidden; }
  .outfit-tile-head svg { flex-shrink: 0; transform: translateY(1px); }
  .outfit-selected-label { font-weight: 400; color: var(--text-secondary); }
  .outfit-tile.room-decor-tile { width: 58px; flex-basis: 58px; overflow: hidden; }
  .outfit-tile.room-decor-preset { width: 102px; height: 80px; flex-basis: 102px; overflow: hidden; }
  .room-decor-picture { display: flex; align-items: center; justify-content: center; height: 100%; border-radius: 6px; overflow: hidden; }
  .outfit-colors { display: flex; flex-wrap: wrap; gap: 4px; }
  .outfit-colors button { display: grid; place-items: center; width: 36px; height: 36px; padding: 3px; border: 2px solid transparent; border-radius: 7px; background: transparent; cursor: pointer; }
  .outfit-colors button span { display: block; width: 24px; height: 24px; border-radius: 4px; }
  .agent-privileged-control,
  .agent-auto-handoff-control {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-height: 38px;
    padding: 8px 12px;
    box-sizing: border-box;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-input);
    color: var(--text-primary);
    cursor: pointer;
  }
  .agent-privileged-control input,
  .agent-auto-handoff-control input { width: 18px; height: 18px; flex-shrink: 0; }
  .agent-privileged-control span,
  .agent-auto-handoff-control span { line-height: 18px; }
  .agent-auto-handoff-tokens {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 8px;
    font-size: 13px;
    color: var(--text-secondary);
  }
  @media (min-width: 1000px) {
    .spawn-agent-dialog-desktop { width: min(1040px, 94vw); }
    .agent-settings-fields { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
  }
  /* On the page the fields pair up by the section's own width, which the
     sidebars beside it take from the window's. */
  .agent-settings-page-body { container-type: inline-size; }
  .agent-settings-page-body .agent-settings-fields { grid-template-columns: minmax(0, 1fr); }
  @container (min-width: 640px) {
    .agent-settings-page-body .agent-settings-fields { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
  }

  /* A provider's row on Model providers (ui/components/provider-row.tsx): the
     account buttons end the head line, or have a line of their own on a
     narrow card. The width alone picks, and the head keeps one height, so no
     state of an account moves the rows under it. */
  .provider-rows { container: provider-rows / inline-size; }
  .message-log-row { background: none; cursor: pointer; }
  .message-log-row:hover { background: var(--bg-hover); }
  .provider-row-head { display: flex; flex-direction: column; gap: 10px; }
  .provider-row-account { display: flex; gap: 8px; min-width: 0; }
  /* On a small phone (360 px), three buttons fit with no label cut. */
  @container provider-rows (max-width: 320px) {
    .provider-row-account button { padding-inline: 10px !important; }
  }
  @container provider-rows (min-width: 600px) {
    .provider-row-head { flex-direction: row; align-items: center; gap: 12px; min-height: 32px; }
    .provider-row-name { flex: 1; min-width: 0; }
  }

  /* Copy buttons. A button that shows a copy outcome keeps its colors under
     the pointer, which is still on it right after the click. */
  .copy-btn:not([data-copy-outcome]):not(:disabled):hover { color: var(--text-secondary) !important; border-color: var(--border-light) !important; background: var(--bg-hover) !important; }
  .code-copy-btn {
    position: absolute; top: 6px; right: 6px; z-index: 1;
    width: 24px; height: 24px;
    display: flex; align-items: center; justify-content: center;
    border: 1px solid var(--border-medium); border-radius: 6px;
    background: var(--btn-surface); color: var(--text-faint);
    cursor: pointer; padding: 0;
    transition: color 0.15s, background 0.15s, border-color 0.15s;
  }
  .code-copy-btn[data-copy-outcome="copied"] { color: var(--green-text); background: var(--green-bg); }
  .code-copy-btn[data-copy-outcome="failed"] { color: var(--red-text); background: var(--red-bg); }

  /* diff2html - chat-context tweaks: tighter density, no per-file double-border. */
  .d2h-isomux-host .d2h-file-wrapper {
    border: none; border-radius: 0; margin-bottom: 0;
  }
  .d2h-isomux-host .d2h-file-header {
    display: none;
  }
  .d2h-isomux-host .d2h-diff-table {
    font-family: var(--font-mono); font-size: 12px;
  }
  /* Side-by-side shows a single line number per pane, so its gutter can be
     tightened. Line-by-line is intentionally left at diff2html's defaults: its
     gutter holds BOTH the old and new line numbers (two floated columns), so
     narrowing it collapses the two numbers on top of each other on every line
     where they diverge (i.e. below any hunk) - which is what broke the gutter
     for large diffs in the modal view. */
  .d2h-isomux-host .d2h-code-side-line {
    padding: 0 3em; width: calc(100% - 6em);
  }
  .d2h-isomux-host .d2h-code-side-linenumber {
    width: 3.5em;
  }

  /* Dark mode: re-route diff2html's light defaults to its own dark palette. */
  [data-theme-mode="dark"] .d2h-isomux-host {
    --d2h-bg-color: var(--d2h-dark-bg-color);
    --d2h-border-color: var(--d2h-dark-border-color);
    --d2h-dim-color: var(--d2h-dark-dim-color);
    --d2h-line-border-color: var(--d2h-dark-line-border-color);
    --d2h-file-header-bg-color: var(--d2h-dark-file-header-bg-color);
    --d2h-file-header-border-color: var(--d2h-dark-file-header-border-color);
    --d2h-empty-placeholder-bg-color: var(--d2h-dark-empty-placeholder-bg-color);
    --d2h-empty-placeholder-border-color: var(--d2h-dark-empty-placeholder-border-color);
    --d2h-selected-color: var(--d2h-dark-selected-color);
    --d2h-ins-bg-color: var(--d2h-dark-ins-bg-color);
    --d2h-ins-border-color: var(--d2h-dark-ins-border-color);
    --d2h-ins-highlight-bg-color: var(--d2h-dark-ins-highlight-bg-color);
    --d2h-ins-label-color: var(--d2h-dark-ins-label-color);
    --d2h-del-bg-color: var(--d2h-dark-del-bg-color);
    --d2h-del-border-color: var(--d2h-dark-del-border-color);
    --d2h-del-highlight-bg-color: var(--d2h-dark-del-highlight-bg-color);
    --d2h-del-label-color: var(--d2h-dark-del-label-color);
    --d2h-change-del-color: var(--d2h-dark-change-del-color);
    --d2h-change-ins-color: var(--d2h-dark-change-ins-color);
    --d2h-info-bg-color: var(--d2h-dark-info-bg-color);
    --d2h-info-border-color: var(--d2h-dark-info-border-color);
    --d2h-change-label-color: var(--d2h-dark-change-label-color);
    --d2h-moved-label-color: var(--d2h-dark-moved-label-color);
    color: var(--d2h-dark-color);
  }
`;

// The office page only (App.tsx mounts it): on desktop the page itself never
// scrolls; each view scrolls in its own box. An element added to body outside
// the app, in flow or absolutely positioned, is cut at the window's edge, so
// nothing shows below the chat input. clip, unlike hidden, also stops
// scrollIntoView and focus from scrolling the page; position: relative makes
// body, which fills the window, the box that cuts absolute elements. The
// breakpoint is the store's isMobile; phones keep their keyboard handling.
export const OFFICE_PAGE_CSS = `
  @media (min-width: 768px) {
    html, body { height: 100%; overflow: hidden; overflow: clip; }
    body { position: relative; }
  }
`;
