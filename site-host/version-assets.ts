// Gives each script, style, picture and clip a page names a new URL when its
// content changes: src="/x.js" becomes src="/x.js?v=<assetVersion>" in every
// .html of the site, so a browser never shows an old picture in a new page.
// scripts/site-image-tests.ts runs it after the site build, for the image and,
// on a copy, in CI; the site host caches a matching ?v= as immutable. It
// rewrites the tracked pages in place, so a local build serves the plain names.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { assetVersion } from "./server.ts";

// A script's src, a stylesheet's href, or a picture or clip in double quotes
// anywhere but in an href (src, srcset, a data- attribute, an inline script),
// that names a path of the site, with no query or fragment of its own (a
// versioned reference has one). An address that a script puts together from
// parts is not found: write it in full.
const REFERENCE =
  /(?<=\s)(?:src="(\/(?!\/)[^"?#]+\.js)"|href="(\/(?!\/)[^"?#]+\.css)")|(?<!href=)"(\/(?!\/)[^"?#\s]+\.(?:webp|png|jpe?g|gif|svg|mp4))"/g;

/** Adds the versions of siteDir's files to a page; returns it and their count. */
export function pageVersioner(
  siteDir: string,
): (html: string) => Promise<{ html: string; count: number }> {
  const root = resolve(siteDir);
  const versions = new Map<string, string | null>();
  async function version(path: string): Promise<string | null> {
    if (!versions.has(path)) {
      const file = resolve(root, `.${path}`);
      versions.set(
        path,
        file.startsWith(root + sep)
          ? await readFile(file).then(assetVersion, () => null)
          : null,
      );
    }
    return versions.get(path)!;
  }

  return async (html) => {
    let count = 0;
    const parts: string[] = [];
    let last = 0;
    for (const match of html.matchAll(REFERENCE)) {
      const path = match[1] ?? match[2] ?? match[3];
      const v = await version(path);
      if (v === null) continue;
      // The closing quote is the match's last character.
      const end = match.index + match[0].length - 1;
      parts.push(html.slice(last, end), `?v=${v}`);
      last = end;
      count++;
    }
    return { html: parts.join("") + html.slice(last), count };
  };
}

/**
 * Rewrites the references of every .html file under siteDir. Returns the count
 * of references it rewrote.
 */
export async function versionAssets(siteDir: string): Promise<number> {
  const root = resolve(siteDir);
  const versioned = pageVersioner(root);
  let total = 0;
  const entries = await readdir(root, { recursive: true });
  for (const entry of entries.filter((name) => name.endsWith(".html"))) {
    const page = join(root, entry);
    const { html, count } = await versioned(await readFile(page, "utf8"));
    if (count > 0) await writeFile(page, html);
    total += count;
  }
  return total;
}

// `bun site-host/version-assets.ts <siteDir>`. The site always links scripts
// and styles, so a run that rewrites none means this rewrite is broken.
if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: bun site-host/version-assets.ts <siteDir>");
    process.exit(2);
  }
  const count = await versionAssets(dir);
  if (count === 0) {
    console.error(`version-assets: no reference in ${dir}`);
    process.exit(1);
  }
  console.log(`version-assets: ${count} references versioned in ${dir}`);
}
