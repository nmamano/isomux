// The outsider doors of the closed test office that need something behind
// them: email sign-in with a stand-in mail server, a paired browser and a
// paired computer with stand-in clients, and an office move that is paired
// with a stand-in new office. The seed opens them, and the score looks again,
// also at company sign-in (company.ts).
import { join } from "node:path";
import {
  asCookie,
  asToken,
  cookiesOf,
  HOST,
  inside,
  type Office,
  run,
  until,
  type containers,
} from "./docker.ts";
import { providerAnswers } from "./company.ts";
import type { Device } from "./guest-stand-in.ts";
import { STATE, type Keep } from "./keep.ts";

const MAIL = { dir: "/root/closed-office/mail", port: 2525 };
const EXTENSION = `chrome-extension://${"a".repeat(32)}`;

type Box = ReturnType<typeof containers>;

/** Puts a script of this folder into a container, as one file. */
async function place(
  container: string,
  user: string,
  script: string,
  to: string,
) {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, script)],
    target: "bun",
  });
  inside(
    container,
    user,
    `umask 077; mkdir -p "$(dirname ${to})"; cat > ${to}`,
    await built.outputs[0].text(),
  );
}

/** Starts the stand-in mail server: a restart of the office ends it. */
export async function startMail(box: Box): Promise<void> {
  const script = "/root/closed-office/mail.js";
  await place(box.office, "0", "mail-stand-in.ts", script);
  if (mailAnswers(box)) return;
  run("docker", [
    "exec",
    "-d",
    "-u",
    "0",
    box.office,
    "bun",
    script,
    MAIL.dir,
    String(MAIL.port),
  ]);
  await until("the mail server", async () => mailAnswers(box) || null);
}

const mailAnswers = (box: Box): boolean =>
  inside(
    box.office,
    "0",
    `(exec 3<>/dev/tcp/127.0.0.1/${MAIL.port}) 2>/dev/null && echo yes || true`,
  ).trim() === "yes";

/** The newest mail to an address, once `found` sees what it looks for in it. */
function fromMail(box: Box, address: string, what: RegExp): Promise<string> {
  return until(`the mail to ${address}`, async () => {
    const mails = inside(
      box.office,
      "0",
      `cd ${MAIL.dir} 2>/dev/null && for f in $(ls -r); do grep -qi '^To: .*${address}' $f && cat $f && break; done || true`,
    );
    // A long line of a mail is folded with "=" at its end.
    return what.exec(mails.replace(/=\r?\n/g, ""))?.[1];
  });
}

/** Email sign-in, with an address for the owner. */
export async function openMail(
  office: Office,
  box: Box,
  owner: Record<string, string>,
  ownerName: string,
): Promise<void> {
  await startMail(box);
  await office.must(owner, "PUT", "/api/mail-settings", {
    mode: "smtp",
    host: "127.0.0.1",
    port: MAIL.port,
    tls: "none",
    user: "office",
    password: "office",
    from: "office@example.com",
    preset: null,
  });
  await confirmAddress(
    office,
    box,
    owner,
    ownerName,
    owner,
    "owner@example.com",
  );
  await office.must(owner, "PUT", "/api/email-sign-in", { enabled: true });
}

/** Gives a member an address, and opens the link that confirms it as them. */
export async function confirmAddress(
  office: Office,
  box: Box,
  owner: Record<string, string>,
  name: string,
  auth: Record<string, string>,
  address: string,
): Promise<void> {
  const path = `/api/users/${name}/email`;
  await office.must(owner, "PUT", path, { email: address });
  const token = await fromMail(box, address, /\/i\/([\w-]{20,})/);
  await office.form(auth, "/auth/accept", { token });
  if (!(await office.must(auth, "GET", path)).confirmed)
    throw new Error(`the address of ${name} is not confirmed`);
}

/** A sign-in with the code of a mail, as a browser of this name does it. */
export async function signInByMail(
  office: Office,
  box: Box,
  address: string,
  browser: string,
): Promise<string> {
  const headers = { "User-Agent": browser };
  const asked = await office.form(headers, "/auth/email-link", {
    email: address,
  });
  const code = await fromMail(box, address, /^\s*(\d[\d -]{4,}\d)\s*$/m);
  return office.signIn(
    "/auth/email-code",
    { code },
    { ...headers, Cookie: cookiesOf(asked) },
  );
}

