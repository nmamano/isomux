// How the chat widget (site/chatbot.js) behaves around an answer: the launcher
// and the panel, the composer, and the state its character shows. The answer
// streams in pieces, and what the visitor holds meanwhile (a draft, the focus,
// a selection in an earlier answer) must survive each piece. The test runs the
// real file in a document, with `fetch` replaced by a stream it feeds by hand.

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setUpDomTestFile } from "../ui/test-support/dom.ts";

setUpDomTestFile();

const { CHAT_UPSTREAM } = await import("../api/chat.ts");

const CHATBOT = readFileSync(
  join(import.meta.dir, "..", "site", "chatbot.js"),
  "utf8",
);

type ChatWindow = typeof window & {
  __chatOpen: () => void;
  __chatSubmit: () => void;
  __chatSend: (text: string) => void;
};

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  // The widget's handlers for its own onclick attributes, on window.
  for (const name of [
    "__chatOpen",
    "__chatClose",
    "__chatSend",
    "__chatSubmit",
    "__chatStarter",
  ])
    delete (window as unknown as Record<string, unknown>)[name];
});

/** Let the widget's pending promises and reads run. */
async function settle(): Promise<void> {
  for (let tick = 0; tick < 5; tick++)
    await new Promise((resolve) => setTimeout(resolve, 0));
}

/** One request the widget made, answered by hand. */
interface Exchange {
  /** Send the response headers: a stream, or an error status. */
  head(status?: number): Promise<void>;
  text(piece: string): Promise<void>;
  /** The error event /api/chat sends when the model fails mid-answer. */
  streamError(): Promise<void>;
  end(): Promise<void>;
  /** The connection fails, before the headers or in the stream. */
  drop(): Promise<void>;
}

