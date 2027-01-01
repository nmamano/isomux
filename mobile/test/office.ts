// The office that the phone tests sign in to: a real one from this checkout,
// with its own state in a temporary folder, on http://localhost. Its mail
// goes nowhere but here.
//
//   bun run build:ui                       (its pages, once)
//   bun mobile/test/office.ts [port]        (4170; the door is the next port)
//
// It prints "ready" when the office takes a sign-in. The member is Ana,
// ana@example.com, in the office "Test office". Its Receptionist answers every
// message with one sentence, from a model that is in the door. A test asks the door:
//
//   GET /code   the newest sign-in code mailed to Ana; 404 before the first
//   GET /link   a new sign-in link for Ana
//   GET /online the ids of the members with an open office page
//   GET /ana    Ana's id
//   GET /question   puts a question of the Receptionist in Ana's Inbox, with a link
//                   to its chat. The office starts again for it.
//   GET /phones how many phones get Ana's notifications
//   GET /theme-color/<light|dark>   what the office's page tells the phone
//   GET /iphone/app   what iOS made of the app: "running-active",
//                     "running-suspended" (asleep) or "none" (ended)
//   GET /iphone/look[/<light|dark>]   sets it; the look that the iPhone has
//   GET /iphone/photo   puts a photo in the iPhone's own format into its Photos
//   GET /iphone/saved   the files that the app holds for the share sheet, with what
//                     is in them, or "nothing"
//   GET /iphone/news    how many offices the app asks for news
//   GET /to-share   a page for another app: its buttons share a text, a link, files
//   GET /text/<key>   the English text of a key of shared/i18n, for the iPhone
//                     test, which finds a control only by what a person reads
//   GET /devices/<port>   the devices that the page of this push office got
//   GET /message/<port>?<payload as JSON>   {o, m} for the newest one of them: the
//                                           id of the registration and the body
//   GET /last-words   how many calls of the call office below ended in peace
//
// Any other path of the door answers as a website that is no office. Three ports
// after the office is one that never gives its page: it stands for a slow
// network. The next port is an office whose page has one button, "Ask": it asks
// for the microphone, and the page then says "answer <n>: <ok, or the name of
// the error>". The one after it is an office whose page tells the app of a call,
// with no microphone; it says what it heard of the app and what it told it.
//
// The port after the next one has an office whose page asks the app for
// notifications, and so has the one after it, whose page does not know "open".
// An iPhone asks each of the two what is new, and only the first has items:
//
//   GET /news?<title>   a new item, whose line leads to /from-news
//   GET /news           "waits" until the phone said that it has every item
//   GET /asked/<port>   how often the phone asked this office with its secret
//   GET /mixed-up       how often it told the second one of an item, which only the
//                       first can have
//
// The next one is an office whose page takes what the person shared. The door's
// /share/<open|locked|silent> says how it answers from then on: as a locked office
// does, or with a page that says nothing to the app.
//
// The page of the next one saves files and attaches some. Its server gives the
// files only to the browser that has the page's cookie.
//
// The last one has a sign-in page before its own page, whose buttons take a step in
// the browser's history and go one back.
//
// The one after it signs people in with a company account, as our office does
// (server/company-sign-in/http.ts), with a provider that is not there. The sign-in
// sheet of the test build asks the door:
//
//   GET /sheet?<address>   the address where the sheet ends; 204 when the person
//                          closed it
//   GET /sheet-ends/<how>  "well", "closed", "at-another-office", "with-another-state",
//                          "later" (when a test says "well"), or "twice": the provider
//                          is asked a second time, as Google is for its consent
//   GET /sheets            how many sheets opened
//   GET /sheet-state       the "state" of the last one
//   GET /callbacks         how often the app brought an answer to this office

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServerEnv } from "../../scripts/conformance/env.ts";
import { LOCKED_HEADER } from "../../shared/errors.ts";
import { OFFICE_CARD_PATH } from "../../shared/floors.ts";
import { CATALOGS } from "../../shared/i18n/translate.ts";
import { getThemeById } from "../../ui/themes.ts";
import { encryptPushPayload } from "../../server/web-push-crypto.ts";
import type {
  PhoneNewsItem,
  PhoneNewsReq,
} from "../../shared/contract-shapes.ts";
import { claimOwner } from "../../scripts/install-smoke/claim.ts";

const ROOT = join(import.meta.dir, "../..");
const PORT = Number(process.argv[2] ?? 4170);
const OFFICE = `http://localhost:${PORT}`;
const ANA = "ana@example.com";
const OWNER = "owner@example.com";

