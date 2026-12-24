// What the live checks for Windows and the Mac share: Chrome's debugging port,
// and for the login checks the made-up logins and the page on localhost.
import { join } from "node:path";

export const USERS = ["probe-user-one", "probe-user-two"];
export const PASSWORDS = ["made-up-1", "made-up-2"];
export const PAGE_TITLE = "Isomux login check";

// formTop: how far down the page the two fields are.
export const servePage = (formTop = () => 60) =>
  Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () =>
      new Response(
        `<!doctype html><title>${PAGE_TITLE}</title>
<body style="font:20px sans-serif">
<form onsubmit="return false" style="margin:${formTop()}px 60px 60px">
<p><input id="u" type="text" autocomplete="username" aria-label="User" style="width:300px;font-size:20px"></p>
<p><input id="p" type="password" autocomplete="current-password" aria-label="Pass" style="width:300px;font-size:20px"></p>
</form><p style="position:fixed;right:40px;bottom:40px;width:360px;margin:0;padding:20px;border:3px solid;font-size:28px">The Isomux check uses this window. It closes by itself.</p>`,
        { headers: { "content-type": "text/html" } },
      ),
  });

// The debugging port of the Chrome that runs on this profile.
export async function debuggingPort(profile: string): Promise<number> {
  for (let i = 0; i < 200; i++) {
    await Bun.sleep(100);
    const file = Bun.file(join(profile, "DevToolsActivePort"));
    const port = (await file.exists())
      ? Number((await file.text()).split("\n")[0])
      : 0;
    if (port) return port;
  }
  throw new Error("Chrome did not start");
}

export async function chromeVersion(port: number): Promise<string> {
  const version = (await (
    await fetch(`http://127.0.0.1:${port}/json/version`)
  ).json()) as { Browser?: string };
  return String(version.Browser);
}

// Asks the Chrome on this debugging port to quit.
export async function quitChrome(port: number) {
  const { webSocketDebuggerUrl } = (await (
    await fetch(`http://127.0.0.1:${port}/json/version`)
  ).json()) as { webSocketDebuggerUrl: string };
  const socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 2000);
    socket.onclose = () => resolve();
    socket.onopen = () =>
      socket.send(JSON.stringify({ id: 1, method: "Browser.close" }));
  });
  socket.close();
}

export type Page = Awaited<ReturnType<typeof connectPage>>;

// One page of Chrome, through its debugging port.
export async function connectPage(port: number) {
  const pages = (await (
    await fetch(`http://127.0.0.1:${port}/json`)
  ).json()) as { type: string; webSocketDebuggerUrl: string }[];
  const page = pages.find((p) => p.type === "page");
  if (!page) throw new Error("Chrome has no page");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("no debugging socket"));
  });
  let id = 0;
  const waits = new Map<number, (value: Record<string, unknown>) => void>();
  // A closed socket answers nothing: end each wait, so the check goes on to
  // its cleanup.
  socket.onclose = () => {
    for (const done of waits.values()) done({});
  };
  socket.onmessage = (event) => {
    const m = JSON.parse(String(event.data)) as { id?: number };
    if (m.id !== undefined) waits.get(m.id)?.(m);
  };
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve) => {
      if (socket.readyState !== WebSocket.OPEN) return resolve({});
      waits.set(++id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });
  return {
    close: () => socket.close(),
    send,
    go: (url: string) => send("Page.navigate", { url }),
    async evaluate(expression: string): Promise<unknown> {
      const answer = (await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      })) as { result?: { result?: { value?: unknown } } };
      return answer.result?.result?.value;
    },
  };
}

// Saves the made-up logins for the page; "ok" or an error for each.
export async function saveLogins(
  page: Page,
  origin: string,
): Promise<unknown[]> {
  await page.go("chrome://password-manager/passwords");
  for (let i = 0; i < 50; i++) {
    await Bun.sleep(100);
    if (
      (await page.evaluate(`typeof chrome.passwordsPrivate?.addPassword`)) ===
      "function"
    )
      break;
  }
  const saved: unknown[] = [];
  for (const [i, username] of USERS.entries())
    saved.push(
      await page.evaluate(
        `chrome.passwordsPrivate.addPassword(${JSON.stringify({
          url: `${origin}/`,
          username,
          password: PASSWORDS[i],
          note: "",
          useAccountStore: false,
        })}).then(() => "ok", (e) => String(e))`,
      ),
    );
  return saved;
}

// Loads the page. True once Chrome filled the first login by itself, false
// when it did not in 3 s.
export async function loadPage(page: Page, origin: string): Promise<boolean> {
  await page.go(`${origin}/`);
  for (let i = 0; i < 30; i++) {
    await Bun.sleep(100);
    if (
      (await page.evaluate(
        `document.querySelector("#p")?.matches(":autofill")`,
      )) === true
    )
      return true;
  }
  return false;
}

// The page's own values of the two fields.
export const fieldValues = async (page: Page) =>
  JSON.parse(
    String(
      await page.evaluate(
        `JSON.stringify([document.querySelector("#u").value, document.querySelector("#p").value])`,
      ),
    ),
  ) as [string, string];
