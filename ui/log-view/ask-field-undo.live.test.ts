// Real-Chrome check of Ctrl+Z in an ask card's reply field (task 52f6fb79):
// after a tap on an option, and after dictation, the browser's own undo
// history still holds the member's words, and typing before and after still
// undoes. happy-dom has no undo history, and React can break the real one by
// setting a value; the card's own rules (the tag, the Undo line) are in
// ask-field-undo.dom.test.tsx. The Inbox and the chat's stack draw the same
// card, each checked here. Local Chrome only (*.live.test.ts), no credits.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { LIVE } from "../../server/test-support/live-gate.ts";

const REPO = resolve(import.meta.dir, "../..");
const CHROME = "/usr/bin/google-chrome";

const ENTRY = `
setShim(() => {});
setApiShim(async () => ({}));
const style = document.createElement("style");
style.textContent = CSS;
document.head.append(style);
// The recognizer, driven by the test: hear(words, isFinal).
class Recognition {
  start() { window.hear = (transcript, isFinal) => this.onresult({
    resultIndex: 0, results: [Object.assign([{ transcript }], { isFinal })],
  }); }
  stop() { this.onend(); }
  abort() { this.onend(); }
}
window.SpeechRecognition = window.webkitSpeechRecognition = Recognition;
const seeded = {
  ...stateWithSelfUser(null),
  rooms: [{ id: "r1", name: "Room One" }],
  agents: [{ id: "a1", name: "Scout", roomId: "r1", desk: 0 }],
  asks: [{
    id: "aaaa0001", agentId: "a1", memberUserId: "u1", createdAt: 1, updatedAt: 1,
    prompt: "Which day is good?", options: ["Monday", "Friday"],
  }],
};
function Page() {
  const [state, dispatch] = useReducer(reducer, seeded);
  return createElement(StateCtx.Provider, { value: state },
    createElement(DispatchCtx.Provider, { value: dispatch },
      location.hash === "#inbox"
        ? createElement(AsksView, { onFocusAgent() {} })
        : createElement(AsksStack, { agentId: "a1", isMobile: false })));
}
createRoot(document.getElementById("root")).render(createElement(Page));
`;

let dir = "";
let server: ReturnType<typeof Bun.serve> | undefined;
let browser: Browser | undefined;

