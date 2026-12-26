import { describe, expect, it } from "bun:test";
import {
  CHAT_ONLY_CLOSE as END,
  CHAT_ONLY_OPEN as START,
  splitChatOnly,
} from "./chat-only.ts";

const TABLE = "| a | b |\n| - | - |\n| 1 | 2 |";

// Spaces that change nothing on the screen or in speech do not count: before a
// line break, one or two in a row, and one that starts a paragraph.
const tidy = (text: string) =>
  text
    .replace(/[ \t]+$/gm, "")
    .replace(/(\S) {2,}/g, "$1 ")
    .replace(/\n\n (?=\S)/g, "\n\n");

function split(reply: string) {
  const { text, metadata } = splitChatOnly(reply);
  return {
    text: tidy(text),
    call: metadata ? tidy(metadata.callText) : null,
  };
}

describe("a part marked as chat only", () => {
  // The reply, what the chat shows, and what a call reads.
  const rows: [string, string, string, string][] = [
    [
      "in a sentence",
      `See ${START}https://a.example/b${END} for it.`,
      "See https://a.example/b for it.",
      "See for it.",
    ],
    [
      "at the end of a line",
      `Milk ${START}(2 l)${END}\nand eggs.`,
      "Milk (2 l)\nand eggs.",
      "Milk\nand eggs.",
    ],
    [
      "in other letter cases",
      "It is <Chat-Only>42</CHAT-ONLY> in all.",
      "It is 42 in all.",
      "It is in all.",
    ],
    [
      "twice",
      `One ${START}two${END} three ${START}four${END} five`,
      "One two three four five",
      "One three five",
    ],
    ["as the whole reply", `${START}\n${TABLE}\n${END}`, TABLE, ""],
    [
      "with its tags on lines of their own, next to other lines",
      `Here:\n${START}\n${TABLE}\n${END}\nTell me.`,
      `Here:\n\n${TABLE}\n\nTell me.`,
      "Here:\n\nTell me.",
    ],
    [
      "with its tags in paragraphs of their own",
      `Here:\n\n${START}\n\n${TABLE}\n\n${END}\n\nTell me.`,
      `Here:\n\n${TABLE}\n\nTell me.`,
      "Here:\n\nTell me.",
    ],
    // With no break, the next line is a row of the table.
    [
      "of several lines, with its end tag at the end of a line",
      `${START}${TABLE}${END}\nTell me.`,
      `${TABLE}\n\nTell me.`,
      "Tell me.",
    ],
    [
      "of several lines, inside a line",
      `Your list: ${START}- a\n- b${END} Done.`,
      "Your list:\n\n- a\n- b\n\nDone.",
      "Your list:\n\nDone.",
    ],
    [
      "with blank lines and indentation, which stay",
      `- one\n  ${START}\n  \`\`\`\n  a\n\n\n    b\n  \`\`\`\n  ${END}\n- two`,
      "- one\n\n  ```\n  a\n\n\n    b\n  ```\n\n- two",
      "- one\n\n- two",
    ],
    [
      "with a first line that is indented",
      `Code:\n${START}\n    a = 1\n${END}`,
      "Code:\n\n    a = 1",
      "Code:",
    ],
    [
      "after blank lines, which stay",
      `a\n\n\n\nb ${START}c${END}`,
      "a\n\n\n\nb c",
      "a\n\n\n\nb",
    ],
    [
      "with an end tag in its code block",
      `${START}\n\`\`\`\n${END}\n\`\`\`\n${END}\nIt is in the chat.`,
      `\`\`\`\n${END}\n\`\`\`\n\nIt is in the chat.`,
      "It is in the chat.",
    ],
    [
      "after a tag in a code span",
      `\`${START}\` hides ${START}this${END}.`,
      `\`${START}\` hides this.`,
      `\`${START}\` hides .`,
    ],
    // A stray backtick in each paragraph makes no code span.
    [
      "between two stray backticks",
      `A \` here.\n\n${START}list${END}\n\nB \` there.`,
      "A ` here.\n\nlist\n\nB ` there.",
      "A ` here.\n\nB ` there.",
    ],
    [
      "in a code block with no end",
      `\`\`\`\nx\n${START}\ny\n${END}`,
      "```\nx\n\ny",
      "```\nx",
    ],
    // Else the end of the first block starts one that holds the mark.
    [
      "between two code blocks, the first one in a list",
      `1. \`\`\`sh\n   x\n   \`\`\`\n\nHere: ${START}y${END}\n\n\`\`\`\nz\n\`\`\``,
      "1. ```sh\n   x\n   ```\n\nHere: y\n\n```\nz\n```",
      "1. ```sh\n   x\n   ```\n\nHere:\n\n```\nz\n```",
    ],
    [
      "after a start tag with no end",
      `One ${START}two ${START}three${END} four`,
      "One two three four",
      "One two four",
    ],
    [
      "before an end tag with no start",
      `One ${START}two${END} three${END} four`,
      "One two three four",
      "One three four",
    ],
  ];
  for (const [what, reply, text, call] of rows)
    it(`${what}: the chat shows it, and the call does not read it`, () => {
      expect(split(reply)).toEqual({ text, call });
    });

  it("leaves no space at the ends of what a call reads", () => {
    const { metadata } = splitChatOnly(
      `${START}a${END}\n\n Milk. \n\n${START}b${END}`,
    );
    expect(metadata).toEqual({ callText: "Milk." });
  });
});

