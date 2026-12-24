// The policy change that lets the "Powered by Isomux" mark keep its style on a
// page with a Content-Security-Policy (task e48158dc). When a page gets the
// mark, and with which headers, is pinned in test-support/app-proxy.test.ts.
import { expect, it } from "bun:test";
import { injectAppMark } from "./app-mark.ts";

async function marked(policy: string | null) {
  const response = injectAppMark(
    new Response("<p>app</p>", {
      headers: {
        "Content-Type": "text/html",
        ...(policy === null ? {} : { "Content-Security-Policy": policy }),
      },
    }),
  );
  const style = /<style>([^<]*)<\/style>/.exec(await response.text())?.[1];
  if (style === undefined) throw new Error("the page has no mark");
  const digest = new Bun.CryptoHasher("sha256").update(style).digest("base64");
  return {
    policy: response.headers.get("Content-Security-Policy"),
    hash: `'sha256-${digest}'`,
  };
}

// Each policy as its directives in order, with the sources of each sorted:
// the order of sources has no meaning, the order of directives has.
function parsed(value: string | null) {
  return (value ?? "").split(",").map((policy) =>
    policy
      .split(";")
      .map((part) => part.trim().split(/\s+/))
      .filter(([name]) => name !== "")
      .map(([name, ...sources]) => [name.toLowerCase(), ...sources.sort()]),
  );
}

for (const [why, policy, expected] of [
  [
    "default-src governs",
    "default-src 'self'; img-src *;",
    "default-src 'self'; img-src *; style-src-elem 'self' HASH",
  ],
  [
    "style-src governs over default-src",
    "default-src 'none'; style-src 'self' https://fonts.example/A",
    "default-src 'none'; style-src 'self' https://fonts.example/A; style-src-elem 'self' https://fonts.example/A HASH",
  ],
  [
    "style-src-elem governs over style-src",
    "style-src 'none'; style-src-elem 'self'; default-src 'unsafe-inline'",
    "style-src 'none'; style-src-elem 'self' HASH; default-src 'unsafe-inline'",
  ],
  [
    "'none' cannot stand beside a source",
    "default-src 'none'",
    "default-src 'none'; style-src-elem HASH",
  ],
  [
    "'none' in style-src-elem itself",
    "style-src-elem 'NONE'",
    "style-src-elem HASH",
  ],
  ["an empty source list", "style-src", "style-src; style-src-elem HASH"],
  [
    "a nonce switches 'unsafe-inline' off",
    "style-src 'unsafe-inline' 'nonce-aBc'",
    "style-src 'unsafe-inline' 'nonce-aBc'; style-src-elem 'unsafe-inline' 'nonce-aBc' HASH",
  ],
  [
    "a hash switches 'unsafe-inline' off",
    "style-src 'unsafe-inline' 'sha384-aBc'",
    "style-src 'unsafe-inline' 'sha384-aBc'; style-src-elem 'unsafe-inline' 'sha384-aBc' HASH",
  ],
  [
    "only the first of a repeated directive counts",
    "style-src 'self'; style-src 'unsafe-inline'",
    "style-src 'self'; style-src 'unsafe-inline'; style-src-elem 'self' HASH",
  ],
  [
    "each policy on its own",
    "Default-Src 'self', style-src 'unsafe-inline', style-src-elem a.example",
    "default-src 'self'; style-src-elem 'self' HASH, style-src 'unsafe-inline', style-src-elem a.example HASH",
  ],
] as const)
  it(`allows the mark's style: ${why}`, async () => {
    const result = await marked(policy);
    expect(parsed(result.policy)).toEqual(
      parsed(expected.replaceAll("HASH", result.hash)),
    );
  });

// A hash beside 'unsafe-inline' would switch it off for the app's own styles.
for (const policy of [
  null,
  "script-src 'self'; img-src *",
  "style-src 'self' 'unsafe-inline'; default-src 'none'",
  "default-src 'self' 'unsafe-inline'",
  "STYLE-SRC 'Unsafe-Inline'",
  "style-src 'none'; style-src-elem 'unsafe-inline'",
])
  it(`keeps a policy that allows the style as it is: ${policy}`, async () => {
    expect((await marked(policy)).policy).toBe(policy);
  });
