// isomux.com/app/signed-in: the part after # holds the answer of a company
// sign-in. No analytics, no other file and no link may get to see it.

import { expect, it } from "bun:test";
import { join } from "node:path";
import { resourceLoads } from "./csp-loads.ts";

const PAGE = Bun.file(join(import.meta.dir, "../site/app/signed-in.html"));

it("the page of a company sign-in forgets the answer, and gives it to nobody", async () => {
  const html = await PAGE.text();
  const scripts: string[] = [];
  const links: string[] = [];
  new HTMLRewriter()
    .on("script", {
      element: () => void scripts.push(""),
      text: ({ text }) => void (scripts[scripts.length - 1] += text),
    })
    .on("a, area, form, meta[http-equiv]", {
      element: ({ tagName }) => void links.push(tagName),
    })
    .transform(html);
  expect(await resourceLoads("html", html)).toEqual([]);
  expect(links).toEqual([]);

  let shown = "/app/signed-in?a=1#office=o&answer=code%3Dsecret";
  expect(scripts).toHaveLength(1);
  new Function("history", "location", scripts[0])(
    {
      replaceState: (_state: unknown, _title: string, to: string) =>
        (shown = to),
    },
    new URL(shown, "https://isomux.com"),
  );
  expect(shown).toBe("/app/signed-in");
});