/** Load the widget in a fresh page. Each request it makes joins the list. */
function load(): Exchange[] {
  document.body.innerHTML = '<div id="chat-widget"></div>';
  const exchanges: Exchange[] = [];
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller;
      },
    });
    let answer!: (res: Response) => void;
    let refuse!: (err: Error) => void;
    const response = new Promise<Response>((resolve, reject) => {
      answer = resolve;
      refuse = reject;
    });
    let headed = false;
    init.signal?.addEventListener("abort", () => {
      if (headed) stream.error(init.signal!.reason);
      else refuse(init.signal!.reason);
    });
    const event = (data: unknown) => {
      stream.enqueue(
        new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`),
      );
      return settle();
    };
    exchanges.push({
      head(status = 200) {
        headed = true;
        answer(
          status === 200
            ? new Response(body)
            : Response.json({ error: { message: "no" } }, { status }),
        );
        return settle();
      },
      text: (piece) => event({ text: piece }),
      streamError: () => event({ error: "upstream" }),
      end() {
        stream.close();
        return settle();
      },
      drop() {
        if (headed) stream.error(new TypeError("network error"));
        else refuse(new TypeError("Failed to fetch"));
        return settle();
      },
    });
    return response;
  }) as unknown as typeof fetch;
  new Function(CHATBOT)();
  return exchanges;
}

function find<T extends HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`no ${selector} in the page`);
  return el;
}
const launcher = () => find<HTMLButtonElement>(".chat-btn");
const panel = () => find<HTMLElement>(".chat-panel");
const composer = () => find<HTMLTextAreaElement>(".chat-input");
const sendButton = () => find<HTMLButtonElement>(".chat-send");
const botMessages = () =>
  [...document.querySelectorAll(".chat-msg-bot")].map(
    (el) => el.textContent ?? "",
  );

/** Click as a browser does: happy-dom does not run inline handlers. */
function click(el: HTMLElement): void {
  const inline = el.getAttribute("onclick");
  if (inline) new Function(inline).call(el);
  else el.click();
}

/** Press a key in the composer; tells whether the widget took the key. */
function press(key: string, init: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  // happy-dom may drop keyCode from the init.
  if (init.keyCode !== undefined)
    Object.defineProperty(event, "keyCode", { value: init.keyCode });
  composer().dispatchEvent(event);
  return event.defaultPrevented;
}

/** The state of the character, one entry for each place it is drawn. */
function characterStates(): string[] {
  return [
    ...document.querySelectorAll<HTMLElement>("#chat-widget [data-state]"),
  ].map((el) => el.dataset.state ?? "");
}

function isOpen(): boolean {
  const expanded = launcher().getAttribute("aria-expanded");
  // The two tell the same story: what is seen, and what is announced.
  expect(expanded).toBe(panel().hidden ? "false" : "true");
  return expanded === "true";
}

describe("the chat widget's launcher and panel", () => {
  it("opens and closes from the launcher, which stays in the page", () => {
    load();
    expect(isOpen()).toBe(false);
    expect(launcher().getAttribute("aria-label")).toBeTruthy();
    const controls = launcher().getAttribute("aria-controls");
    expect(controls).toBeTruthy();
    expect(controls).toBe(panel().id);
    click(launcher());
    expect(isOpen()).toBe(true);
    click(launcher());
    expect(isOpen()).toBe(false);
  });

  it("keeps the conversation, the draft and a running answer over a close", async () => {
    const exchanges = load();
    click(launcher());
    (window as ChatWindow).__chatSend("question");
    await exchanges[0].head();
    await exchanges[0].text("one ");
    composer().value = "my draft";
    click(find(".chat-close"));
    expect(isOpen()).toBe(false);
    await exchanges[0].text("two");
    await exchanges[0].end();
    click(launcher());
    expect(isOpen()).toBe(true);
    expect(composer().value).toBe("my draft");
    expect(find(".chat-msg-user").textContent).toBe("question");
    expect(botMessages()).toEqual(["one two"]);
  });

  it("closes on Escape and gives the focus back to the launcher", () => {
    load();
    click(launcher());
    composer().focus();
    // Escape that ends an IME composition belongs to the IME.
    press("Escape", { isComposing: true });
    expect(isOpen()).toBe(true);
    press("Escape");
    expect(isOpen()).toBe(false);
    expect(document.activeElement?.className).toBe(launcher().className);
  });
});

describe("the chat widget's composer", () => {
  it("sends on Enter alone, not with Shift nor during an IME composition", async () => {
    const exchanges = load();
    click(launcher());
    expect(composer().tagName).toBe("TEXTAREA");
    composer().value = "nihao";
    const others: [string, KeyboardEventInit][] = [
      ["Shift+Enter", { shiftKey: true }],
      ["Enter in a composition", { isComposing: true }],
      // Safari ends the composition before this keydown.
      ["Enter that confirms a composition in Safari", { keyCode: 229 }],
    ];
    for (const [name, init] of others) {
      // Not taken: the browser or the IME does its own part.
      expect(press("Enter", init), name).toBe(false);
      await settle();
      expect(exchanges.length, name).toBe(0);
      expect(composer().value, name).toBe("nihao");
    }
    expect(press("Enter")).toBe(true);
    await settle();
    expect(exchanges.length).toBe(1);
    expect(find(".chat-msg-user").textContent).toBe("nihao");
    expect(composer().value).toBe("");
  });

  it("keeps the visitor's draft and focus while an answer streams", async () => {
    const exchanges = load();
    click(launcher());
    composer().value = "question";
    press("Enter");
    await settle();
    composer().focus();
    composer().value = "next quest";
    await exchanges[0].head();
    await exchanges[0].text("one ");
    await exchanges[0].text("two");
    expect(botMessages()).toEqual(["one two"]);
    expect(composer().value).toBe("next quest");
    expect(document.activeElement?.className).toBe(composer().className);
    await exchanges[0].end();
    expect(composer().value).toBe("next quest");
    expect(document.activeElement?.className).toBe(composer().className);
  });

  it("refuses a second send until the answer ends, and keeps its text", async () => {
    const exchanges = load();
    click(launcher());
    (window as ChatWindow).__chatSend("first");
    const refused = async (phase: string) => {
      composer().value = "second";
      expect(sendButton().disabled, phase).toBe(true);
      expect(composer().disabled, phase).toBe(false);
      press("Enter");
      (window as ChatWindow).__chatSubmit();
      await settle();
      expect(exchanges.length, phase).toBe(1);
      expect(composer().value, phase).toBe("second");
    };
    await refused("before the headers");
    await exchanges[0].head();
    await refused("before the first text");
    await exchanges[0].text("answer");
    await refused("in the stream");
    await exchanges[0].end();
    expect(sendButton().disabled).toBe(false);
    press("Enter");
    await settle();
    expect(exchanges.length).toBe(2);
    expect(composer().value).toBe("");
  });
});

describe("the chat widget while an answer comes", () => {
  it("shows the character at work from the send until the answer ends or fails", async () => {
    const endings: [string, (x: Exchange) => Promise<void>][] = [
      ["a full answer", (x) => x.end()],
      ["an error in the stream", (x) => x.streamError()],
      ["a connection lost in the stream", (x) => x.drop()],
    ];
    const early: [string, (x: Exchange) => Promise<void>][] = [
      ["a refusal", (x) => x.head(429)],
      ["a connection that fails", (x) => x.drop()],
    ];
    const start = () => {
      const exchanges = load();
      click(launcher());
      // The launcher and the panel header.
      expect(characterStates()).toEqual(["idle", "idle"]);
      (window as ChatWindow).__chatSend("question");
      return exchanges;
    };
    const working = ["answering", "answering"];
    for (const [name, finish] of endings) {
      const exchanges = start();
      await settle();
      expect(characterStates(), name).toEqual(working);
      await exchanges[0].head();
      expect(characterStates(), name).toEqual(working);
      await exchanges[0].text("part");
      expect(characterStates(), name).toEqual(working);
      await finish(exchanges[0]);
      expect(characterStates(), name).toEqual(["idle", "idle"]);
      expect(sendButton().disabled, name).toBe(false);
      expect(botMessages()[0], name).toBe("part");
    }
    for (const [name, finish] of early) {
      const exchanges = start();
      await settle();
      expect(characterStates(), name).toEqual(working);
      await finish(exchanges[0]);
      expect(characterStates(), name).toEqual(["idle", "idle"]);
      expect(sendButton().disabled, name).toBe(false);
      expect(botMessages().length, name).toBe(1);
    }
  });

  // Send is off while an answer runs, so an answer that never ends (a lost
  // connection the browser does not notice) must not keep it off.
  it("gives up on an answer that stalls, later than the server does", async () => {
    const realTimeout = AbortSignal.timeout;
    try {
      for (const headers of [false, true]) {
        const timers: { ms: number; fire: () => void }[] = [];
        AbortSignal.timeout = (ms) => {
          const controller = new AbortController();
          timers.push({ ms, fire: () => controller.abort(new Error("late")) });
          return controller.signal;
        };
        const exchanges = load();
        click(launcher());
        (window as ChatWindow).__chatSend("question");
        await settle();
        if (headers) await exchanges[0].head();
        expect(sendButton().disabled).toBe(true);
        expect(timers.length).toBe(1);
        expect(timers[0].ms).toBeGreaterThan(CHAT_UPSTREAM.timeoutMs);
        timers[0].fire();
        await settle();
        expect(sendButton().disabled).toBe(false);
        expect(characterStates()).toEqual(["idle", "idle"]);
        expect(botMessages().length).toBe(1);
      }
    } finally {
      AbortSignal.timeout = realTimeout;
    }
  });

  it("shows an answer with no text as a failure", async () => {
    const exchanges = load();
    click(launcher());
    (window as ChatWindow).__chatSend("refused");
    await exchanges[0].head(502);
    (window as ChatWindow).__chatSend("empty");
    await exchanges[1].head();
    await exchanges[1].end();
    const shown = botMessages().filter(Boolean);
    expect(shown.length).toBe(2);
    expect(shown[0]).toBeTruthy();
    expect(shown[1]).toBe(shown[0]);
  });

  it("leaves the earlier answers alone, so a selection or focus in them stays", async () => {
    const exchanges = load();
    click(launcher());
    (window as ChatWindow).__chatSend("first");
    await exchanges[0].head();
    await exchanges[0].text("see https://a.example/x");
    await exchanges[0].end();
    // A property, not an attribute: a list written again as HTML loses it.
    Object.assign(find(".chat-msg-bot a"), { mark: "kept" });
    (window as ChatWindow).__chatSend("second");
    await exchanges[1].head();
    await exchanges[1].text("one ");
    await exchanges[1].text("two");
    await exchanges[1].end();
    expect(botMessages()).toEqual(["see https://a.example/x", "one two"]);
    expect("mark" in find(".chat-msg-bot a")).toBe(true);
  });

  // A cache can pair this script with an old style or none. With no size of its
  // own the drawing then fills the panel, with every pose's arms at once.
  it("draws the character small and in one pose without chatbot.css", () => {
    load();
    click(launcher());
    const figures = [...document.querySelectorAll(".chat-figure")];
    expect(figures.length).toBe(2);
    for (const figure of figures) {
      for (const side of ["width", "height"]) {
        const size = Number(figure.getAttribute(side));
        expect(size).toBeGreaterThan(0);
        expect(size).toBeLessThan(100);
      }
      const shown = ["rest", "wave", "typing"].filter(
        (pose) =>
          figure
            .querySelector(`.chat-figure-${pose}`)!
            .getAttribute("display") !== "none",
      );
      expect(shown).toEqual(["rest"]);
    }
  });

  it("repeats no id, though the character is drawn twice", () => {
    load();
    click(launcher());
    expect(characterStates().length).toBe(2);
    const ids = [...document.querySelectorAll("#chat-widget [id]")].map(
      (el) => el.id,
    );
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
