import { Fragment, useMemo, type ReactNode } from "react";
import { WHATSAPP_APP } from "../../shared/whatsapp.ts";
import { DISCORD_APP } from "../../shared/discord.ts";

// A messaging reply draft as the contact will see it (task 125f2606): the
// app's inline marks drawn, the marks themselves gone. Each app has its own
// marks:
//   WhatsApp: *bold*, _italic_, ~strike~, `code`, ```mono```.
//   Discord:  **bold**, *italic* and _italic_, __underline__, ~~strike~~,
//             ||spoiler||, `code`, ```code```.
// The longer mark is read first, so ** wins over *. On WhatsApp, and for
// Discord's *, an opening mark is followed by a non-blank and a closing mark
// follows one. WhatsApp's marks, and Discord's _, also need a word boundary:
// the opening mark at the start or after a blank or punctuation, the closing
// mark at the end or before one. A mark with no partner, or with nothing
// between, stays a character. Marks other than code nest, and nothing inside
// code is read. On WhatsApp only ``` spans a line break; on Discord every
// mark does. Discord also hides a ``` block's language word and the line
// breaks around its code, and a backslash before punctuation shows that
// character as text. Headings, lists, block quotes and links stay text with
// their line breaks.

export type DraftToken =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | {
      type: "bold" | "italic" | "strike" | "underline" | "spoiler";
      children: DraftToken[];
    };

// The apps whose drafts are drawn with their marks.
export function formatsDraft(app: string | undefined): boolean {
  return app === WHATSAPP_APP || app === DISCORD_APP;
}

type Mark = {
  mark: string;
  type: "code" | "bold" | "italic" | "strike" | "underline" | "spoiler";
  // Opening mark before a non-blank, closing mark after one.
  blank: boolean;
  // A letter or digit neither before the opening mark nor after the closing.
  word: boolean;
  // The span ends at a line break.
  oneLine: boolean;
  // The closing mark is not followed by one more of its character
  // (Discord's *, ** and __), so ***x*** is bold italic.
  single?: boolean;
  // Discord's code block: a language word on the first line and the line
  // breaks around the code are not shown.
  block?: boolean;
};

const WHATSAPP: Mark[] = [
  { mark: "```", type: "code", blank: true, word: true, oneLine: false },
  { mark: "`", type: "code", blank: true, word: true, oneLine: true },
  { mark: "*", type: "bold", blank: true, word: true, oneLine: true },
  { mark: "_", type: "italic", blank: true, word: true, oneLine: true },
  { mark: "~", type: "strike", blank: true, word: true, oneLine: true },
];

const DISCORD: Mark[] = [
  {
    mark: "```",
    type: "code",
    blank: false,
    word: false,
    oneLine: false,
    block: true,
  },
  { mark: "`", type: "code", blank: false, word: false, oneLine: false },
  { mark: "||", type: "spoiler", blank: false, word: false, oneLine: false },
  {
    mark: "**",
    type: "bold",
    blank: false,
    word: false,
    oneLine: false,
    single: true,
  },
  {
    mark: "__",
    type: "underline",
    blank: false,
    word: false,
    oneLine: false,
    single: true,
  },
  { mark: "~~", type: "strike", blank: false, word: false, oneLine: false },
  {
    mark: "*",
    type: "italic",
    blank: true,
    word: false,
    oneLine: false,
    single: true,
  },
  { mark: "_", type: "italic", blank: false, word: true, oneLine: false },
];

const WORD = /[\p{L}\p{N}]/u;
const BLANK = /\s/;

function opens(text: string, at: number, m: Mark): boolean {
  const after = text[at + m.mark.length];
  if (after === undefined) return false;
  if (m.blank && BLANK.test(after)) return false;
  return !(m.word && at > 0 && WORD.test(text[at - 1]));
}

