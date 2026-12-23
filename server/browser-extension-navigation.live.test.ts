// Agents' goto through the extension in a real Chrome.

import { test, expect } from "bun:test";
import {
  expectations,
  html,
  withOfferedTab,
  type Timed,
} from "./test-support/offered-tab";
import { exclusiveTestPort } from "./test-support/test-port.ts";

const DEADLINE_MS = 5000;

// Task 806eadc5: human pace for agent input. Each request the site gets,
// with the headers that tell a link click from a typed URL.
type Hit = {
  origin: string;
  path: string;
  site: string | null;
  user: string | null;
  referer: string | null;
  at: number;
};
function hitLog() {
  const hits: Hit[] = [];
  const record = (url: URL, req: Request) =>
    hits.push({
      origin: url.origin,
      path: url.pathname,
      site: req.headers.get("sec-fetch-site"),
      user: req.headers.get("sec-fetch-user"),
      referer: req.headers.get("referer"),
      at: performance.now(),
    });
  // The last request for this page; the test fails when there is none.
  const last = (origin: string, path: string) => {
    const hit = hits.findLast((h) => h.origin === origin && h.path === path);
    expect(hit, `a request for ${origin}${path}`).toBeDefined();
    return hit!;
  };
  return { hits, record, last };
}
// The same server under a second origin: localhost is another site than
// 127.0.0.1.
const otherOrigin = (origin: string) =>
  origin.replace("//127.0.0.1:", "//localhost:");

test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1")(
  "a goto on the same site reaches the site as a link click does, and one that commits no page ends as a goto to another site does",
  async () => {
    const log = hitLog();
    // A port with nothing listening on it, which no other process can take.
    const deadPort = exclusiveTestPort();
    await withOfferedTab(
      async (url, req) => {
        log.record(url, req);
        if (url.pathname === "/download")
          return new Response("x", {
            headers: {
              "Content-Type": "application/octet-stream",
              "Content-Disposition": 'attachment; filename="x.bin"',
            },
          });
        if (url.pathname === "/empty")
          return new Response(null, { status: 204 });
        // A redirect to a page that takes a while to answer.
        if (url.pathname === "/hop")
          return new Response(null, {
            status: 302,
            headers: { Location: "/late" },
          });
        if (url.pathname === "/late") await Bun.sleep(1500);
        if (url.pathname === "/gone")
          return new Response(null, {
            status: 302,
            headers: { Location: `http://127.0.0.1:${deadPort}/` },
          });
        // A single-page app: the page routes /spa/route itself.
        if (url.pathname === "/spa")
          return html(`<!doctype html><title>Shell</title><script>
navigation.addEventListener("navigate", (event) => {
  if (event.canIntercept && new URL(event.destination.url).pathname === "/spa/route")
    event.intercept({ handler: async () => { document.title = "Routed"; } });
});</script>`);
        return html(
          `<!doctype html><title>Page ${url.pathname}</title><p>${url.pathname}</p>`,
        );
      },
      async ({ origin, act, setupPage }) => {
        const { ok } = expectations(act);
        const other = otherOrigin(origin);
        // A download is refused, so no file lands outside the test folder.
        const admin = await setupPage
          .context()
          .browser()!
          .newBrowserCDPSession();
        await admin.send("Browser.setDownloadBehavior", { behavior: "deny" });

        // Same origin: the headers of a link click on the current page.
        expect(ok(await act({ action: "goto", url: `${origin}/a` })).url).toBe(
          `${origin}/a`,
        );
        const same = log.last(origin, "/a");
        // Another origin: the headers of a goto, as before.
        ok(await act({ action: "goto", url: `${other}/a` }));
        const cross = log.last(other, "/a");
        console.log("Goto headers:", JSON.stringify({ same, cross }));
        expect({ site: same.site, referer: same.referer }).toEqual({
          site: "same-origin",
          referer: `${origin}/`,
        });
        expect({ site: cross.site, referer: cross.referer }).toEqual({
          site: "cross-site",
          referer: null,
        });

        // A reply that commits no page ends the same-site goto as fast as
        // the goto to another site, with the same result.
        for (const path of ["/download", "/empty", "/gone"]) {
          ok(await act({ action: "goto", url: `${origin}/` }));
          const inPage = await act({ action: "goto", url: `${origin}${path}` });
          // The same-site goto ran in the page.
          expect(log.last(origin, path).site).toBe("same-origin");
          // No wait between the gotos (task 6bc36bc6).
          ok(await act({ action: "goto", url: `${origin}/` }));
          const elsewhere = await act({
            action: "goto",
            url: `${other}${path}`,
          });
          console.log(
            "No commit:",
            JSON.stringify({ path, inPage, elsewhere }),
          );
          const outcome = ({ result }: Timed) =>
            result.ok
              ? { ok: true, url: result.url.replace(other, origin) }
              : { ok: false, code: result.code, error: result.error };
          expect(outcome(inPage)).toEqual(outcome(elsewhere));
          // The enabling condition of the goto at once that follows: the
          // load failed with a network error, so Chrome commits its error
          // page.
          if (path === "/gone")
            expect(outcome(elsewhere)).toMatchObject({
              ok: false,
              error: expect.stringContaining("net::ERR_CONNECTION_REFUSED"),
            });
          expect(elsewhere.elapsed).toBeLessThan(DEADLINE_MS / 2);
          expect(inPage.elapsed).toBeLessThan(elsewhere.elapsed + 500);
        }

        // A redirect hop is no ending: the goto waits for the page it leads
        // to.
        ok(await act({ action: "goto", url: `${origin}/` }));
        const hopped = await act({ action: "goto", url: `${origin}/hop` });
        expect(log.last(origin, "/hop").site).toBe("same-origin");
        expect(ok(hopped).url).toBe(`${origin}/late`);

        // A page that routes the URL itself still ends the goto.
        ok(await act({ action: "goto", url: `${origin}/spa` }));
        const routed = await act({
          action: "goto",
          url: `${origin}/spa/route`,
        });
        expect(ok(routed).url).toBe(`${origin}/spa/route`);
        expect(routed.elapsed).toBeLessThan(DEADLINE_MS / 2);
      },
      DEADLINE_MS,
      undefined,
      undefined,
      { gapMs: () => 0 },
    );
  },
  60_000,
);

