// Can the oldest browsers that we support (docs/how-it-works.md) read the scripts
// of a built page? A browser that does not know one part of a file, a regular
// expression's too, refuses the whole file, and the page stays empty.
// Only scripts, and only how they are written: a newer function or a newer part of
// CSS does not show here.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "acorn";

/** What all of those browsers know: JavaScript as of ES2022. */
export const PAGE_ECMA_VERSION = 2022;

/** The scripts that stand in a page itself: no data, such as JSON or an import map. */
function scriptsIn(html: string): string[] {
  const scripts: string[] = [];
  let open = false;
  new HTMLRewriter()
    .on("script", {
      element(script) {
        const type = script.getAttribute("type") ?? "";
        open =
          !script.hasAttribute("src") &&
          /^(|module|(text|application)\/javascript)$/i.test(type);
        if (open) scripts.push("");
      },
      // One script's text can come in pieces.
      text(piece) {
        if (open) scripts[scripts.length - 1] += piece.text;
      },
    })
    .transform(html);
  return scripts;
}

/** One line, "<file>: <why>", for each script under `dir` that they cannot read: .js and
 * .mjs files, and the scripts inside .html files. Throws when there is no script at all. */
export function unreadableScripts(dir: string): string[] {
  const found: string[] = [];
  let scripts = 0;
  for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    const kind = /\.(m?js|html)$/.exec(file)?.[1];
    if (!kind) continue;
    const text = readFileSync(join(dir, file), "utf8");
    for (const script of kind === "html" ? scriptsIn(text) : [text]) {
      scripts++;
      try {
        parse(script, {
          ecmaVersion: PAGE_ECMA_VERSION,
          sourceType: "module",
        });
      } catch (error) {
        // The message of a pattern holds the whole pattern.
        const why = error instanceof Error ? error.message : String(error);
        found.push(
          `${file}: ${why.length > 300 ? `${why.slice(0, 200)} … ${why.slice(-60)}` : why}`,
        );
      }
    }
  }
  if (scripts === 0) throw new Error(`no script in ${dir}`);
  return found;
}

/** Ends a build whose page an old browser cannot read. */
export function checkPageSyntax(dir: string): void {
  const found = unreadableScripts(dir);
  if (found.length > 0)
    throw new Error(
      `an older browser cannot read these files:\n${found.join("\n")}`,
    );
}
