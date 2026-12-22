// Isolated live harness: one tab of a raw extension Chrome, offered to
// fixture-agent through the real extension.
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import type { Page } from "playwright-core";
import { buildBrowserExtension } from "../../scripts/build-browser-extension";
import type { Fields } from "../../shared/browser-extension-protocol";
import type { BrowserResult } from "../browser-actions";
import type {
  BrowserPace,
  ExtensionBrowserSessions,
} from "../browser-extension-session";
import {
  browserExtensionFixture,
  type PasswordLimits,
} from "./browser-extension-fixture";
import { openExtensionActionPopup } from "./extension-action-popup";
import {
  launchRawExtensionChrome,
  storeExtensionPairing,
} from "./raw-extension-chrome";

export type Site = (url: URL, req: Request) => Response | Promise<Response>;
// Offers one tab of a raw extension Chrome to fixture-agent and drives it
// through the office action contract only.
export async function withOfferedTab(
  site: Site,
  run: (h: {
    origin: string;
    dir: string;
    act: (body: Record<string, unknown>) => Promise<Timed>;
    setupPage: Page;
    closeSetup: () => Promise<void>;
    stopClient: () => void;
    retireClient: () => void;
  }) => Promise<void>,
  deadlineMs = 5000,
  // Runs on the open popup before the member turns on control.
  beforeOffer?: (h: {
    page: Page;
    popup: Awaited<ReturnType<typeof openExtensionActionPopup>>;
  }) => Promise<void>,
  // The site path of a page that Chrome prerenders and then activates in
  // the offered tab, as the omnibox or a speculation rule does. No CDP
  // client is attached to the tab until after the activation: an attached
  // one turns prerendering off.
  prerendered?: { start: string; activated: string },
  // The agent's pace; the production defaults when left out.
  pace?: BrowserPace,
  // The time limits of a password read; the production ones when left out.
  passwordLimits?: PasswordLimits,
) {
  const dir = mkdtempSync(join(tmpdir(), "isomux-interactions-"));
  const fixture = browserExtensionFixture();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => site(new URL(req.url), req),
  });
  console.log("Isolated interaction fixture", {
    profile: join(dir, "profile"),
    site: server.url.origin,
    extension: fixture.origin,
  });
  let raw: Awaited<ReturnType<typeof launchRawExtensionChrome>> | undefined;
  let sessions: ExtensionBrowserSessions | undefined;
  try {
    await buildBrowserExtension(join(dir, "extension"));
    raw = await launchRawExtensionChrome(dir);
    let setup = raw.browser.contexts()[0];
    let admin = await raw.browser.newBrowserCDPSession();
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
    let offered: Page;
    let target: string;
    if (prerendered) {
      await raw.browser.close();
      target = await prerenderedTab(
        raw.endpoint,
        server.url.origin + prerendered.start,
        server.url.origin + prerendered.activated,
      );
      const browser = await raw.reconnect();
      setup = browser.contexts()[0];
      admin = await browser.newBrowserCDPSession();
      await admin.send("Target.activateTarget", { targetId: target });
      // Playwright's own client cannot read this page either (#41397).
      offered = setup.pages().find((p) => !p.url().startsWith("chrome"))!;
    } else {
      offered = await setup.newPage();
      await offered.goto(server.url.href);
      await offered.bringToFront();
      const offeredCDP = await setup.newCDPSession(offered);
      target = (await offeredCDP.send("Target.getTargetInfo")).targetInfo
        .targetId;
      await offeredCDP.detach();
    }
    const popup = await openExtensionActionPopup(admin, id, target, setup);
    await popup.waitFor('!document.querySelector("#allow").disabled');
    await beforeOffer?.({ page: offered, popup });
    await popup.offer(join(dir, "offer-failed.png"));
    await popup.close();
    const connection = fixture.bridge.connections("fixture-member")[0];
    await connection.drain(connection.offered("fixture-agent")!);
    const owned = fixture.sessions(deadlineMs, pace, passwordLimits);
    sessions = owned;
    const setupBrowser = raw.browser;
    await run({
      origin: server.url.origin,
      dir,
      setupPage: offered,
      // The setup client is a second CDP client on the offered page.
      closeSetup: () => setupBrowser.close(),
      // Ends the agent's CDP client; the grant stays, as at a session end.
      stopClient: () => owned.stop(),
      // Ends it as the office ends a stuck client: the browser's password
      // memory stays.
      retireClient: () =>
        connection.retireClient(connection.offered("fixture-agent")!, "test"),
      act: async (body) => {
        const started = performance.now();
        const result = await owned.run("fixture-agent", body);
        const elapsed = Math.round(performance.now() - started);
        console.log(
          "Action:",
          JSON.stringify({
            action: body.action,
            ok: result.ok,
            code: result.ok ? undefined : result.code,
            elapsed,
          }),
        );
        return { result, elapsed };
      },
    });
  } finally {
    sessions?.stop();
    await raw?.close();
    fixture.stop();
    void server.stop(true);
    rmSync(join(dir, "profile"), { recursive: true, force: true });
    rmSync(join(dir, "extension"), { recursive: true, force: true });
  }
}