function closes(text: string, at: number, m: Mark): boolean {
  if (m.blank && BLANK.test(text[at - 1])) return false;
  const after = text[at + m.mark.length];
  if (after === undefined) return true;
  if (m.word && WORD.test(after)) return false;
  return !(m.single && after === m.mark[0]);
}

// On Discord, a backslash before punctuation shows that character as text.
const ESCAPED = /[^0-9A-Za-z\s]/;
function escapes(text: string, at: number, escape: boolean): boolean {
  return (
    escape &&
    text[at] === "\\" &&
    at + 1 < text.length &&
    ESCAPED.test(text[at + 1])
  );
}

// Where the span opened at `at` closes, or -1: the first closing mark with
// something between. An escaped character never closes a span other than
// code.
function closeOf(text: string, at: number, m: Mark, escape: boolean): number {
  const start = at + m.mark.length;
  for (let k = start; k < text.length; k++) {
    if (m.oneLine && text[k] === "\n") return -1;
    if (m.type !== "code" && escapes(text, k, escape)) {
      k++;
      continue;
    }
    if (k > start && text.startsWith(m.mark, k) && closes(text, k, m)) return k;
  }
  return -1;
}

// A Discord code block's code: without a language word on its first line
// and without the line breaks around it.
function blockCode(inner: string): string {
  return inner.replace(/^[a-z0-9_+\-.#]+\n/i, "").replace(/^\n+|\n+$/g, "");
}

function scan(text: string, marks: Mark[], escape: boolean): DraftToken[] {
  const tokens: DraftToken[] = [];
  let plain = "";
  let i = 0;
  outer: while (i < text.length) {
    if (escapes(text, i, escape)) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    for (const m of marks) {
      if (!text.startsWith(m.mark, i) || !opens(text, i, m)) continue;
      const end = closeOf(text, i, m, escape);
      if (end < 0) continue;
      if (plain) tokens.push({ type: "text", text: plain });
      plain = "";
      const inner = text.slice(i + m.mark.length, end);
      tokens.push(
        m.type === "code"
          ? { type: "code", text: m.block ? blockCode(inner) : inner }
          : { type: m.type, children: scan(inner, marks, escape) },
      );
      i = end + m.mark.length;
      continue outer;
    }
    plain += text[i];
    i++;
  }
  if (plain) tokens.push({ type: "text", text: plain });
  return tokens;
}

// The draft's tokens on its app; an app with no marks gives the text.
export function draftTokens(app: string, text: string): DraftToken[] {
  if (app === WHATSAPP_APP) return scan(text, WHATSAPP, false);
  if (app === DISCORD_APP) return scan(text, DISCORD, true);
  return [{ type: "text", text }];
}

const CODE_STYLE = {
  fontFamily: "var(--font-mono)",
  fontSize: "0.92em",
  background: "var(--bg-secondary)",
  padding: "1px 4px",
  borderRadius: 4,
};

function render(tokens: DraftToken[]): ReactNode[] {
  return tokens.map((token, i) => {
    switch (token.type) {
      case "text":
        return <Fragment key={i}>{token.text}</Fragment>;
      case "code":
        return (
          <code key={i} style={CODE_STYLE}>
            {token.text}
          </code>
        );
      case "bold":
        return <strong key={i}>{render(token.children)}</strong>;
      case "italic":
        return <em key={i}>{render(token.children)}</em>;
      case "strike":
        return <s key={i}>{render(token.children)}</s>;
      case "underline":
        return <u key={i}>{render(token.children)}</u>;
      case "spoiler":
        return (
          <span
            key={i}
            data-draft-spoiler=""
            style={{
              background: "var(--border-medium)",
              color: "var(--text-secondary)",
              borderRadius: 3,
            }}
          >
            {render(token.children)}
          </span>
        );
    }
  });
}

// The draft's text with its app's marks drawn.
export function DraftText({ app, text }: { app: string; text: string }) {
  const nodes = useMemo(() => render(draftTokens(app, text)), [app, text]);
  return <>{nodes}</>;
}
