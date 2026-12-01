// A messaging reply draft drawn as its app shows it (task 125f2606): each
// app's inline marks, the boundary rules that decide when a mark is a mark,
// and a mark with no partner kept as a character. The card's use of these
// tokens is in AskPrompt.quote.dom.test.tsx.
import { describe, expect, it } from "bun:test";
import { draftTokens, formatsDraft, type DraftToken } from "./draft-format.tsx";
import { WHATSAPP_APP } from "../../shared/whatsapp.ts";
import { DISCORD_APP } from "../../shared/discord.ts";

const TAG = {
  bold: "b",
  italic: "i",
  strike: "s",
  underline: "u",
  spoiler: "sp",
} as const;

// The tokens as one string, so a case does not depend on how the scanner
// cuts plain text into tokens: text as it is, a mark as <tag>...</tag>.
function show(tokens: DraftToken[]): string {
  return tokens
    .map((t) =>
      t.type === "text"
        ? t.text
        : t.type === "code"
          ? `<code>${t.text}</code>`
          : `<${TAG[t.type]}>${show(t.children)}</${TAG[t.type]}>`,
    )
    .join("");
}

// Each case is [input, expected]; the input is in the result, so a red run
// names the case.
function check(app: string, cases: [string, string][]) {
  expect(
    cases.map(([text]) => [text, show(draftTokens(app, text))]),
  ).toStrictEqual(cases);
}

describe("WhatsApp", () => {
  it("draws each mark: *bold*, _italic_, ~strike~, `code` and ```mono```", () => {
    check(WHATSAPP_APP, [
      ["*hi*", "<b>hi</b>"],
      ["see *you* at 5", "see <b>you</b> at 5"],
      ["_so_ ~not~ `x`", "<i>so</i> <s>not</s> <code>x</code>"],
      ["```mono```", "<code>mono</code>"],
      ["*a b c*", "<b>a b c</b>"],
    ]);
  });

  it("a mark opens at the start or after a blank or punctuation, and closes at the end or before one", () => {
    check(WHATSAPP_APP, [
      ["(*x*), *y*.", "(<b>x</b>), <b>y</b>."],
      ['"_x_" and ~y~!', '"<i>x</i>" and <s>y</s>!'],
      ["a*b*c", "a*b*c"],
      ["x*y*", "x*y*"],
      ["*x*y", "*x*y"],
      ["snake_case_name", "snake_case_name"],
    ]);
  });

  it("an opening mark before a blank, or a closing mark after one, is a character", () => {
    check(WHATSAPP_APP, [
      ["* x*", "* x*"],
      ["*x *", "*x *"],
      ["5 * 3 * 2", "5 * 3 * 2"],
      ["_ x _", "_ x _"],
    ]);
  });

  it("a mark with no partner, or with nothing between, stays a character", () => {
    check(WHATSAPP_APP, [
      ["*hi", "*hi"],
      ["hi_", "hi_"],
      ["~", "~"],
      ["`x", "`x"],
      ["**", "**"],
      ["a ** b", "a ** b"],
      ["||x||", "||x||"],
    ]);
  });

  it("*, _, ~ and ` never span a line break; ``` does; the line breaks stay", () => {
    check(WHATSAPP_APP, [
      ["*a\nb*", "*a\nb*"],
      ["_a\nb_", "_a\nb_"],
      ["~a\nb~", "~a\nb~"],
      ["`a\nb`", "`a\nb`"],
      ["*a*\n*b*", "<b>a</b>\n<b>b</b>"],
      ["```a\nb```", "<code>a\nb</code>"],
    ]);
  });

  it("bold, italic and strike nest; nothing inside code is read", () => {
    check(WHATSAPP_APP, [
      ["*_x_*", "<b><i>x</i></b>"],
      ["_*x*_", "<i><b>x</b></i>"],
      ["*bold _and it_*", "<b>bold <i>and it</i></b>"],
      ["~*x*~", "<s><b>x</b></s>"],
      ["`*x* _y_`", "<code>*x* _y_</code>"],
      ["```*x*\n_y_```", "<code>*x*\n_y_</code>"],
    ]);
  });

  it("list, quote and heading lines stay text with their marks", () => {
    check(WHATSAPP_APP, [
      ["- *a*\n> b\n# c\n1. d", "- <b>a</b>\n> b\n# c\n1. d"],
    ]);
  });
});

