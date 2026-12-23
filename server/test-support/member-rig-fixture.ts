// The office container of the member rig (member-rig.integration.test.ts):
// its boot with two members, and the calls the cases make on it. The members
// and cookies are set once by the boot, for the cases that share it.

import { spawnSync } from "child_process";
import { join } from "path";

const ROOT = join(import.meta.dir, "..", "..");
export const RIG = join(ROOT, "scripts", "split-rig.sh");
export const TAG = process.env.MEMBER_RIG_TAG ?? "isomux-member-rig";
export const PREFIX = `member-rig-${process.env.MEMBER_RIG_PREFIX ?? process.pid}`;
export const HOST = "office.example.com";
export const ORIGIN = `https://${HOST}`;
export const KEY = "member-rig-setup-key-0123456789abcdef";

export const STATE = "/var/data/home/.isomux";
export const MEMBERS = "/var/data/members";
export const OFFICE_UID = 1000;
export const ALICE = "alice";
export const BOB = "bob";
export const started: string[] = [];

export function run(cmd: string, args: string[], input?: string) {
  const r = spawnSync(cmd, args, { encoding: "utf8", input, cwd: ROOT });
  return { status: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

export function sh(name: string, user: string, command: string) {
  return run("docker", ["exec", "-u", user, name, "bash", "-c", command]);
}

export const root = (name: string, command: string) => sh(name, "0", command);

function start(suffix: string): string {
  const name = `${PREFIX}-${suffix}`;
  started.push(name);
  run("bash", [RIG, "stop", name]);
  const r = run("bash", [RIG, "start-member", name, TAG]);
  if (r.status !== 0) throw new Error(`rig start failed: ${r.err}`);
  return name;
}

// Wait until the office answers on its port and, once claimed, admin.sock
// is there; the time it took, in ms.
export async function office(
  name: string,
  status?: string,
  claimed = true,
): Promise<number> {
  const begin = Date.now();
  while (Date.now() - begin < 120_000) {
    const r = root(
      name,
      `${claimed ? `test -S ${STATE}/admin.sock && ` : ""}curl -s -o /dev/null -w '%{http_code}' -H 'Host: ${HOST}' http://127.0.0.1:10000/`,
    );
    if (r.status === 0 && r.out !== "000" && (!status || r.out === status))
      return Date.now() - begin;
    await Bun.sleep(250);
  }
  throw new Error(`${name}: the office did not come up`);
}

export async function claim(name: string): Promise<string> {
  await office(name, "200", false);
  const r = root(
    name,
    `curl -s -i -X POST http://127.0.0.1:10000/setup -H 'Host: ${HOST}' -H 'Origin: ${ORIGIN}' --data 'name=Owner&key=${KEY}'`,
  );
  const cookie = /set-cookie: (__Host-isomux_session_[0-9a-f]{12}=[^;]+)/i.exec(
    r.out,
  )?.[1];
  if (!cookie) throw new Error(`claim failed: ${r.out}`);
  await office(name, "401");
  return cookie;
}

export function api(
  name: string,
  cookie: string,
  method: string,
  path: string,
  body: unknown,
): Record<string, unknown> {
  const r = run(
    "docker",
    [
      "exec",
      "-i",
      name,
      "curl",
      "-s",
      "-X",
      method,
      `http://127.0.0.1:10000${path}`,
      "-H",
      `Host: ${HOST}`,
      "-H",
      `Origin: ${ORIGIN}`,
      "-H",
      `Cookie: ${cookie}`,
      "-H",
      "Content-Type: application/json",
      "--data-binary",
      "@-",
    ],
    JSON.stringify(body),
  );
  // A 204 has no body.
  return (r.out ? JSON.parse(r.out) : {}) as Record<string, unknown>;
}

export function member(
  name: string,
  cookie: string,
  who: string,
  allowedRooms: string[] = [],
): string {
  const made = api(name, cookie, "POST", "/api/users", {
    name: who,
    role: "member",
    allowedRooms,
  });
  return (made.user as { id: string }).id;
}

export const command = (name: string, ...args: string[]) =>
  run("docker", ["exec", "-u", "0", name, "isomux-member-user", ...args]);

export const uidOf = (name: string, user: string) =>
  Number(root(name, `id -u ${user}`).out.trim());

export async function waitFor(
  what: string,
  check: () => boolean,
  ms = 60_000,
): Promise<number> {
  const begin = Date.now();
  while (Date.now() - begin < ms) {
    if (check()) return Date.now() - begin;
    await Bun.sleep(250);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// The error code one user gets for one file operation, or "ok".
export function tryAs(name: string, user: string, op: string): string {
  return run(
    "docker",
    ["exec", "-i", "-u", user, name, "python3", "-"],
    `import os, socket
try:
    ${op}
    print("ok")
except OSError as error:
    import errno
    print(errno.errorcode[error.errno])`,
  ).out.trim();
}

// The container of the cases, its members and their cookies.
export let name: string;
export let cookie: string;
export let alice: string;
export let bob: string;
export let roomId: string;
export let aliceCookie = "";

export function setAliceCookie(value: string): void {
  aliceCookie = value;
}

export async function bootRig(): Promise<void> {
  name = start("main");
  cookie = await claim(name);
  // The office's Codex sign-in: a key in Variables signs no Codex agent in.
  // It holds no tokens, so a member's Codex gets no office login from it.
  const signIn = sh(
    name,
    String(OFFICE_UID),
    `mkdir -p ${STATE}/codex-home && printf '{}' > ${STATE}/codex-home/auth.json`,
  );
  if (signIn.status !== 0) throw new Error(`Codex sign-in: ${signIn.err}`);
  roomId = (
    api(name, cookie, "POST", "/api/rooms", { name: "Rig" }).room as {
      id: string;
    }
  ).id;
  alice = member(name, cookie, "Alice", [roomId]);
  bob = member(name, cookie, "Bob");
  for (const who of ["Alice", "Bob"]) {
    const r = command(name, "enable", who);
    if (r.status !== 0) throw new Error(`enable ${who}: ${r.err}`);
  }
}

// Slice 1c-ii-a: the move on enable. A member's agents run as the office
// first; enable moves their conversations into their space.
export const cookieOf = (memberId: string, who: string): string => {
  const invite = api(name, cookie, "POST", "/api/invites", {
    userId: memberId,
  });
  const token = /\/i\/([^/?#"\s]+)/.exec(JSON.stringify(invite))?.[1];
  if (!token) throw new Error(`no invite for ${who}`);
  const accepted = root(
    name,
    `curl -s -i -X POST http://127.0.0.1:10000/auth/accept -H 'Host: ${HOST}' -H 'Origin: ${ORIGIN}' --data-urlencode 'token=${token}' --data-urlencode 'name=${who}'`,
  );
  const found = /set-cookie: (__Host-isomux_session_[0-9a-f]{12}=[^;]+)/i.exec(
    accepted.out,
  )?.[1];
  if (!found) throw new Error(`no cookie for ${who}`);
  return found;
};
export const reportsOf = async (agentId: string, count: number) => {
  const deadline = Date.now() + 90_000;
  for (;;) {
    const found = root(name, `cat ${STATE}/logs/${agentId}/*.jsonl 2>/dev/null`)
      .out.split("\n")
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line) as {
            kind: string;
            content: string;
            timestamp: number;
          },
      )
      .filter(
        (l) =>
          l.kind === "text" &&
          typeof l.content === "string" &&
          l.content.startsWith("RIG_REPORT "),
      )
      // An agent's log is one file per session: order by time, not file.
      .sort((a, b) => a.timestamp - b.timestamp)
      .map(
        (l) =>
          JSON.parse(l.content.slice("RIG_REPORT ".length)) as Record<
            string,
            unknown
          >,
      );
    if (found.length >= count || Date.now() > deadline) return found;
    await Bun.sleep(250);
  }
};