// Task 6bc36bc6: Chrome commits its error page for a load that failed with
// a network error after Page.navigate answers. A goto sent at once met that
// commit and failed as interrupted, or took the error page for its own load.
test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1")(
  "a goto sent at once after a goto that failed with a network error loads",
  async () => {
    // A port with nothing listening on it, which no other process can take.
    const deadPort = exclusiveTestPort();
    await withOfferedTab(
      (url) =>
        url.pathname === "/gone"
          ? new Response(null, {
              status: 302,
              headers: { Location: `http://127.0.0.1:${deadPort}/` },
            })
          : html(`<!doctype html><title>Page ${url.pathname}</title>`),
      async ({ origin, act }) => {
        const { ok } = expectations(act);
        const other = otherOrigin(origin);
        const refused = {
          ok: false,
          error: expect.stringContaining("net::ERR_CONNECTION_REFUSED"),
        };
        // From one site, the failed goto to another site runs through
        // page.goto; from its own site, it runs in the page. Each is
        // followed at once by a goto to the other site.
        for (const [start, failing, next] of [
          [origin, other, origin],
          [origin, origin, other],
        ]) {
          ok(await act({ action: "goto", url: `${start}/` }));
          const failed = await act({ action: "goto", url: `${failing}/gone` });
          const loaded = await act({ action: "goto", url: `${next}/a` });
          console.log(
            "Goto at once:",
            JSON.stringify({ start, failing, next, failed, loaded }),
          );
          expect(failed.result).toMatchObject(refused);
          expect(ok(loaded).url).toBe(`${next}/a`);
        }
      },
      DEADLINE_MS,
      undefined,
      undefined,
      { gapMs: () => 0 },
    );
  },
  60_000,
);

const PACE_DEADLINE_MS = 4000;
const SLOW_PAGE_MS = 2500;

test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1")(
  "a goto on the site of the last page load waits 2 to 5 s after that load, outside the action deadline",
  async () => {
    const log = hitLog();
    await withOfferedTab(
      async (url, req) => {
        log.record(url, req);
        if (url.pathname === "/empty")
          return new Response(null, { status: 204 });
        if (url.pathname === "/slow") await Bun.sleep(SLOW_PAGE_MS);
        return html(
          `<!doctype html><title>Page ${url.pathname}</title><a id="next" href="/p4">Next</a>`,
        );
      },
      async ({ origin, act }) => {
        const { ok } = expectations(act);
        const other = otherOrigin(origin);
        // The first goto of the agent waits for nothing.
        let started = performance.now();
        ok(await act({ action: "goto", url: `${origin}/p1` }));
        expect(log.last(origin, "/p1").at - started).toBeLessThan(1500);
        // The next goto on the same site waits after the first load.
        ok(await act({ action: "goto", url: `${origin}/p2` }));
        const gap = log.last(origin, "/p2").at - log.last(origin, "/p1").at;
        expect(gap).toBeGreaterThanOrEqual(2000);
        expect(gap).toBeLessThan(6000);
        // Another site: no wait.
        started = performance.now();
        ok(await act({ action: "goto", url: `${other}/p3` }));
        expect(log.last(other, "/p3").at - started).toBeLessThan(1500);
        // A click that loads a page counts as a load.
        expect(ok(await act({ action: "click", selector: "#next" })).url).toBe(
          `${other}/p4`,
        );
        ok(await act({ action: "goto", url: `${other}/p5` }));
        expect(
          log.last(other, "/p5").at - log.last(other, "/p4").at,
        ).toBeGreaterThanOrEqual(2000);
        // A goto whose request reached the site counts, also with no page.
        await act({ action: "goto", url: `${other}/empty` });
        ok(await act({ action: "goto", url: `${other}/p6` }));
        expect(
          log.last(other, "/p6").at - log.last(other, "/empty").at,
        ).toBeGreaterThanOrEqual(2000);
        // The wait is not taken from the deadline: a load that needs most of
        // the deadline still ends in time.
        ok(await act({ action: "goto", url: `${other}/slow` }));
        expect(
          log.last(other, "/slow").at - log.last(other, "/p6").at,
        ).toBeGreaterThanOrEqual(2000);
      },
      PACE_DEADLINE_MS,
    );
  },
  90_000,
);