describe.skipIf(!LIVE)("Ctrl+Z in an ask's reply field (real Chrome)", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ask-field-undo-"));
    // The entry lives outside the repo, so it names every module by its
    // resolved path.
    const imports = [
      ["{ createElement, useReducer }", "react"],
      ["{ createRoot }", "react-dom/client"],
      ["{ CSS }", "./ui/styles.ts"],
      ["{ AsksView }", "./ui/components/AsksView.tsx"],
      ["{ AsksStack }", "./ui/log-view/AsksStack.tsx"],
      ["{ StateCtx, DispatchCtx, reducer }", "./ui/store.tsx"],
      ["{ stateWithSelfUser }", "./ui/test-support/language-fixture.tsx"],
      ["{ setApiShim }", "./ui/api.ts"],
      ["{ setShim }", "./ui/ws.ts"],
    ].map(
      ([names, spec]) =>
        `import ${names} from ${JSON.stringify(Bun.resolveSync(spec, REPO))};`,
    );
    const entry = join(dir, "entry.ts");
    writeFileSync(entry, `${imports.join("\n")}\n${ENTRY}`);
    const built = await Bun.build({ entrypoints: [entry], outdir: dir });
    if (!built.success)
      throw new Error(built.logs.map((log) => log.message).join("\n"));
    writeFileSync(
      join(dir, "index.html"),
      `<!doctype html><html><body><div id="root"></div><script type="module" src="/entry.js"></script></body></html>`,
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

  async function open(place: "inbox" | "chat"): Promise<Page> {
    const page = await (
      await browser!.newContext({ viewport: { width: 900, height: 700 } })
    ).newPage();
    page.setDefaultTimeout(5000);
    await page.goto(`http://127.0.0.1:${server!.port}/#${place}`);
    const folded = page.locator("[data-asks-stack=collapsed] button");
    await page.locator("[data-ask], [data-asks-stack]").first().waitFor();
    if (await folded.count()) await folded.first().click();
    await page.locator("[data-ask-reply-input]").waitFor();
    return page;
  }
  const seen = (page: Page) =>
    page.evaluate(() => [
      document.querySelector<HTMLTextAreaElement>("[data-ask-reply-input]")!
        .value,
      document.querySelector<HTMLElement>("[data-ask-tag-chip]")?.dataset
        .askTagChip ?? null,
    ]);
  // Presses until the field stops changing, and what it went through.
  async function press(page: Page, key: string) {
    const states = [await seen(page)];
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press(key);
      const now = await seen(page);
      if (now.join() === states.at(-1)!.join()) break;
      states.push(now);
    }
    return states;
  }
  const UNDO = "ControlOrMeta+z";
  const REDO = "ControlOrMeta+Shift+z";

  it.each(["inbox", "chat"] as const)(
    "goes back over an option tap and forward again, in the %s",
    async (place) => {
      const page = await open(place);
      await page.locator('[data-ask-tag="rewrite"]').click();
      await page.keyboard.type("My own note");
      await page.locator("[data-ask-option]").nth(1).click();
      await page.keyboard.type(" at ten");
      expect(await seen(page)).toEqual(["Friday at ten", null]);
      // Chrome takes typed words back in one press or letter by letter; the
      // tap is one press either way.
      const letters = (words: string, tag: string | null, from = 0) =>
        [...words.slice(from), ""].map((_, i) => [
          words.slice(0, words.length - i),
          tag,
        ]);
      const path = [
        ...letters("Friday at ten", null, "Friday".length),
        ...letters("My own note", "rewrite"),
      ].map((state) => state.join());
      const stops = ["Friday at ten,", "Friday,", "My own note,rewrite"];
      const back = (await press(page, UNDO)).map((state) => state.join());
      expect(back).toEqual(path.filter((state) => back.includes(state)));
      expect(back).toEqual(expect.arrayContaining([...stops, ",rewrite"]));
      const again = (await press(page, REDO)).map((state) => state.join());
      expect(again).toEqual(
        path.toReversed().filter((state) => again.includes(state)),
      );
      expect(again).toEqual(expect.arrayContaining([...stops, ",rewrite"]));

      // The browser selects the words it brings back over the tap. The next
      // key must go after them, not erase them.
      for (let i = 0; i < 10 && (await seen(page))[1] === null; i++)
        await page.keyboard.press(UNDO);
      expect(await seen(page)).toEqual(["My own note", "rewrite"]);
      await page.keyboard.type("!");
      expect(await seen(page)).toEqual(["My own note!", "rewrite"]);
      await page.context().close();
    },
    20_000,
  );

  it("goes back over dictated words, which left the focus on the mic and the page's selected text alone", async () => {
    const page = await open("chat");
    const field = page.locator("[data-ask-reply-input]");
    await field.click();
    await page.keyboard.type("My own note.");
    const hear = (words: string, isFinal = false) =>
      page.evaluate(
        ([w, f]) =>
          (window as unknown as { hear: (w: string, f: boolean) => void }).hear(
            w,
            f,
          ),
        [words, isFinal] as const,
      );
    const mic = page.locator("button[aria-pressed]:has(svg rect)");
    await mic.click();
    await hear("let");
    await hear("Let us meet");
    await hear("Let us meet.", true);
    expect(await seen(page)).toEqual(["My own note. Let us meet.", null]);
    expect(await mic.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    await field.focus();
    const back = await press(page, UNDO);
    expect(back.map(([words]) => words)).toContain("My own note.");
    expect(back.at(-1)).toEqual(["", null]);

    // Words selected for Cite stay selected.
    await page.getByText("Which day is good?").dblclick();
    const selected = () => page.evaluate(() => getSelection()!.toString());
    const words = await selected();
    expect(words.trim()).not.toBe("");
    await hear("Yes", true);
    // Set by React's next render here, not by an edit of the field.
    await page.waitForFunction(() =>
      document
        .querySelector<HTMLTextAreaElement>("[data-ask-reply-input]")!
        .value.includes("Yes"),
    );
    expect(await selected()).toBe(words);
    await page.context().close();
  }, 20_000);
});