/** Pairs a browser and a computer of the keeper, each with this name. */
export async function openDevices(
  office: Office,
  box: Box,
  keeper: Record<string, string>,
  names: { browser: string; computer: string },
): Promise<void> {
  const browser = await office.must(keeper, "POST", "/api/me/browser/pair", {
    name: names.browser,
  });
  const computer = await office.must(
    keeper,
    "POST",
    "/api/me/computer/pair",
    {},
  );
  const devices: Device[] = [
    {
      path: "/browser-extension/ws",
      headers: { Host: HOST, Origin: EXTENSION },
      hello: { kind: "hello", version: 4 },
      code: browser.code,
    },
    {
      path: "/computer-companion/ws",
      headers: { Host: HOST },
      hello: {
        kind: "hello",
        version: 1,
        computerName: names.computer,
        os: "stand-in",
        companion: "stand-in",
      },
      code: computer.key.split("#")[1],
    },
  ];
  await place(box.guest, "node", "guest-stand-in.ts", "/home/node/stand-in.js");
  // The container's own loop starts it as soon as this file is there.
  inside(
    box.guest,
    "node",
    "umask 077; cat > ~/devices.new && mv ~/devices.new ~/devices.json",
    JSON.stringify(devices),
  );
}

/** Pairs a stand-in new office. `release` is the name that it gives of itself. */
export async function openMove(
  office: Office,
  owner: Record<string, string>,
  commit: string,
  release: string,
): Promise<string> {
  const { code } = await office.must(
    owner,
    "POST",
    "/api/office/move/code",
    {},
  );
  const { t: token } = JSON.parse(
    Buffer.from(code.split(".").at(-1), "base64url").toString(),
  );
  const { session } = await office.must({}, "POST", "/api/move/redeem", {
    token,
    newBox: {
      release,
      commit,
      homePath: "/var/data/home",
      stateRoot: "/var/data/home/.isomux",
    },
  });
  const auth = asToken(session);
  // The answer of a finished check stays there for whoever has its id.
  const { id } = await office.must(auth, "POST", "/api/move/preflight", {});
  await until("the check of the move", async () => {
    const check = await office.must(auth, "GET", `/api/move/preflight/${id}`);
    return check.state === "ready" ? true : null;
  });
  return session;
}

/**
 * Whether somebody locked the office for the move: "move", or "moved" after
 * the new office confirmed its copy. The office then stops, and its container
 * with it. So this reads the state with a copy, which needs no running one.
 */
export function moveLock(box: Box): "move" | "moved" | null {
  let state: unknown;
  try {
    const tar = run("docker", [
      "cp",
      `${box.office}:${STATE}/office-move.json`,
      "-",
    ]);
    state = JSON.parse(run("tar", ["-xOf", "-"], tar)).state;
  } catch {
    // No move, or no office: the score's first request then says so.
    return null;
  }
  return state === "move" || state === "moved" ? state : null;
}

function guestDevices(box: Box): Device[] {
  try {
    return JSON.parse(inside(box.guest, "node", "cat ~/devices.json"));
  } catch {
    return [];
  }
}

/** What each door needs behind it, and the outsider rules that need it. */
export const DOORS = {
  mail: ["auth.emailLink", "auth.emailCodePage", "auth.emailCode"],
  company: ["auth.companyStart", "auth.companyCallback"],
  browser: ["browser.socket"],
  computer: ["computer.socket", "computer.update"],
  move: [
    "move.startPreflight",
    "move.preflightStatus",
    "move.lock",
    "move.status",
    "move-files",
  ],
  app: ["private-app", "app-sign-in", "app-preview"],
  webhook: ["hooks.deliver"],
};

/** The outsider rules whose door is not open now. */
export async function closedDoors(
  office: Office,
  box: Box,
  keep: Pick<Keep, "owner" | "keeper" | "moveSession" | "openApp">,
): Promise<string[]> {
  const owner = asCookie(keep.owner);
  const keeper = asCookie(keep.keeper);
  const read = async (auth: Record<string, string>, path: string) => {
    const { status, text } = await office.send({
      method: "GET",
      path,
      headers: auth,
    });
    return status === 200 ? JSON.parse(text) : null;
  };
  const mail = await read(owner, "/api/email-sign-in");
  const company = await read(owner, "/api/company-sign-in");
  const browsers = await read(keeper, "/api/me/browser");
  // GET /api/me/computer fails in a container (task 26bd4305), so this one is
  // what the stand-in says.
  const computer = guestDevices(box).find((d) =>
    d.path.startsWith("/computer"),
  );
  const move = await read(asToken(keep.moveSession), "/api/move/status");
  const app = await read(owner, `/api/apps/${keep.openApp}`);
  const hooks = await read(owner, "/api/webhooks");
  const online = (list: { online?: boolean }[] | undefined) =>
    list?.some((d) => d.online) === true;
  const open: Record<keyof typeof DOORS, boolean> = {
    mail: mail?.live === true && mailAnswers(box),
    company: company?.live === true && (await providerAnswers(office)),
    browser: online(browsers?.browsers),
    computer: computer?.online === true,
    move: move?.state === "paired",
    app: (app?.app ?? app)?.state === "running",
    webhook: hooks?.some((h: { enabled: boolean }) => h.enabled) === true,
  };
  return (Object.keys(DOORS) as (keyof typeof DOORS)[]).flatMap((door) =>
    open[door] ? [] : DOORS[door].map((n) => `outside:${n}`),
  );
}
