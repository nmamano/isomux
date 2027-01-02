import { describe, expect, it } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { RESERVED_APP_NAMES } from "./app-registry.ts";
import { ALL_ROUTES } from "./routes/table.ts";

// The eligibility branches (live app, deleted app, reserved name, port-only
// office) are proved through the request pipeline in
// test-support/app-short-url-routes.test.ts.
describe("app short URL eligibility", () => {
  it("reserves every routable top-level office name, including UI paths and built assets", () => {
    const paths = ALL_ROUTES.map((route) => route.path);
    // Paths outside the route table: what the dispatchers compare, what the UI
    // reads from the address bar, and what a notification links to. The
    // transpiler drops comments and types, so only code remains; a new path in
    // any of these files fails this test until registration also reserves its
    // name.
    // Add a file here when it declares paths outside the route table.
    const scanned = new Map<string, string[]>();
    for (const file of [
      "office-front-door.ts",
      "auth-middleware.ts",
      "app-auth.ts",
      "tls-ask.ts",
      "browser-extension-session.ts",
      "browser-extension-failures.ts",
      "browser-extension-goto.ts",
      "browser-extension-fill.ts",
      "../ui/routes.ts",
      // The office page list: a page name missing from the reserved set would
      // be a not-found page for every member (task 38f33af3).
      "../shared/office-links.ts",
      // The links a notification carries, and the chat addresses they open
      // (task d521c86b).
      "web-push-delivery.ts",
      "ask-rings.ts",
      "page-items.ts",
      "../ui/human-chat.ts",
      "../ui/App.tsx",
    ]) {
      const js = new Bun.Transpiler({
        loader: file.endsWith(".tsx") ? "tsx" : "ts",
      }).transformSync(readFileSync(new URL(file, import.meta.url), "utf8"));
      scanned.set(file, [
        // A whole string.
        ...[...js.matchAll(/(["'`])(\/[^"'`$\\\n]*)\1/g)].map((m) => m[2]),
        // A template with a full first part: `/chats/${id}`.
        ...[...js.matchAll(/`(\/[^"'`$\\\n/]+\/)[^`$]*\$\{/g)].map((m) => m[1]),
        // A regular expression on a path: /^\/chats\/([^/]+)$/.
        ...[...js.matchAll(/\/\^\\(\/[a-z0-9-]+)(?=\\\/|\$|\/)/g)].map(
          (m) => m[1],
        ),
      ]);
    }
    // Each form of the scan finds something. The names are in no route table
    // entry.
    const segmentsIn = (file: string) =>
      scanned.get(file)!.map((path) => path.split("/")[1]);
    expect(segmentsIn("office-front-door.ts")).toContain("backup");
    expect(segmentsIn("../ui/routes.ts")).toContain("inbox");
    expect(segmentsIn("web-push-delivery.ts")).toContain("chats");
    expect(segmentsIn("../ui/human-chat.ts")).toContain("chats");
    paths.push(...[...scanned.values()].flat());
    const assets = readdirSync(new URL("../ui/dist/", import.meta.url));
    expect(assets.length).toBeGreaterThan(0);
    paths.push(...assets.map((name) => `/${name}`));
    const names = new Set(
      paths
        .map((path) => path.split("/")[1])
        .filter((name) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(name)),
    );
    for (const name of names)
      expect(RESERVED_APP_NAMES.has(name), `office path /${name}`).toBe(true);
  });
});