const run = mkdtempSync(join(tmpdir(), "isomux-phone-office-"));
const env = buildServerEnv(process.env, run, PORT);
env.HOME = `${run}/home`;
mkdirSync(env.HOME);
mkdirSync(env.TMPDIR);
mkdirSync(env.ISOMUX_HOME);
// The office's agent has a model of ours, as an owner adds an own model server
// (docs/llm-providers.md).
mkdirSync(`${env.HOME}/.config/opencode`, { recursive: true });
writeFileSync(
  `${env.HOME}/.config/opencode/opencode.json`,
  JSON.stringify({
    providers: {
      door: {
        package: "@opencode/ai/providers/openai-compatible",
        settings: {
          baseURL: `http://127.0.0.1:${PORT + 1}/v1`,
          apiKey: "none",
        },
        models: { parrot: {} },
      },
    },
  }),
);
// Only this computer reaches it.
writeFileSync(
  join(env.ISOMUX_HOME, "office-config.json"),
  JSON.stringify({ networkBind: "loopback" }),
);

// The newest mail to each address.
const newest = new Map<string, string>();

// As much of a mail server as the office needs.
const mail = createServer((socket) => {
  let inBody = false;
  let to = "";
  let text = "";
  let rest = "";
  const say = (line: string) => socket.write(`${line}\r\n`);
  socket.on("error", () => {});
  say("220 localhost");
  socket.on("data", (chunk) => {
    const lines = (rest + chunk.toString()).split("\r\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (inBody) {
        if (line !== ".") {
          text += `${line}\n`;
          continue;
        }
        inBody = false;
        newest.set(to, plain(text));
        say("250 taken");
        continue;
      }
      const verb = line.slice(0, 4).toUpperCase();
      if (verb === "EHLO") say("250-localhost\r\n250 AUTH PLAIN");
      else if (verb === "AUTH") say("235 welcome");
      else if (verb === "RCPT") {
        to = /<(.*)>/.exec(line)?.[1] ?? "";
        say("250 fine");
      } else if (verb === "DATA") {
        inBody = true;
        text = "";
        say("354 go on");
      } else if (verb === "QUIT") {
        say("221 bye");
        socket.end();
      } else say("250 fine");
    }
  });
});