describe("Discord", () => {
  it("draws each mark: **bold**, *italic*, _italic_, __underline__, ~~strike~~, ||spoiler||, `code` and ```code```", () => {
    check(DISCORD_APP, [
      ["**b**", "<b>b</b>"],
      ["*i*", "<i>i</i>"],
      ["_i_", "<i>i</i>"],
      ["__u__", "<u>u</u>"],
      ["~~s~~", "<s>s</s>"],
      ["||sp||", "<sp>sp</sp>"],
      ["`c`", "<code>c</code>"],
      ["```c```", "<code>c</code>"],
    ]);
  });

  // The same characters mean other things than on WhatsApp.
  it("reads the longer mark first, and single ~ and * as Discord does", () => {
    check(DISCORD_APP, [
      ["**a *b* c**", "<b>a <i>b</i> c</b>"],
      ["__a _b_ c__", "<u>a <i>b</i> c</u>"],
      ["~x~", "~x~"],
      ["||a **b**||", "<sp>a <b>b</b></sp>"],
    ]);
  });

  it("* needs no word boundary, _ does", () => {
    check(DISCORD_APP, [
      ["a*b*c", "a<i>b</i>c"],
      ["snake_case_name", "snake_case_name"],
      ["(_x_)", "(<i>x</i>)"],
    ]);
  });

  it("an opening mark before a blank, or a closing one after it, or one with no partner, is a character", () => {
    check(DISCORD_APP, [
      ["* x*", "* x*"],
      ["*x *", "*x *"],
      ["**x", "**x"],
      ["||x", "||x"],
    ]);
  });

  // Discord's parser (simple-markdown) matches a span with [\s\S], unlike
  // WhatsApp.
  it("a mark spans a line break", () => {
    check(DISCORD_APP, [
      ["**a\nb**", "<b>a\nb</b>"],
      ["~~a\nb~~", "<s>a\nb</s>"],
    ]);
  });

  it("nothing inside code is read", () => {
    check(DISCORD_APP, [
      ["`**x** __y__`", "<code>**x** __y__</code>"],
      ["```**x**\n||y||```", "<code>**x**\n||y||</code>"],
    ]);
  });

  // Discord's code block: a language word on the first line is not shown,
  // nor the line breaks around the code.
  it("a ``` block hides its language line and the line breaks around the code", () => {
    check(DISCORD_APP, [
      ["```js\nconst x = 1\n```", "<code>const x = 1</code>"],
      ["```\ncode\n```", "<code>code</code>"],
      ["```a b\nc```", "<code>a b\nc</code>"],
    ]);
  });

  // Either nesting looks the same, so either order passes.
  it("***x*** is bold italic and ___x___ underline italic", () => {
    const cases: [string, string[]][] = [
      ["***x***", ["<b><i>x</i></b>", "<i><b>x</b></i>"]],
      ["___x___", ["<u><i>x</i></u>", "<i><u>x</u></i>"]],
    ];
    for (const [text, either] of cases) {
      const got = show(draftTokens(DISCORD_APP, text));
      expect([text, either.includes(got) ? either[0] : got]).toStrictEqual([
        text,
        either[0],
      ]);
    }
  });

  it("a backslash before punctuation shows that character as text, and hides the backslash", () => {
    check(DISCORD_APP, [
      ["\\*not\\*", "*not*"],
      ["\\_\\_x\\_\\_", "__x__"],
      ["a\\b", "a\\b"],
    ]);
  });
});

it("only WhatsApp and Discord drafts are drawn with marks", () => {
  expect(
    [WHATSAPP_APP, DISCORD_APP, "signal", "", undefined].map(formatsDraft),
  ).toStrictEqual([true, true, false, false, false]);
});