describe("a mark that hides nothing", () => {
  // The reply, and what both the chat and the call get.
  const rows: [string, string, string][] = [
    ["a start with no end", `The rest: ${START}a and b`, "The rest: a and b"],
    [
      "a start with no end on its own line",
      `Here:\n${START}\n${TABLE}`,
      `Here:\n\n${TABLE}`,
    ],
    ["an end with no start", `a${END} b`, "a b"],
    ["an end before a start", `a ${END}b${START} c`, "a b c"],
    ["a pair around nothing", `Fine.${START}${END}`, "Fine."],
    ["a pair around blank lines", `Fine.\n${START}\n\n${END}`, "Fine."],
  ];
  for (const [what, reply, text] of rows)
    it(`${what} is taken out, and the call reads the text`, () => {
      const { text: shown, call } = split(reply);
      expect({ text: shown.trimEnd(), call }).toEqual({ text, call: null });
    });

  it("leaves no text when the reply is only a pair around nothing", () => {
    const { text, metadata } = splitChatOnly(`${START}\n${END}`);
    expect({ text: text.trim(), metadata }).toEqual({
      text: "",
      metadata: undefined,
    });
  });
});

describe("a reply that stays as it is", () => {
  const PAIR = `${START}x${END}`;
  const rows: [string, string][] = [
    ["no mark", " Plain  text \n\n\n\n- a  \n"],
    ["a pair in a code block", `So:\n\`\`\`html\n${PAIR}\n\`\`\`\n`],
    ["a pair in a code block of tildes", `~~~\n${PAIR}\n\`\`\`\n${PAIR}\n~~~`],
    [
      "a pair in a code block of a list item",
      `- So:\n\n      \`\`\`\n      ${PAIR}\n      \`\`\``,
    ],
    ["a pair in a code block of a quote", `> ~~~\n> ${PAIR}\n> ~~~`],
    [
      "a pair in a code block that holds a shorter fence",
      `\`\`\`\`\n\`\`\`\n${PAIR}\n\`\`\`\n${PAIR}\n\`\`\`\``,
    ],
    [
      "a pair after a fence that ends no code block",
      `\`\`\`\na\n\`\`\`js\n${PAIR}\n\`\`\``,
    ],
    ["tags in code spans", `Put \`${START}\` before it and \`${END}\` after.`],
    [
      "a tag in a code span with a backtick in it",
      `It is \`\`a \` ${START}\`\`, then \`${END}\`.`,
    ],
  ];
  for (const [what, reply] of rows)
    it(what, () => {
      const { text, metadata } = splitChatOnly(reply);
      expect({ text, metadata }).toEqual({ text: reply, metadata: undefined });
    });
});

// It runs on the server's main thread, on each text of each agent. A linear pass
// over each of these texts takes a small part of the bound, and a quadratic one
// goes far over it. Only the best of three counts, so a busy machine does not
// fail it.
it("takes time in proportion to the length of the reply", () => {
  const N = 60_000;
  const rows: [string, string][] = [
    ["starts", START.repeat(N)],
    ["ends", END.repeat(N)],
    ["pairs", `${START}a${END}`.repeat(N)],
    ["starts, then ends", START.repeat(N) + END.repeat(N)],
    ["starts on their own lines", `${START}\n`.repeat(N)],
    ["blank lines round a pair", "\n".repeat(N) + `${START}a${END}`],
    ["blank lines, no line start", `a${"\n".repeat(N)}${START} `],
    ["spaces before a tag", `${" ".repeat(N)}a${" ".repeat(N)}${START}`],
    ["cut tags", "<chat-only".repeat(N) + START],
    ["code spans", `\`a\` ${START}`.repeat(N)],
    ["backticks with no end", "` \n\n".repeat(N) + START],
    ["fences with no end", "```a\n".repeat(N) + START],
    [
      "backtick runs of all lengths",
      Array.from({ length: 1_000 }, (_, i) => "`".repeat(i + 1)).join(" ") +
        START,
    ],
  ];
  for (const [what, reply] of rows) {
    let text = reply;
    let ms = Infinity;
    for (let n = 0; n < 3 && ms >= 1_000; n++) {
      const began = performance.now();
      ({ text } = splitChatOnly(reply));
      ms = Math.min(ms, performance.now() - began);
    }
    // The scan ran: a tag in no code is gone.
    expect({ what, shorter: text.length < reply.length }).toEqual({
      what,
      shorter: true,
    });
    expect({ what, fast: ms < 1_000 || ms }).toEqual({ what, fast: true });
  }
});