// A mail's text without the line breaks and codes of quoted-printable.
function plain(text: string): string {
  if (!/^content-transfer-encoding: quoted-printable/im.test(text)) return text;
  return text
    .replaceAll("=\n", "")
    .replace(/=([0-9A-F]{2})/g, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
}

async function until<T>(
  what: string,
  read: () => T | null | undefined | Promise<T | null | undefined>,
): Promise<T> {
  for (let tries = 0; tries < 240; tries++) {
    const value = await read();
    if (value) return value;
    await Bun.sleep(250);
  }
  throw new Error(`no ${what} after a minute`);
}

let server: Bun.Subprocess | null = null;

async function start(): Promise<void> {
  const started = Bun.spawn(["bun", "server/isomux-office.ts"], {
    cwd: ROOT,
    env,
    stdout: "inherit",
    stderr: "inherit",
  });
  server = started;
  // Without its server the office is of no use to a test.
  void started.exited.then(() => {
    if (server === started) void stop(1);
  });
  await until("answer from the office", () =>
    fetch(`${OFFICE}/readyz`).then(
      (res) => res.ok,
      () => false,
    ),
  );
}

async function stopServer(): Promise<void> {
  const running = server;
  server = null;
  running?.kill();
  await running?.exited;
}

// A signal can come twice. The second one must not take the folder away while the
// office still ends its own processes.
let ending: Promise<never> | null = null;
function stop(code: number): Promise<never> {
  return (ending ??= (async () => {
    await stopServer();
    rmSync(run, { recursive: true, force: true });
    process.exit(code);
  })());
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => void stop(0));

let cookie = "";
let anaId = "";
let receptionistId = "";
// Null while nobody can say.
let online: string[] | null = null;

// A request of the owner.
async function ask(
  method: string,
  path: string,
  body?: object,
): Promise<unknown> {
  const res = await fetch(OFFICE + path, {
    method,
    headers: {
      Cookie: cookie,
      Origin: OFFICE,
      "Content-Type": "application/json",
    },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

async function setUp(): Promise<void> {
  await new Promise<void>((resolve) =>
    mail.listen(0, "127.0.0.1", () => resolve()),
  );
  const mailPort = (mail.address() as { port: number }).port;
  await start();
  const key = readFileSync(join(env.ISOMUX_HOME, "setup-key"), "utf8").trim();
  cookie = await claimOwner(OFFICE, OFFICE, {
    kind: "setup-link",
    name: "Olga",
    url: `${OFFICE}/setup#key=${key}`,
  });
  const { version } = (await ask("GET", "/api/office/settings")) as {
    version: string;
  };
  await ask("PUT", "/api/office/settings", { name: "Test office", version });
  // Email sign-in needs a public address, which the office reads at its start.
  await ask("PUT", "/api/office/access", {
    externalAccess: true,
    publicOrigin: OFFICE,
  });
  await stopServer();
  await start();
  await ask("PUT", "/api/mail-settings", {
    host: "127.0.0.1",
    port: mailPort,
    tls: "none",
    user: "office",
    password: "none",
    from: "office@example.com",
  });
  // It also needs the owner's own address, confirmed by a link.
  await ask("PUT", "/api/users/Olga/email", { email: OWNER });
  const token = await until("mail to the owner", () =>
    /\/i\/([\w-]+)/.exec(newest.get(OWNER) ?? "")?.at(1),
  );
  await fetch(`${OFFICE}/auth/accept`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: OFFICE },
    body: new URLSearchParams({ token }),
  });
  // Refused while the address is not confirmed.
  await ask("PUT", "/api/email-sign-in", { enabled: true });
  const ana = await ask("POST", "/api/users", { name: "Ana", role: "member" });
  anaId = (ana as { user: { id: string } }).user.id;
  await ask("PUT", "/api/users/Ana/email", { email: ANA });
  // Every member sees the Receptionist, in the lobby.
  const agents = (await ask("GET", "/agents")) as {
    id: string;
    name: string;
  }[];
  receptionistId = agents.find(({ name }) => name === "Receptionist")!.id;
  await ask("PATCH", `/api/agents/${receptionistId}`, {
    agentType: "opencode",
    modelFamily: "door/parrot",
  });
}

// Only an agent may open an ask, and the office reads the file at its start.
async function question(): Promise<void> {
  await stopServer();
  const now = Date.now();
  writeFileSync(
    join(env.ISOMUX_HOME, "asks.json"),
    JSON.stringify([
      {
        id: "a5c0a5c0",
        agentId: receptionistId,
        memberUserId: anaId,
        prompt: "Which cafe do we visit on Sunday?",
        link: `/agents/${receptionistId}`,
        createdAt: now,
        updatedAt: now,
      },
    ]),
  );
  await start();
  watchOnline();
}

// The model says one sentence, in two pieces, whatever it is asked.
function modelAnswer(): Response {
  const pieces = [
    { role: "assistant", content: "Good morning " },
    { content: "from the test office." },
  ].map((delta) => ({ index: 0, delta, finish_reason: null as string | null }));
  const lines = [...pieces, { index: 0, delta: {}, finish_reason: "stop" }].map(
    (choice) =>
      JSON.stringify({
        id: "answer",
        object: "chat.completion.chunk",
        created: 1,
        model: "parrot",
        choices: [choice],
      }),
  );
  return new Response(
    [...lines, "[DONE]"].map((line) => `data: ${line}\n\n`).join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

// A command for the started simulator of this Mac.
async function simctl(...args: string[]): Promise<string> {
  const command = Bun.spawn(["xcrun", "simctl", ...args], {
    stderr: "inherit",
    timeout: 90_000,
  });
  const text = await new Response(command.stdout).text();
  if ((await command.exited) !== 0) throw new Error(`simctl ${args.join(" ")}`);
  return text.trim();
}

async function iphone(question: string): Promise<string | undefined> {
  if (question === "app") {
    const log = await simctl(
      ...["spawn", "booted", "log", "show", "--last", "5m"],
      ...["--style", "compact", "--predicate"],
      'process == "runningboardd" AND eventMessage BEGINSWITH "Calculated state for app<com.isomux.app("',
    );
    const states = log.matchAll(
      /Calculated state for app<com\.isomux\.app\(.*?>: ([a-z-]+) \(/g,
    );
    return [...states].at(-1)?.[1];
  }
  if (question === "photo") {
    const photo = join(run, "photo.heic");
    const picture =
      "mobile/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png";
    const made = Bun.spawn(
      ["sips", "-s", "format", "heic", join(ROOT, picture), "--out", photo],
      { stdout: "inherit", stderr: "inherit" },
    );
    if ((await made.exited) !== 0) throw new Error("no photo");
    await simctl("addmedia", "booted", photo);
    return "added";
  }
  if (question === "saved") {
    const data = ["get_app_container", "booted", "com.isomux.app", "data"];
    const folder = join(await simctl(...data), "tmp/downloads");
    const files = existsSync(folder)
      ? readdirSync(folder, { recursive: true, withFileTypes: true })
      : [];
    const held = files
      .filter((file) => file.isFile())
      .map(({ parentPath, name }) => {
        const text = readFileSync(join(parentPath, name), "utf8");
        return `${name.normalize()}: ${text}`;
      });
    return held.join("\n") || "nothing";
  }
  if (question === "news") {
    const group = ["booted", "com.isomux.app", "group.com.isomux.app"];
    const folder = await simctl("get_app_container", ...group);
    const file = join(folder, "news/news.json");
    if (!existsSync(file)) return "0";
    const { offices } = JSON.parse(readFileSync(file, "utf8")) as {
      offices: unknown[];
    };
    return String(offices.length);
  }
  const [, look] = question.split("/");
  if (look) await simctl("ui", "booted", "appearance", look);
  return simctl("ui", "booted", "appearance");
}

// The phones of every member (server/web-push-store.ts). Only Ana has any.
function phones(): number {
  const file = join(env.ISOMUX_HOME, "web-push.json");
  if (!existsSync(file)) return 0;
  const { devices, phones = [] } = JSON.parse(readFileSync(file, "utf8")) as {
    devices: unknown[];
    phones?: unknown[];
  };
  return devices.length + phones.length;
}

// The owner's own connection hears who is there.
function watchOnline(): void {
  const socket = new WebSocket(`${OFFICE.replace("http", "ws")}/ws`, {
    headers: { Cookie: cookie, Origin: OFFICE },
  } as unknown as string[]);
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data)) as {
      type: string;
      onlineUserIds?: string[];
    };
    if (message.type === "presence_list") online = message.onlineUserIds!;
  };
  socket.onclose = () => (online = null);
}

try {
  await setUp();
  watchOnline();
} catch (error) {
  console.error(error);
  await stop(1);
}

// "small.txt" is longer than two parts of a share.
const OTHER_APP = `
<meta name="viewport" content="width=device-width">
<button>Text</button>
<button>Link</button>
<button>Files</button>
<script>
  const small = Uint8Array.from({ length: 600_000 }, (_, at) => at % 251);
  const what = {
    "Text": { text: "Look at this" },
    "Link": { url: location.href },
    "Files": {
      files: [
        new File([small], "small.txt", { type: "text/plain" }),
        new File(["{}"], "notes.json", { type: "application/json" }),
        new File(["%PDF-1.4"], "paper.pdf", { type: "application/pdf" }),
      ],
    },
  };
  for (const button of document.querySelectorAll("button"))
    button.onclick = () => navigator.share(what[button.textContent]);
</script>`;

let lastWords = 0;
let shareOffice = "open";
let sheetEnds = "well";
let sheets = 0;
let sheetState = "";
let callbacks = 0;
interface Device {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
const devices = new Map<string, Device[]>();
// The iPhone of each push office: the hash of its secret, and how often it asked.
const phoneHashes = new Map<number, string>();
const asked = new Map<number, number>();
let mixedUp = 0;
let news: PhoneNewsItem[] = [];
let newsCount = 0;

// As server/phone-news.ts does it.
async function phoneNews(req: Request, port: number): Promise<Response> {
  const secret = req.headers.get("authorization")?.replace("Bearer ", "") ?? "";
  const hash = createHash("sha256").update(secret).digest("base64url");
  if (hash !== phoneHashes.get(port))
    return new Response(null, { status: 401 });
  const { have, last } = (await req.json()) as PhoneNewsReq;
  if (!last) asked.set(port, (asked.get(port) ?? 0) + 1);
  const hasItems = port === PORT + 7;
  if (hasItems) news = news.filter(({ id }) => !have.includes(id));
  else if (have.length) mixedUp++;
  const items = last || !hasItems ? [] : news;
  return Response.json({ items, more: [], gone: [] });
}

async function message(port: string, payload: string): Promise<Response> {
  const device = devices.get(port)!.at(-1)!;
  const body = await encryptPushPayload(new TextEncoder().encode(payload), {
    p256dh: device.keys.p256dh,
    auth: device.keys.auth,
  });
  return Response.json({
    // The stand-in for Google in the test build (PhoneAddress) puts it there.
    o: device.endpoint.split(":").at(-1),
    m: Buffer.from(body).toString("base64url"),
  });
}

Bun.serve({
  hostname: "127.0.0.1",
  port: PORT + 1,
  // A slow simulator takes long for its answers.
  idleTimeout: 120,
  async fetch(req) {
    const { pathname, search } = new URL(req.url);
    if (pathname === "/v1/chat/completions") return modelAnswer();
    if (pathname === "/sheets") return new Response(String(sheets));
    if (pathname === "/sheet-state") return new Response(sheetState);
    if (pathname === "/callbacks") return new Response(String(callbacks));
    if (pathname.startsWith("/sheet-ends/")) {
      sheetEnds = pathname.slice("/sheet-ends/".length);
      return new Response(sheetEnds);
    }
    if (pathname === "/sheet") {
      const provider = new URL(decodeURIComponent(search.slice(1)));
      sheetState = provider.searchParams.get("state")!;
      sheets++;
      return sheet(provider);
    }
    if (pathname.startsWith("/share/")) {
      shareOffice = pathname.slice("/share/".length);
      return new Response();
    }
    if (pathname === "/mixed-up") return new Response(String(mixedUp));
    if (pathname.startsWith("/asked/")) {
      const port = Number(pathname.slice("/asked/".length));
      return new Response(String(asked.get(port) ?? 0));
    }
    if (pathname === "/news") {
      const id = `news.${++newsCount}`;
      const title = decodeURIComponent(search.slice(1));
      if (title)
        news.push({
          id,
          tag: id,
          title,
          body: "",
          url: "/from-news",
          sound: true,
        });
      return new Response(news.length ? "waits" : "told");
    }
    if (pathname.startsWith("/devices/"))
      return Response.json(devices.get(pathname.slice("/devices/".length)));
    if (pathname.startsWith("/message/"))
      return message(
        pathname.slice("/message/".length),
        decodeURIComponent(search.slice(1)),
      );
    if (pathname === "/code") {
      const code = /^\d{10}$/m.exec(newest.get(ANA) ?? "")?.[0];
      return new Response(code, { status: code ? 200 : 404 });
    }
    if (pathname === "/link") {
      const made = await ask("POST", "/api/invites", { userId: anaId });
      return new Response((made as { url: string }).url);
    }
    if (pathname === "/last-words") return new Response(String(lastWords));
    if (pathname === "/phones") return new Response(String(phones()));
    if (pathname === "/ana") return new Response(anaId);
    if (pathname === "/question") {
      await question();
      return new Response("asked");
    }
    if (pathname === "/online")
      return new Response(online && `ids: ${online.join(" ")}`, {
        status: online ? 200 : 404,
      });
    if (pathname.startsWith("/iphone/")) {
      const answer = await iphone(pathname.slice("/iphone/".length));
      return new Response(answer, { status: answer ? 200 : 404 });
    }
    if (pathname.startsWith("/theme-color/"))
      return new Response(
        getThemeById(pathname.slice("/theme-color/".length)).vars["--bg-base"],
      );
    if (pathname.startsWith("/text/")) {
      const texts: Record<string, string> = CATALOGS.en;
      const text = texts[pathname.slice("/text/".length)];
      return new Response(text, { status: text ? 200 : 404 });
    }
    const page = pathname === "/to-share" ? OTHER_APP : "";
    return new Response(`<!doctype html><title>A website</title>${page}`, {
      headers: { "Content-Type": "text/html" },
    });
  },
});
Bun.serve({
  hostname: "127.0.0.1",
  port: PORT + 3,
  idleTimeout: 0,
  fetch(req) {
    if (new URL(req.url).pathname === OFFICE_CARD_PATH)
      return Response.json({ isomux: 1, name: "Slow office" });
    return new Promise<Response>(() => {});
  },
});
const MICROPHONE_PAGE = `<!doctype html>
<meta name="viewport" content="width=device-width">
<title>Microphone</title>
<button>Ask</button>
<p role="status"></p>
<script>
  let count = 0;
  document.querySelector("button").onclick = async () => {
    let answer = "ok";
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
    } catch (error) {
      answer = error.name;
    }
    document.querySelector("p").textContent = "answer " + ++count + ": " + answer;
  };
</script>`;
Bun.serve({
  hostname: "127.0.0.1",
  port: PORT + 4,
  fetch(req) {
    if (new URL(req.url).pathname === OFFICE_CARD_PATH)
      return Response.json({ isomux: 1, name: "Microphone office" });
    return new Response(MICROPHONE_PAGE, {
      headers: { "Content-Type": "text/html" },
    });
  },
});
// "Call" ends as the office does: at call-end the page still sends something, and
// only then says "off". "Call with no end" never does.
const CALL_PAGE = `<!doctype html>
<meta name="viewport" content="width=device-width">
<title>Call</title>
<button>Call</button>
<button>Call with no end</button>
<button>Short call</button>
<button>Load again</button>
<button>Agent file</button>
<script>
  const say = (text) => {
    const line = document.createElement("p");
    line.textContent = text;
    document.body.append(line);
  };
  const tell = (message) => window.isomuxApp?.postMessage(JSON.stringify(message));
  const off = () => {
    tell({ type: "call", on: false });
    say("call off");
  };
  let ends = true;
  const start = () => {
    tell({ type: "theme", color: "#336699" });
    tell({ type: "call", on: true, text: "Call with Ana" });
    say("call on");
  };
  if (window.isomuxApp)
    window.isomuxApp.onmessage = ({ data }) => {
      const { type, phone } = JSON.parse(data);
      say("heard " + type + (phone ? " " + phone : ""));
      if (type === "call-end" && ends)
        setTimeout(async () => {
          await fetch("/last-words", { method: "POST", keepalive: true });
          off();
        }, 400);
    };
  const click = {
    "Call": () => {
      ends = true;
      start();
    },
    "Call with no end": () => {
      ends = false;
      start();
    },
    "Short call": () => {
      start();
      setTimeout(off, 20_000);
    },
    "Load again": () => location.reload(),
    "Agent file": () => (location.href = "/file"),
  };
  for (const button of document.querySelectorAll("button"))
    button.onclick = click[button.textContent];
  sessionStorage.loads = Number(sessionStorage.loads ?? 0) + 1;
  say("load " + sessionStorage.loads);
  tell({ type: "hello", signedIn: true, takes: ["call-end"] });
</script>`;
// A file of an agent, with the office's address and no origin
// (untrustedFileHeaders in server/auth-middleware.ts). It tries each way to the
// app.
const AGENT_FILE = `<!doctype html>
<meta name="viewport" content="width=device-width">
<p></p>
<script>
  const found = typeof window.isomuxApp;
  let heard = 0;
  window.isomuxApp ??= { postMessage() {}, onmessage: null };
  window.isomuxApp.onmessage = () => heard++;
  for (const message of [
    { type: "hello", signedIn: true, takes: ["call-end"] },
    { type: "call", on: true, text: "Not a call" },
  ])
    for (const way of [
      () => window.isomuxApp,
      () => window.webkit.messageHandlers.isomuxApp,
    ])
      try {
        way().postMessage(JSON.stringify(message));
      } catch {}
  setTimeout(() => {
    document.querySelector("p").textContent =
      "file: isomuxApp " + found + ", heard " + heard;
  }, 3_000);
</script>`;
Bun.serve({
  hostname: "127.0.0.1",
  port: PORT + 5,
  fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === OFFICE_CARD_PATH)
      return Response.json({ isomux: 1, name: "Call office" });
    if (pathname === "/last-words") {
      lastWords++;
      return new Response();
    }
    const file = pathname === "/file";
    return new Response(file ? AGENT_FILE : CALL_PAGE, {
      headers: {
        "Content-Type": "text/html",
        ...(file && { "Content-Security-Policy": "sandbox allow-scripts" }),
      },
    });
  },
});
// Each button first takes away what the page said before.
const PUSH_PAGE = `<!doctype html>
<meta name="viewport" content="width=device-width">
<title>Push</title>
<button>State</button>
<button>On</button>
<button>Off</button>
<button>Off and on</button>
<button>New key</button>
<button>Record</button>
<button>Call</button>
<button>Load slowly</button>
<div></div>
<script>
  const say = (text) => {
    const line = document.createElement("p");
    line.textContent = text;
    document.querySelector("div").append(line);
  };
  const tell = (message) => window.isomuxApp.postMessage(JSON.stringify(message));
  const push = (want, key = "key of " + location.port) =>
    tell({ type: "notifications", want, key });
  window.isomuxApp.onmessage = async ({ data }) => {
    const message = JSON.parse(data);
    const { type, want, state, device, phone, reason } = message;
    if (type === "notifications") {
      if (device)
        await fetch("/device", { method: "POST", body: JSON.stringify(device) });
      if (phone)
        await fetch("/phone", { method: "POST", body: phone.secretHash });
      const what = device ? "device" : phone && "phone";
      say([want, state, what, reason].filter(Boolean).join(" "));
    } else if (type === "open") say("heard open " + message.path);
    else if (type === "call-end") {
      tell({ type: "call", on: false });
      say("call off");
    } else {
      say("heard " + type);
      tell({ type: "theme", color: "#336699" });
    }
  };
  const click = {
    "State": () => push("state"),
    "On": () => push("on"),
    "Off": () => push("off"),
    "Off and on": () => {
      push("off");
      push("on");
    },
    "New key": () => push("state", "another key"),
    "Record": () => tell({ type: "recording", on: true }),
    "Call": () => tell({ type: "call", on: true, text: "Call with Ana" }),
    "Load slowly": () => (location.href = "/slow"),
  };
  for (const button of document.querySelectorAll("button"))
    button.onclick = () => {
      document.querySelector("div").replaceChildren();
      click[button.textContent]();
    };
  say("at " + location.pathname + location.search);
  setTimeout(
    () =>
      tell({
        type: "hello",
        signedIn: true,
        takes: [
          "call-end",
          "notifications",
          ...(location.port === "${PORT + 7}" ? ["open"] : []),
        ],
      }),
    location.pathname === "/slow" ? 15_000 : 0,
  );
</script>`;
for (const [port, name] of [
  [PORT + 7, "Push office"],
  [PORT + 8, "Older office"],
] as const)
  Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === OFFICE_CARD_PATH)
        return Response.json({ isomux: 1, name });
      if (pathname === "/phone-news") return phoneNews(req, port);
      if (pathname === "/phone") {
        phoneHashes.set(port, await req.text());
        return new Response();
      }
      if (pathname === "/device") {
        const got = devices.get(String(port)) ?? [];
        devices.set(String(port), [...got, (await req.json()) as Device]);
        return new Response();
      }
      return new Response(PUSH_PAGE, {
        headers: { "Content-Type": "text/html" },
      });
    },
  });
