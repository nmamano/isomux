// Task 2d5e9bc6: the download action in real Chrome with the built
// extension, through the agent's path (ExtensionBrowserSessions.run). Chrome
// detaches its debugger when a tab loads a PDF, so the popup cases cover the
// extension's setup retry and its recovery of an adopted popup.
//
// systemd-run --user --scope -p MemoryMax=2G timeout 300s xvfb-run -a env ISOMUX_TEST_BROWSER_EXTENSION=1 bun test server/browser-extension-download.live.test.ts
import {
  launchRawExtensionChrome,
  storeExtensionPairing,
} from "./test-support/raw-extension-chrome";
import { openExtensionActionPopup } from "./test-support/extension-action-popup";
import { test, expect, beforeAll, afterAll } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildBrowserExtension } from "../scripts/build-browser-extension";
import { browserExtensionFixture } from "./test-support/browser-extension-fixture";
import type { BrowserResult } from "./browser-actions";
import { BROWSER_UPLOAD_CHUNK_BYTES } from "./browser-upload";

const live = process.env.ISOMUX_TEST_BROWSER_EXTENSION === "1";

async function startChrome() {
  const dir = mkdtempSync(join(tmpdir(), "isomux-download-"));
  const fixture = browserExtensionFixture();
  let raw: Awaited<ReturnType<typeof launchRawExtensionChrome>> | undefined;
  try {
    await buildBrowserExtension(join(dir, "extension"));
    raw = await launchRawExtensionChrome(dir);
    const setup = raw.browser.contexts()[0];
    const admin = await raw.browser.newBrowserCDPSession();
    const { id } = await admin.send("Extensions.loadUnpacked", {
      path: join(dir, "extension"),
    });
    const extensionPage = await setup.newPage();
    await extensionPage.goto("chrome-extension://" + id + "/connection.html");
    await storeExtensionPairing(extensionPage, {
      url: fixture.extensionURL,
      credential: fixture.credential,
      nonce: crypto.randomUUID(),
    });
    const deadline = Date.now() + 5000;
    while (!fixture.bridge.connections("fixture-member")[0]) {
      if (Date.now() >= deadline)
        throw new Error("Fixture connection did not settle");
      await Bun.sleep(20);
    }
    return {
      setup,
      admin,
      id,
      fixture,
      downloads: join(dir, "downloads"),
      dir,
      close: async () => {
        await raw!.close();
        fixture.stop();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await raw?.close();
    fixture.stop();
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

let chrome: Awaited<ReturnType<typeof startChrome>>;
beforeAll(async () => {
  if (live) chrome = await startChrome();
}, 30_000);
afterAll(async () => {
  await chrome?.close();
});

// A PDF of more than one chunk with every byte value in its body, so a text
// decode or a lost chunk changes the hash.
const PDF = (() => {
  const head = Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1");
  const body = Buffer.alloc(BROWSER_UPLOAD_CHUNK_BYTES + 777_777);
  for (let i = 0; i < body.length; i++) body[i] = (i * 151 + (i >> 11)) % 256;
  const tail = Buffer.from(
    "\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  );
  return Buffer.concat([head, body, tail]);
})();
const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

// The PDF needs the cookie the site's page set: the page's fetch must carry
// the member's cookies.
function site(url: URL, cookie: string | null): Response {
  const html = (body: string) =>
    new Response(body, {
      headers: {
        "Content-Type": "text/html",
        "Set-Cookie": "member=signed-in; Path=/; SameSite=Lax",
      },
    });
  if (url.pathname === "/doc.pdf")
    return cookie?.includes("member=signed-in")
      ? new Response(PDF, { headers: { "Content-Type": "application/pdf" } })
      : new Response("sign in first", { status: 403 });
  if (url.pathname === "/gone.pdf")
    return new Response("gone", { status: 404 });
  if (url.pathname === "/page")
    return html(
      `<title>Popup page</title><button id="go" onclick="location.href='/doc.pdf'">PDF</button>`,
    );
  return html(
    `<title>Main</title><a id="link" href="/doc.pdf">PDF</a>` +
      `<button id="pdf-popup" onclick="window.open('/doc.pdf','pdf','popup,width=500,height=500')">PDF popup</button>` +
      `<button id="html-popup" onclick="window.open('/page','page','popup,width=500,height=500')">Page popup</button>`,
  );
}

async function withOfferedTab(
  run: (h: {
    act: (body: Record<string, unknown>) => Promise<BrowserResult>;
    grant: () => string | undefined;
    // Waits until the agent's actions land on a page at this path.
    leafAt: (path: string) => Promise<BrowserResult>;
    out: string;
  }) => Promise<void>,
) {
  const { setup, admin, id, fixture } = chrome;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => site(new URL(req.url), req.headers.get("cookie")),
  });
  const connection = fixture.bridge.connections("fixture-member")[0];
  const out = mkdtempSync(join(chrome.dir, "out-"));
  const sessions = fixture.sessions(5000);
  const offered = await setup.newPage();
  try {
    await offered.goto(server.url.href);
    await offered.bringToFront();
    const cdp = await setup.newCDPSession(offered);
    const target = (await cdp.send("Target.getTargetInfo")).targetInfo.targetId;
    await cdp.detach();
    const popup = await openExtensionActionPopup(admin, id, target, setup);
    await popup.waitFor('!document.querySelector("#allow").disabled');
    try {
      await popup.click("#allow");
      const deadline = Date.now() + 3000;
      while (!connection.offered("fixture-agent") && Date.now() < deadline)
        await Bun.sleep(20);
      expect(connection.offered("fixture-agent")).toBeDefined();
    } finally {
      await popup.close();
    }
    await connection.drain(connection.offered("fixture-agent")!);
    const act = async (body: Record<string, unknown>) => {
      const started = performance.now();
      const result = await sessions.run("fixture-agent", body);
      console.log(
        "Action:",
        JSON.stringify({
          action: body.action,
          ok: result.ok,
          code: result.ok ? undefined : result.code,
          url: result.ok ? result.url : undefined,
          elapsed: Math.round(performance.now() - started),
        }),
      );
      return result;
    };
    await run({
      act,
      grant: () => connection.offered("fixture-agent"),
      out,
      leafAt: async (path) => {
        const deadline = Date.now() + 8000;
        let last: BrowserResult | undefined;
        while (Date.now() < deadline) {
          last = await act({ action: "screenshot" });
          if (last.ok && new URL(last.url).pathname === path) return last;
          await Bun.sleep(200);
        }
        return last!;
      },
    });
  } finally {
    sessions.stop();
    for (const page of setup.pages())
      if (page !== offered && !page.url().startsWith("chrome-extension://"))
        await page.close().catch(() => {});
    await offered.close();
    void server.stop(true);
  }
}

const saved = (path: string) => sha256(readFileSync(path));

test.skipIf(!live)(
  "a download by url saves the PDF the page links with the member's cookies, byte for byte; a failed response leaves no file",
  async () => {
    await withOfferedTab(async ({ act, out }) => {
      const path = join(out, "linked.pdf");
      expect(
        await act({ action: "download", path, url: "/doc.pdf" }),
      ).toMatchObject({
        ok: true,
        downloaded: { path, size: PDF.length, mimeType: "application/pdf" },
      });
      expect(saved(path)).toBe(sha256(PDF));
      const gone = join(out, "gone.pdf");
      expect(
        await act({ action: "download", path: gone, url: "/gone.pdf" }),
      ).toMatchObject({ ok: false, code: "action_failed" });
      expect(existsSync(gone)).toBe(false);
      expect(readdirSync(out)).toEqual(["linked.pdf"]);
    });
  },
  60_000,
);

test.skipIf(!live)(
  "a popup the page opens on a PDF stays the agent's, and a download with no url saves the PDF it shows",
  async () => {
    await withOfferedTab(async ({ act, out, grant, leafAt }) => {
      const original = grant();
      // When the popup's PDF detaches it after the extension published it,
      // the recovery can cut the click's answer: its outcome is unknown.
      const click = await act({ action: "click", selector: "#pdf-popup" });
      if (!click.ok) expect(click.code).toBe("action_failed");
      expect(await leafAt("/doc.pdf")).toMatchObject({ ok: true });
      expect(grant()).toBe(original);
      const path = join(out, "popup.pdf");
      expect(await act({ action: "download", path })).toMatchObject({
        ok: true,
        downloaded: { path, size: PDF.length, mimeType: "application/pdf" },
      });
      expect(saved(path)).toBe(sha256(PDF));
      expect(grant()).toBe(original);
    });
  },
  60_000,
);

test.skipIf(!live)(
  "a popup the agent already has that then loads a PDF stays the agent's, and a download with no url saves it",
  async () => {
    await withOfferedTab(async ({ act, out, grant, leafAt }) => {
      const original = grant();
      expect(
        await act({ action: "click", selector: "#html-popup" }),
      ).toMatchObject({ ok: true });
      expect(await leafAt("/page")).toMatchObject({ ok: true });
      // The click may report the detach the PDF causes.
      const click = await act({ action: "click", selector: "#go" });
      if (!click.ok) expect(click.code).toBe("action_failed");
      expect(await leafAt("/doc.pdf")).toMatchObject({ ok: true });
      const path = join(out, "later.pdf");
      expect(await act({ action: "download", path })).toMatchObject({
        ok: true,
        downloaded: { path, size: PDF.length, mimeType: "application/pdf" },
      });
      expect(saved(path)).toBe(sha256(PDF));
      expect(grant()).toBe(original);
    });
  },
  60_000,
);
