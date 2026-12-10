// A Markdown code block in chat (task 41c8491e): <pre><code class="hljs ...">
// with the language from the first word of the info string, the source shown
// as text (never as markup), and the copy-button wrapper, which finds a
// block by its "hljs" class.
import { describe, expect, it } from "bun:test";
import { decodeHTML } from "entities";
import { translatorFor } from "../../shared/i18n/translate.ts";
import { renderMarkdown } from "./Markdown.tsx";

const EN = translatorFor("en");

type Block = { className: string; body: string; text: string };

// The code blocks of the rendered HTML, each with its class attribute as
// the browser reads it and the text the block shows.
function blocks(source: string): Block[] {
  const html = renderMarkdown(EN, source);
  return [
    ...html.matchAll(
      /<div class="code-block-wrapper"><button [^>]*>[\s\S]*?<\/button><pre><code class="([^"]*)">([\s\S]*?)<\/code><\/pre><\/div>/g,
    ),
  ].map((m) => ({
    className: decodeHTML(m[1]),
    body: m[2],
    text: decodeHTML(m[2].replace(/<[^>]*>/g, "")).replace(/\n$/, ""),
  }));
}

describe("renderMarkdown code blocks", () => {
  it.each([
    ["a known language", "```ts\nconst a = 1;\n```", "hljs language-ts"],
    ["no language", "```\nplain words\n```", "hljs"],
    [
      "extra words after the language",
      "```ts title=x\nlet b\n```",
      "hljs language-ts",
    ],
    ["an unknown language", "```nosuch\nx < y\n```", "hljs language-nosuch"],
    ["an indented block", "    indented line\n", "hljs"],
  ])("wraps a block with %s, class from the info string", (_n, src, cls) => {
    const found = blocks(src);
    expect(found).toHaveLength(1);
    expect(found[0].className).toBe(cls);
  });

  it("highlights a known language", () => {
    const [block] = blocks("```ts\nconst a = 1;\n```");
    expect(block.text).toBe("const a = 1;");
    expect(block.body).toMatch(/<span class="hljs-keyword">const<\/span>/);
  });

  it.each([
    ["a known language", "html"],
    ["no language", ""],
    ["an unknown language", "nosuch"],
  ])("shows markup in a block with %s as text", (_n, lang) => {
    const code = "<img src=x onerror=alert(1)> <b>bold</b> &amp; \"q\" 's'";
    const [block] = blocks("```" + lang + "\n" + code + "\n```");
    expect(block.text).toBe(code);
    expect(block.body).not.toMatch(/<(img|b)[\s>]/);
  });

  it("keeps a quote in the info string inside the class attribute", () => {
    const [block] = blocks('```a"onmouseover=x\nq\n```');
    expect(block.className).toBe('hljs language-a"onmouseover=x');
    expect(block.text).toBe("q");
  });
});
