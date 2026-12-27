// Real-Chrome check that on a phone the message row stays whole inside the
// part of the screen above the keyboard, whatever stands above it (task
// 80903e4b): queued messages, asks, staged files and a long draft, in the
// agent chat and in a 1:1 chat. This is geometry, which happy-dom does not lay
// out. Chrome has no keyboard here: a stand-in visualViewport takes the
// sizes of an iPhone Home Screen app. Local Chrome only, gated with the other
// Chrome tests (*.live.test.ts).
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { LIVE } from "../server/test-support/live-gate.ts";
import { translatorFor } from "../shared/i18n/translate.ts";

const REPO = resolve(import.meta.dir, "..");
const CHROME = "/usr/bin/google-chrome";
const en = translatorFor("en");

// The page of an iPhone Home Screen app, and what a tall keyboard with the
// iOS bar leaves of it: 392 on the phone of the report, 360 on a small one.
const PAGE = { width: 393, height: 793 };
const BOTTOM_INSET = 34;
const LONG_DRAFT = Array(12).fill("a long line of the draft").join("\n");
// The eight lines a phone's message field grows to (ui/composer-height.ts).
const FULL_FIELD = 164;

interface Scene {
  view: "agent" | "dm";
  queue: number;
  ask: boolean;
  files: number;
  draft: string;
}

const ENTRY = `
const scene = JSON.parse(decodeURIComponent(location.hash.slice(1)));
const style = document.createElement("style");
style.textContent = CSS;
document.head.append(style);
setShim(() => {});
const message = (id, content) => ({
  id, kind: "user", userId: "u3", userName: "Bea", content, attachments: [], timestamp: 1,
});
setApiShim(async (method, path) =>
  path.startsWith("/api/users/u3/chat") && method === "GET"
    ? { messages: [message("202609-00000001", "A message to answer. ".repeat(12))], hasMore: false, readPointer: null, unread: 0 }
    : { counts: {} },
);
const TEXTS = [
  "Done, all 12 lines, exit 0. The files are in the folder v2/tmp/mid. Seconds per line: one, two, three, four, five, six, seven, eight, nine, ten, eleven, twelve",
  "How did you come up with this? I am impressed, and I have a question about it",
  "And one more thing, please check the sound",
  "The last one",
];
const agent = {
  id: "a1", name: "Tester", desk: 0, roomId: "r1", cwd: "~/work", state: "tool_executing",
  agentType: "codex", modelFamily: "gpt-6-astra", topic: null, capabilities: { edit: true },
  outfit: { color: "#4A90D9", hair: "#222", hairStyle: "short", skin: "#FFD5B8", beard: "none", accessory: "none", hat: "none" },
  queue: Array.from({ length: scene.queue }, (_, i) => ({
    id: "q" + i, text: TEXTS[i % TEXTS.length], queuedAt: 1, sender: { kind: "user", username: "Bea" },
  })),
};
const logs = [
  { id: "m1", agentId: "a1", timestamp: 1, kind: "user_message", content: "Anything blocked today?" },
  { id: "t1", agentId: "a1", timestamp: 2, kind: "text", content: "A reply. ".repeat(300) },
];
const files = Array.from({ length: scene.files }, (_, i) => ({
  id: "f" + i, originalName: "a-photo-with-a-long-name-" + i + ".png", filename: "f" + i + ".png",
  mediaType: "image/png", size: 10, uploading: false,
}));
function Page() {
  const dispatch = useDispatch();
  const { drafts } = useAppState();
  useEffect(() => {
    if (scene.ask)
      dispatch({ type: "asks_loaded", revision: 0, entries: [{
        id: "aaaa0001", agentId: "a1", memberUserId: "u1", createdAt: 1, updatedAt: 1,
        prompt: "Can I move the launch from Tuesday to Thursday? ".repeat(12),
      }] });
    if (files.length && scene.view === "agent")
      dispatch({ type: "add_draft_attachments", agentId: "a1", items: files });
  }, [dispatch]);
  return scene.view === "agent"
    ? createElement(LogView, { agent, logs, onBack() {}, onEditAgent() {} })
    : createElement(HumanChatView, { chat: { kind: "dm", peerId: "u3" }, onBack() {}, onSelectChat() {}, onOpenMemberSettings() {} });
}
createRoot(document.getElementById("root")).render(
  createElement(StoreProvider, null, createElement(Page)),
);
`;

let dir = "";
let server: ReturnType<typeof Bun.serve> | undefined;
let browser: Browser | undefined;