export const html = (body: string) =>
  new Response(body, { headers: { "Content-Type": "text/html" } });

// Opens start in a new tab through a browser CDP client that attaches to no
// page, waits until Chrome has activated the prerendered page at activated in
// it, and returns the tab's target id. Throws unless the tab's main frame id
// differs from its target id, the condition of task 69602671.
async function prerenderedTab(
  endpoint: string,
  start: string,
  activated: string,
): Promise<string> {
  const socket = new WebSocket(endpoint);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("Prerender CDP socket failed"));
  });
  let next = 0;
  const waiting = new Map<number, (message: Fields) => void>();
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as Fields;
    if (typeof message.id === "number") waiting.get(message.id)?.(message);
  };
  const send = (method: string, params: Fields = {}, sessionId?: string) =>
    new Promise<Fields>((resolve, reject) => {
      const id = ++next;
      waiting.set(id, (message) =>
        message.error
          ? reject(new Error(`${method}: ${JSON.stringify(message.error)}`))
          : resolve(message.result as Fields),
      );
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  try {
    const { targetId } = (await send("Target.createTarget", {
      url: start,
    })) as { targetId: string };
    const deadline = Date.now() + 15_000;
    for (;;) {
      const { targetInfos } = (await send("Target.getTargets")) as {
        targetInfos: { targetId: string; url: string }[];
      };
      if (targetInfos.find((t) => t.targetId === targetId)?.url === activated)
        break;
      if (Date.now() >= deadline)
        throw new Error("The tab did not reach the activated page");
      await Bun.sleep(100);
    }
    const { sessionId } = (await send("Target.attachToTarget", {
      targetId,
      flatten: true,
    })) as { sessionId: string };
    const { frameTree } = (await send("Page.getFrameTree", {}, sessionId)) as {
      frameTree: { frame: { id: string } };
    };
    await send("Target.detachFromTarget", { sessionId });
    if (frameTree.frame.id === targetId)
      throw new Error("Chrome did not activate a prerendered page in the tab");
    return targetId;
  } finally {
    socket.close();
  }
}

export type Timed = { result: BrowserResult; elapsed: number };

export function expectations(
  act: (body: Record<string, unknown>) => Promise<Timed>,
) {
  const ok = (timed: Timed) => {
    expect(timed.result).toMatchObject({ ok: true });
    return timed.result as Extract<BrowserResult, { ok: true }>;
  };
  const failed = (timed: Timed) => {
    expect(timed.result).toMatchObject({ ok: false });
    return timed.result as Extract<BrowserResult, { ok: false }>;
  };
  const read = async (selector: string) =>
    ok(await act({ action: "text", selector })).text;
  return { ok, failed, read };
}

// The pixels of a Chrome screenshot: 8-bit RGB or RGBA, not interlaced.
export function decodePng(png: Buffer) {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const channels = { 2: 3, 6: 4 }[png[25]];
  if (png[24] !== 8 || png[28] !== 0 || !channels)
    throw new Error("Unexpected PNG format");
  const data: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    if (png.toString("ascii", at + 4, at + 8) === "IDAT")
      data.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const a = x >= channels ? out[at - channels] : 0;
      const b = y > 0 ? out[at - stride] : 0;
      const c = x >= channels && y > 0 ? out[at - stride - channels] : 0;
      let v = raw[y * (stride + 1) + 1 + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error("Unexpected PNG filter");
      out[at] = v & 255;
    }
  }
  return {
    width,
    height,
    pixel: (x: number, y: number) => {
      const at = (y * width + x) * channels;
      return [out[at], out[at + 1], out[at + 2]];
    },
  };
}