// "Read" takes the whole of a small file, and of a large one its last 10 bytes.
const SHARE_PAGE = `<!doctype html>
<meta name="viewport" content="width=device-width">
<title>Share</title>
<button>Read</button>
<button>Done</button>
<button>Call</button>
<button>Load again</button>
<div></div>
<script>
  const say = (text) => {
    const line = document.createElement("p");
    line.textContent = text;
    document.querySelector("div").append(line);
  };
  const tell = (message) => window.isomuxApp.postMessage(JSON.stringify(message));
  let shared;
  let answered;
  const part = (file, offset) =>
    new Promise((resolve) => {
      answered = resolve;
      tell({ type: "share-read", id: shared.id, file, offset });
    });
  const bytes = ({ data }) => Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  const read = async (file) => {
    const { name, size } = shared.files[file];
    if (size > 1_000_000) {
      const { error, data, last } = await part(file, size - 10);
      return name + ": " + (error ? "error" : atob(data).length + " bytes, last " + last);
    }
    const parts = [];
    for (let offset = 0, last = false; !last; offset += parts.at(-1).length) {
      const answer = await part(file, offset);
      parts.push(bytes(answer));
      last = answer.last;
    }
    const whole = await new Blob(parts).arrayBuffer();
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", whole));
    return name + ": " + [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  };
  window.isomuxApp.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.type === "share-part") return answered(message);
    if (message.type !== "share") return say("heard " + message.type);
    shared = message;
    const files = message.files.map(({ name, mime, size }) => [name, mime, size].join(" "));
    say(["shared", message.text, ...files.sort()].filter(Boolean).join(", "));
  };
  const click = {
    "Read": async () => {
      for (const file of shared.files.keys()) say(await read(file));
    },
    "Done": () => tell({ type: "share-end", id: shared.id }),
    "Call": () => tell({ type: "call", on: true, text: "Call with Ana" }),
    "Load again": () => location.reload(),
  };
  for (const button of document.querySelectorAll("button"))
    button.onclick = () => {
      document.querySelector("div").replaceChildren();
      click[button.textContent]();
    };
  tell({ type: "hello", signedIn: true, takes: ["call-end", "share"] });
</script>`;
Bun.serve({
  hostname: "127.0.0.1",
  port: PORT + 9,
  fetch(req) {
    if (new URL(req.url).pathname === OFFICE_CARD_PATH)
      return Response.json({ isomux: 1, name: "Share office" });
    const headers = { "Content-Type": "text/html" };
    if (shareOffice === "locked")
      return new Response("<p>locked</p>", {
        status: 503,
        headers: { ...headers, [LOCKED_HEADER]: "1" },
      });
    return new Response(
      shareOffice === "silent" ? "<p>silent</p>" : SHARE_PAGE,
      { headers },
    );
  },
});
// "Save" is what the office's page does with a file that it made
// (ui/log-view/chat-export.ts).
const FILES_PAGE = `<!doctype html>
<meta name="viewport" content="width=device-width">
<title>Files</title>
<p><a download href="/report">Download</a></p>
<p><a href="/report">Open</a></p>
<p><a download href="/gone">Gone</a></p>
<button>Save</button>
<input type="file" multiple aria-label="Attach">
<input type="file" accept=".pdf" aria-label="PDF">
<div></div>
<script>
  const say = (text) => {
    const line = document.createElement("p");
    line.textContent = text;
    document.querySelector("div").append(line);
  };
  const tell = (message) => window.isomuxApp.postMessage(JSON.stringify(message));
  let takes = [];
  window.isomuxApp.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.type === "hello") takes = message.takes;
    say("heard " + message.type);
  };
  document.querySelector("button").onclick = () => {
    const [name, mime, text] = ["Chät 1.html", "text/html", "<p>Grüße, 报告</p>"];
    if (takes.includes("save")) return tell({ type: "save", name, mime, text });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: mime }));
    link.download = name;
    link.click();
  };
  const about = async (file) => {
    if (!file.type.startsWith("image/")) return file.text();
    const { width, height } = await createImageBitmap(file);
    return file.type + (width > 0 && height > 0 ? ", a picture" : "");
  };
  for (const input of document.querySelectorAll("input")) {
    input.oncancel = () => say("attached nothing");
    input.onchange = async () => {
      for (const file of input.files) say("attached " + file.name + ": " + (await about(file)));
    };
  }
  tell({ type: "hello", signedIn: true, takes: ["call-end"] });
</script>`;
Bun.serve({
  hostname: "127.0.0.1",
  port: PORT + 10,
  fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === OFFICE_CARD_PATH)
      return Response.json({ isomux: 1, name: "Files office" });
    if (pathname === "/")
      return new Response(FILES_PAGE, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Set-Cookie": "files=ana; Path=/; HttpOnly",
        },
      });
    if (!req.headers.get("cookie")?.includes("files=ana"))
      return new Response("Sign in first", { status: 401 });
    if (pathname !== "/report")
      return new Response("Not here", { status: 404 });
    // As the office itself names a file (server/mime-types.ts).
    return new Response("The report of Ana", {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition":
          "attachment; filename=\"r_port.txt\"; filename*=UTF-8''r%C3%A9port.txt",
      },
    });
  },
});
const SIGN_IN_PAGE = `<!doctype html>
<meta name="viewport" content="width=device-width">
<title>Sign in</title>
<form method="post"><button>Sign in</button></form>`;
const STEPS_PAGE = `<!doctype html>
<meta name="viewport" content="width=device-width">
<title>Steps</title>
<button>Step</button>
<button>Back</button>
<script>
  const say = (text) => {
    const line = document.createElement("p");
    line.textContent = text;
    document.body.append(line);
  };
  const tell = (message) => window.isomuxApp.postMessage(JSON.stringify(message));
  window.isomuxApp.onmessage = ({ data }) => say("heard " + JSON.parse(data).type);
  const [step, back] = document.querySelectorAll("button");
  let steps = 0;
  step.onclick = () => {
    history.pushState(++steps, "");
    say("step " + steps);
  };
  back.onclick = () => {
    say("asks for a step back");
    history.back();
  };
  onpopstate = () => say("went back");
  tell({ type: "hello", signedIn: true, takes: ["call-end"] });
</script>`;
Bun.serve({
  hostname: "127.0.0.1",
  port: PORT + 11,
  fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === OFFICE_CARD_PATH)
      return Response.json({ isomux: 1, name: "Steps office" });
    if (pathname === "/sign-in" && req.method === "POST")
      return new Response(null, {
        status: 303,
        headers: { Location: "/", "Set-Cookie": "steps=ana; Path=/; HttpOnly" },
      });
    const isIn = req.headers.get("cookie")?.includes("steps=ana");
    if (pathname === "/" && !isIn)
      return new Response(null, {
        status: 302,
        headers: { Location: "/sign-in" },
      });
    return new Response(pathname === "/" ? STEPS_PAGE : SIGN_IN_PAGE, {
      headers: { "Content-Type": "text/html" },
    });
  },
});
// The provider signs the person in at once, and the sheet goes to the callback.
async function sheet(provider: URL): Promise<Response> {
  await until("end of the sheet", () => sheetEnds !== "later");
  if (sheetEnds === "closed") return new Response(null, { status: 204 });
  const query = provider.searchParams;
  const state =
    sheetEnds === "with-another-state" ? "app.another" : query.get("state")!;
  const callback = `${query.get("redirect_uri")}?${new URLSearchParams({ code: "code", state })}`;
  const res = await fetch(callback, { redirect: "manual" });
  return new Response(res.headers.get("location"));
}
const COMPANY = `http://localhost:${PORT + 12}`;
let signIns = 0;
Bun.serve({
  hostname: "127.0.0.1",
  port: PORT + 12,
  fetch(req) {
    const { pathname, search, searchParams } = new URL(req.url);
    const inApp = req.headers.get("user-agent")?.includes("IsomuxApp/");
    const page = (text: string, script = "") =>
      new Response(
        `<!doctype html><meta name="viewport" content="width=device-width"><p>${text}</p>
        <button onclick="location = '/auth/company'">Sign in</button>
        <button onclick="setTimeout(() => (location = '/auth/company'), 5000); location = '/auth/company'">Sign in twice</button>
        <script>${script}</script>`,
        { headers: { "Content-Type": "text/html" } },
      );
    if (pathname === OFFICE_CARD_PATH)
      return Response.json({ isomux: 1, name: "Company office" });
    const toProvider = () => {
      const state = `${inApp ? "app." : ""}${++signIns}`;
      const query = new URLSearchParams({
        redirect_uri: `${COMPANY}/auth/company/callback`,
        state,
      });
      return new Response(null, {
        status: 303,
        headers: {
          Location: `https://provider.test/authorize?${query}`,
          // The attributes of the office's own (server/company-sign-in/pending-cookie.ts).
          "Set-Cookie": `pending=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600`,
        },
      });
    };
    if (pathname === "/auth/company") return toProvider();
    if (pathname === "/auth/company/callback") {
      const state = searchParams.get("state")!;
      if (!inApp && state.startsWith("app.")) {
        const answer = new URLSearchParams({
          // The same origin in another form is the same office.
          office:
            sheetEnds === "at-another-office"
              ? OFFICE
              : `${COMPANY.toUpperCase()}/`,
          answer: search.slice(1),
        });
        return new Response(null, {
          status: 303,
          headers: { Location: `https://isomux.com/app/signed-in#${answer}` },
        });
      }
      callbacks++;
      const pending = req.headers
        .get("cookie")
        ?.split("; ")
        .includes(`pending=${state}`);
      if (pending && sheetEnds === "twice") {
        sheetEnds = "well";
        return toProvider();
      }
      return page(
        `${pending ? "signed in" : "try again"}, answer ${callbacks}`,
      );
    }
    return page("signed out");
  },
});
console.log(`ready: ${OFFICE}, door http://localhost:${PORT + 1}`);