describe.skipIf(!LIVE)("the message row on a phone (real Chrome)", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "phone-composer-"));
    // The entry lives outside the repo, so it names every module by its
    // resolved path.
    const entry = join(dir, "entry.ts");
    const imports = [
      ["{ createElement, useEffect }", "react"],
      ["{ createRoot }", "react-dom/client"],
      ["{ CSS }", "./ui/styles.ts"],
      ["{ LogView }", "./ui/log-view/LogView.tsx"],
      ["{ HumanChatView }", "./ui/members-chat/HumanChatView.tsx"],
      ["{ StoreProvider, useAppState, useDispatch }", "./ui/store.tsx"],
      ["{ setApiShim }", "./ui/api.ts"],
      ["{ setShim }", "./ui/ws.ts"],
    ].map(
      ([names, spec]) =>
        `import ${names} from ${JSON.stringify(Bun.resolveSync(spec, REPO))};`,
    );
    writeFileSync(entry, `${imports.join("\n")}\n${ENTRY}`);
    const built = await Bun.build({
      entrypoints: [entry],
      outdir: dir,
      minify: true,
    });
    if (!built.success)
      throw new Error(built.logs.map((log) => log.message).join("\n"));
    writeFileSync(
      join(dir, "index.html"),
      `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body><div id="root"></div><script type="module" src="/entry.js"></script></body></html>`,
    );
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) => {
        const path = new URL(req.url).pathname;
        const file = Bun.file(join(dir, path === "/" ? "index.html" : path));
        return file.size
          ? new Response(file)
          : new Response(null, { status: 404 });
      },
    });
    browser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
    });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await server?.stop(true);
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  async function open(over: Partial<Scene>): Promise<Page> {
    const scene: Scene = {
      view: "agent",
      queue: 0,
      ask: false,
      files: 0,
      draft: "",
      ...over,
    };
    const context = await browser!.newContext({
      viewport: PAGE,
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { bottom: BOTTOM_INSET, bottomMax: BOTTOM_INSET },
    });
    await page.addInitScript((height) => {
      Object.defineProperty(window, "visualViewport", {
        configurable: true,
        value: Object.assign(new EventTarget(), {
          height,
          width: innerWidth,
          offsetTop: 0,
          offsetLeft: 0,
          scale: 1,
        }),
      });
    }, PAGE.height);
    await page.goto(
      `http://127.0.0.1:${server!.port}/#${encodeURIComponent(JSON.stringify(scene))}`,
    );
    const field = page.locator("[data-chat-input-row] textarea");
    await field.waitFor();
    if (scene.draft) await field.fill(scene.draft);
    return page;
  }

  // The keyboard opens: the visible height changes, then the event fires.
  async function keyboard(page: Page, height: number) {
    await page.evaluate((h) => {
      Object.assign(window.visualViewport!, { height: h });
      window.visualViewport!.dispatchEvent(new Event("resize"));
    }, height);
    await shellHeight(page, height);
  }
  const shellHeight = (page: Page, height: number) =>
    page.waitForFunction((h) => {
      const shell = document.querySelector(".log-view-shell,[data-human-chat]");
      return Math.round(shell!.getBoundingClientRect().height) === h;
    }, height);

  // What the member sees of the composer. `fieldHits`: the top, middle and
  // bottom of the message field take a tap. `rowInside`: the whole row is in
  // the shell. `overlaps`: the parts above the row that paint over the next
  // part (a part's paint ends at its scrollers' boxes).
  const composer = (page: Page) =>
    page.evaluate(() => {
      const shell = document
        .querySelector(".log-view-shell,[data-human-chat]")!
        .getBoundingClientRect();
      const row = document
        .querySelector("[data-chat-input-row]")!
        .getBoundingClientRect();
      const field = document.querySelector("[data-chat-input-row] textarea")!;
      const f = field.getBoundingClientRect();
      const paintBottom = (el: Element): number => {
        const own = el.getBoundingClientRect().bottom;
        if (getComputedStyle(el).overflowY !== "visible") return own;
        return Math.max(own, ...[...el.children].map(paintBottom));
      };
      const above = document.querySelector("[data-composer-above]")!;
      const parts = [...above.children].filter(
        (el) => el.getClientRects().length > 0,
      );
      return {
        fieldHeight: Math.round(f.height),
        fieldHits: [f.top + 2, (f.top + f.bottom) / 2, f.bottom - 3].map(
          (y) => document.elementFromPoint((f.left + f.right) / 2, y) === field,
        ),
        rowInside: row.top >= shell.top && row.bottom <= shell.bottom,
        parts: parts.length,
        overlaps: parts
          .slice(1)
          .flatMap((next, i) =>
            paintBottom(parts[i]) > next.getBoundingClientRect().top + 0.5
              ? [`part ${i} over part ${i + 1}`]
              : [],
          ),
      };
    });
  const WHOLE = {
    fieldHits: [true, true, true],
    rowInside: true,
    overlaps: [],
  };

  // Whether a control above the row takes a tap once it is scrolled to.
  // With `inView`, it is there with no scroll.
  const reachable = (page: Page, selector: string, inView = false) =>
    page.evaluate(
      ({ s, inView }) => {
        const el = document.querySelector(s);
        if (!el) return `no ${s}`;
        if (!inView) el.scrollIntoView({ block: "nearest" });
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(
          (r.left + r.right) / 2,
          (r.top + r.bottom) / 2,
        );
        return !!hit && el.contains(hit);
      },
      { s: selector, inView },
    );
  const SEND_NOW = `button[title="${en.t("logView.queue.flushHint")}"]`;
  const REMOVE = `button[title="${en.t("logView.queue.cancel")}"]`;
  const PORTRAIT = `div[title="${en.t("logView.editAgent")}"]`;

  for (const height of [392, 360])
    for (const ask of ["no", "a folded", "an open"] as const)
      for (const draft of ["", LONG_DRAFT])
        it(`shows the whole row at ${height} px with 4 queued messages, ${ask} ask and ${draft ? "a long" : "no"} draft`, async () => {
          const page = await open({ queue: 4, ask: ask !== "no", draft });
          if (ask !== "no")
            await page.locator("[data-asks-stack=collapsed] button").waitFor();
          if (ask === "an open")
            await page.locator("[data-asks-stack=collapsed] button").tap();
          await keyboard(page, height);
          const seen = await composer(page);
          // Enabling: every part is there, and the draft fills the field.
          expect(await page.locator(REMOVE).count()).toBe(4);
          expect(await page.locator(PORTRAIT).count()).toBe(1);
          expect(seen.parts).toBe(ask === "no" ? 1 : 2);
          if (draft) expect(seen.fieldHeight).toBe(FULL_FIELD);
          expect(seen).toMatchObject(WHOLE);
          // What stands above the row is still there to use.
          expect({
            // The queue's list gives way first; only a long draft can put
            // the queue's header out of view.
            sendNow: await reachable(page, SEND_NOW, !draft),
            remove: await reachable(page, REMOVE),
            asks:
              ask === "no" ||
              (await reachable(page, "[data-asks-stack] button")),
          }).toEqual({ sendNow: true, remove: true, asks: true });
          if (ask === "an open")
            expect(
              await page
                .locator("[data-asks-body]")
                .evaluate((el) => el.clientHeight),
            ).toBeGreaterThanOrEqual(20);
          await page.context().close();
        }, 20_000);

  // The keyboard opens for the reply field of an ask: the field shows before
  // the first key, as the message field does.
  it("shows the whole reply field of an open ask when the keyboard opens for it, with 4 queued messages", async () => {
    const page = await open({ queue: 4, ask: true });
    await page.locator("[data-asks-stack=collapsed] button").tap();
    const reply = page.locator("[data-asks-body] textarea");
    await reply.tap();
    expect(await reply.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    await keyboard(page, 392);
    expect(
      await reply.evaluate((field) => {
        const f = field.getBoundingClientRect();
        return [f.top + 2, (f.top + f.bottom) / 2, f.bottom - 3].map(
          (y) => document.elementFromPoint((f.left + f.right) / 2, y) === field,
        );
      }),
    ).toEqual([true, true, true]);
    expect(await composer(page)).toMatchObject(WHOLE);
    await page.context().close();
  }, 20_000);

  it("shows the whole row with many staged files over a long draft", async () => {
    const page = await open({ queue: 4, files: 10, draft: LONG_DRAFT });
    await page.getByText("a-photo-with-a-long-name-9.png").waitFor();
    await keyboard(page, 392);
    const seen = await composer(page);
    expect(seen.parts).toBe(2);
    expect(seen.fieldHeight).toBe(FULL_FIELD);
    expect(seen).toMatchObject(WHOLE);
    await page.context().close();
  }, 20_000);

  // The height that comes late, with no event of its own, reaches this chat
  // too: the keyboard first reports 543.
  it("shows the whole row of a 1:1 chat with a quote, many files and a long draft, at a height that comes with no event", async () => {
    const page = await open({ view: "dm", draft: LONG_DRAFT });
    await page.locator("[data-members-chat-list] summary").tap();
    await page.locator('[data-members-chat-action="reply"]').tap();
    await page.locator("[data-members-chat-composer-quote]").waitFor();
    // No server takes the uploads, so each file also shows its error.
    await page.locator("input[type=file]").setInputFiles(
      Array.from({ length: 10 }, (_, i) => ({
        name: `a-photo-with-a-long-name-${i}.png`,
        mimeType: "image/png",
        buffer: Buffer.from("x"),
      })),
    );
    await page.getByText("a-photo-with-a-long-name-9.png").waitFor();
    await keyboard(page, 543);
    await page.evaluate(() => {
      Object.assign(window.visualViewport!, { height: 392 });
    });
    await shellHeight(page, 392);
    const seen = await composer(page);
    expect(seen.parts).toBe(2);
    expect(seen.fieldHeight).toBe(FULL_FIELD);
    expect(seen).toMatchObject(WHOLE);
    await page.context().close();
  }, 20_000);
});
