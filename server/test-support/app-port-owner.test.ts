// Who listens on an app's port (app-port-owner.ts, slice 3b of task
// b94dfd25). The relay sends a request, and the app's proxy secret, only
// when every listening socket on the app's port belongs to the uid that runs
// the app, and one accepts 127.0.0.1. The properties:
// - the rule: another uid on any address of the port refuses, a v4-mapped
//   or wildcard socket of the owner covers 127.0.0.1, no covering socket
//   refuses;
// - the socket tables are read at every request, never held;
// - a table that cannot be read refuses;
// - the kernel's two sources (sock_diag and /proc) agree on a real socket;
// - through the office: an isolated member's app whose port is held by
//   another uid gets no request, and the same app on her uid is relayed.
import { afterEach, describe, expect, it } from "bun:test";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createAppPortCheck,
  describePortHolders,
  parseListeners,
  portOwnerVerdict,
  readListeners,
  type PortListener,
  type ProcReader,
} from "../app-port-owner.ts";
import {
  NAVIGATION_HEADERS,
  HTTPS_ORIGIN,
  appHost,
  raw,
  signIn,
  withAppCookie,
  wsConnect,
  TEST_APP_RESPONSE_HEADERS,
} from "./app-host-test-kit.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import { appRegistry } from "../app-registry.ts";
import { buildPublicOrigin } from "../auth.ts";
import { getUserByName, updateUserById } from "../users.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";
import { fakeMemberAppSupervisor } from "./fake-member-runner.ts";
import type { AgentInfo } from "../../shared/types.ts";

const OWNER = 4711;
const OTHER = 4712;
const PORT = 21005;
const row = (
  address: string,
  uid: number,
  port = PORT,
  inode = 0,
): PortListener => ({
  address,
  port,
  uid,
  inode,
});

describe("the rule", () => {
  // MUTANT: only the most specific row counts (dies on the wildcard rows).
  it("refuses another uid on any address of the port, next to the owner's 127.0.0.1", () => {
    const verdicts = ["0.0.0.0", "::", "::ffff:127.0.0.1", "10.0.0.5"].map(
      (other) =>
        portOwnerVerdict(
          [row("127.0.0.1", OWNER), row(other, OTHER)],
          PORT,
          OWNER,
        ).ok,
    );
    expect(verdicts).toEqual([false, false, false, false]);
  });

  it("relays a port the owner holds on 127.0.0.1, the wildcards or v4-mapped", () => {
    const verdicts = [
      "127.0.0.1",
      "0.0.0.0",
      "::",
      "::ffff:127.0.0.1",
      "::ffff:0.0.0.0",
    ].map((address) => portOwnerVerdict([row(address, OWNER)], PORT, OWNER).ok);
    expect(verdicts).toEqual([true, true, true, true, true]);
  });

  it("refuses when no socket of the owner accepts 127.0.0.1, or the uid is not known", () => {
    expect([
      portOwnerVerdict([], PORT, OWNER).ok,
      portOwnerVerdict([row("10.0.0.5", OWNER)], PORT, OWNER).ok,
      portOwnerVerdict([row("127.0.0.1", OWNER)], PORT, null).ok,
      // Another port's sockets do not count, either way.
      portOwnerVerdict(
        [row("127.0.0.1", OWNER), row("127.0.0.1", OTHER, PORT + 1)],
        PORT,
        OWNER,
      ).ok,
    ]).toEqual([false, false, false, true]);
  });

  it("reads LISTEN rows of /proc/net/tcp and tcp6, with their addresses, uids and inodes", () => {
    const header =
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
    // 127.0.0.1:21005 LISTEN uid 4711; 0.0.0.0:21005 ESTABLISHED (not a
    // listener); [::ffff:127.0.0.1]:21005 LISTEN uid 4712.
    const tcp = [
      header,
      "   0: 0100007F:520D 00000000:0000 0A 00000000:00000000 00:00000000 00000000  4711        0 90001 1 0 100 0 0 10 0",
      "   1: 00000000:520D 0100007F:9C40 01 00000000:00000000 00:00000000 00000000  4712        0 2 1 0 100 0 0 10 0",
    ].join("\n");
    const tcp6 = [
      header,
      "   0: 0000000000000000FFFF00000100007F:520D 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  4712        0 90003 1 0 100 0 0 10 0",
    ].join("\n");
    expect([...parseListeners(tcp), ...parseListeners(tcp6)]).toEqual([
      row("127.0.0.1", OWNER, PORT, 90001),
      row("::ffff:127.0.0.1", OTHER, PORT, 90003),
    ]);
  });
});

describe("the check at each request", () => {
  const table = (uid: number) =>
    `header\n   0: 0100007F:520D 00000000:0000 0A 00000000:00000000 00:00000000 00000000 ${uid} 0 1 1 0 100 0 0 10 0\n`;

  // MUTANT: the check holds its first answer (dies on the second request).
  it("asks the tables again for every request: a socket that changes hands is refused at once", () => {
    let uid = OWNER;
    const check = createAppPortCheck({
      appUid: () => OWNER,
      platform: "linux",
      anyIsolated: () => true,
      read: (path) => (path.endsWith("tcp") ? table(uid) : "header\n"),
      log: () => {},
    });
    const app = { name: "hello", port: PORT };
    const first = check(app).ok;
    uid = OTHER;
    expect([first, check(app).ok]).toEqual([true, false]);
  });

  it("refuses when the tables cannot be read", () => {
    const check = createAppPortCheck({
      appUid: () => OWNER,
      platform: "linux",
      anyIsolated: () => true,
      read: () => {
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      },
      log: () => {},
    });
    expect(check({ name: "hello", port: PORT }).ok).toBe(false);
  });

  it("finds a real listening socket with this process's uid, in sock_diag and in /proc alike", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response("x"),
    });
    try {
      const port = server.port!;
      const mine = (rows: PortListener[] | null) =>
        (rows ?? []).filter((r) => r.port === port);
      const diag = mine(readListeners());
      const proc = mine(readListeners((path) => readFileSync(path, "utf8")));
      // The inode is the one this process's fd links to: the kernel's own
      // name for the socket, in both sources.
      const inodes = new Set(
        readdirSync("/proc/self/fd").flatMap((fd) => {
          try {
            const m = /^socket:\[(\d+)\]$/.exec(
              readlinkSync(`/proc/self/fd/${fd}`),
            );
            return m ? [Number(m[1])] : [];
          } catch {
            return [];
          }
        }),
      );
      const inode = diag[0]?.inode ?? -1;
      expect(inodes.has(inode)).toBe(true);
      expect([diag, proc]).toEqual([
        [row("127.0.0.1", process.getuid!(), port, inode)],
        [row("127.0.0.1", process.getuid!(), port, inode)],
      ]);
    } finally {
      void server.stop(true);
    }
  });
});

// Through the office: the front door, the app host, the relay and the
// router's appUid. Alice is isolated; her app's host says her uid, and the
// app itself listens as this process (the office's uid): the squat.
describe("the relay to an isolated member's app", () => {
  let server: TestServer | null = null;
  let iso: IsolatedMember | null = null;
  let app: ReturnType<typeof Bun.serve> | null = null;
  const dirs: string[] = [];
  afterEach(async () => {
    void app?.stop(true);
    app = null;
    await server?.stop();
    server = null;
    iso?.dispose();
    iso = null;
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  async function aliceApp(hostUid: number) {
    const opts = {
      startServer: {
        memberAppSupervisor: fakeMemberAppSupervisor({ uid: hostUid }),
      },
    };
    const first = await startTestServer(opts);
    server = first;
    const owner = await first.seedOwner("Morgan");
    const r = await first.http("/api/office/access", {
      method: "PUT",
      rawSessionId: owner.rawSessionId,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        externalAccess: true,
        publicOrigin: HTTPS_ORIGIN,
      }),
    });
    if (r.status !== 200) throw new Error(`access PUT failed: ${r.status}`);
    const srv = await first.restart();
    server = srv;
    if (buildPublicOrigin().origin !== HTTPS_ORIGIN)
      throw new Error("expected the HTTPS origin after restart");
    const alice = await srv.seedMember("PortAlice");
    const aliceId = getUserByName("PortAlice")!.id;
    const room = srv.agentManager.getRooms()[0]!.id;
    if (!updateUserById(aliceId, { allowedRooms: [room] }).ok)
      throw new Error("allowedRooms");
    iso = await isolateMember(aliceId);
    const cwd = mkdtempSync(join(tmpdir(), "port-owner-"));
    dirs.push(cwd);
    const agent = (await srv.agentManager.spawn(
      "Alice app bot",
      cwd,
      "default",
      undefined,
      undefined,
      room,
      undefined,
      undefined,
      undefined,
      "PortAlice",
      "claude",
      undefined,
      aliceId,
    )) as AgentInfo;
    const token = mintAgentToken(agent.id, aliceId);
    const reg = await srv.http("/api/apps", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "alice-app",
        command: "bun run serve.ts",
        memoryMb: 256,
        cpus: 0.5,
        cwd,
      }),
    });
    if (reg.status !== 201)
      throw new Error(`register: ${reg.status} ${await reg.text()}`);
    const record = appRegistry.get("alice-app")!;
    const seen: string[] = [];
    app = Bun.serve({
      port: record.port,
      hostname: "127.0.0.1",
      fetch(req) {
        seen.push(new URL(req.url).pathname);
        return new Response("the app", { headers: TEST_APP_RESPONSE_HEADERS });
      },
    });
    const cookie = await signIn(srv, record.hostLabel, alice.rawSessionId);
    const res = await raw(srv.port, {
      host: appHost(record.hostLabel),
      path: "/page",
      headers: { ...NAVIGATION_HEADERS, ...withAppCookie(cookie) },
    });
    const ws = await wsConnect(srv.port, {
      host: appHost(record.hostLabel),
      path: "/ws",
      cookie,
    });
    if (ws.ok) ws.client.drop();
    return {
      res,
      ws: ws.ok ? 101 : ws.response.status,
      seen,
      owner: record.userId === aliceId,
    };
  }

  // MUTANT: relayToApp or relayWsToApp without proveAppPortOwner (dies
  // on that leg's status and on what the app saw).
  it("sends nothing to a port that another uid holds, on HTTP or a WebSocket upgrade", async () => {
    const got = await aliceApp(process.getuid!() + 1);
    expect([got.owner, got.res.status, got.ws, got.seen]).toEqual([
      true,
      502,
      502,
      [],
    ]);
  });

  it("relays the same app when its port is held by her uid", async () => {
    const got = await aliceApp(process.getuid!());
    // The app answers the upgrade with a page, so the upgrade fails after
    // it reached the app.
    expect([got.owner, got.res.status, got.seen]).toEqual([
      true,
      200,
      ["/page", "/ws"],
    ]);
  });
});

// describePortHolders (task 542e81ed): for a failed app whose port still
// has a listener, a sentence that names the process outside the app that
// holds it. The properties:
// - the holder is the process whose fd IS the port's socket (by inode), not
//   the first process that has some socket; pids are tried in ascending
//   order and the first match is named;
// - only processes of the listener's uid are scanned, and none at all when
//   the listener's uid is another user's and the office is not root: the
//   sentence then gives the uid;
// - a holder whose fds cannot be read gives the uid sentence;
// - the process name is the holder's choice (prctl): control characters
//   never reach the sentence;
// - no listener on the port, or tables that cannot be read: no sentence;
// - on the real kernel: a real listener in a child process is named by pid
//   and name.
describe("describePortHolders", () => {
  const OWN = 4711;
  const FOREIGN = 4712;
  // One /proc/net/tcp row on 127.0.0.1:<port>.
  const line = (port: number, uid: number, inode: number, state = "0A") =>
    `   0: 0100007F:${port.toString(16).toUpperCase().padStart(4, "0")} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000 ${uid} 0 ${inode} 1 0 100 0 0 10 0`;
  const tables =
    (v4: string[], v6: string[] = []) =>
    (path: string) =>
      path.endsWith("tcp6")
        ? ["header", ...v6].join("\n")
        : ["header", ...v4].join("\n");

  interface FakeProc {
    uid: number;
    links: string[] | "unreadable";
    comm: string | null;
  }
  function proc(procs: Record<number, FakeProc>) {
    const scanned: number[] = [];
    const reader: ProcReader = {
      // Not in order: the scan order is the code's to choose.
      pids: () =>
        Object.keys(procs)
          .map(Number)
          .sort((a, b) => b - a),
      uidOf: (pid) => procs[pid]?.uid ?? null,
      fdLinks: (pid) => {
        scanned.push(pid);
        const links = procs[pid]?.links;
        if (links === undefined || links === "unreadable")
          throw Object.assign(new Error("denied"), { code: "EACCES" });
        return links;
      },
      comm: (pid) => procs[pid]?.comm ?? null,
    };
    return { reader, scanned };
  }
  const named = (sentence: string | undefined, pid: number) =>
    new RegExp(`\\b${pid}\\b`).test(sentence ?? "");

  // MUTANT: match any "socket:[" link (dies: names 100, which holds the
  // other port's socket). MUTANT: scan in /proc's order, not ascending
  // (dies: names 300, a fork that shares the socket). MUTANT: read the fds
  // of every uid (dies on `scanned`: 150 is another user's process).
  it("names the lowest pid of the listener's uid whose fd is the port's socket", () => {
    const { reader, scanned } = proc({
      100: { uid: OWN, links: ["socket:[111]", "pipe:[9]"], comm: "otherport" },
      150: { uid: FOREIGN, links: ["socket:[222]"], comm: "foreigner" },
      200: { uid: OWN, links: ["/dev/null", "socket:[222]"], comm: "holder" },
      300: { uid: OWN, links: ["socket:[222]"], comm: "forked" },
    });
    const got = describePortHolders([{ name: "late", port: 4123 }], {
      read: tables([line(4123, OWN, 222), line(4124, OWN, 111)]),
      proc: reader,
      ownUid: OWN,
    });
    const sentence = got.get("late");
    expect([
      named(sentence, 200),
      named(sentence, 100),
      named(sentence, 150),
      named(sentence, 300),
    ]).toEqual([true, false, false, false]);
    expect(sentence).toContain("holder");
    expect(scanned.includes(150)).toBe(false);
  });

  it("finds a holder on an IPv6 socket, and answers each app for its own port", () => {
    const { reader } = proc({
      200: { uid: OWN, links: ["socket:[333]"], comm: "v6holder" },
    });
    const v6 =
      "   0: 00000000000000000000000000000000:1F41 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000 4711 0 333 1 0 100 0 0 10 0";
    const got = describePortHolders(
      [
        { name: "six", port: 0x1f41 },
        { name: "free", port: 4125 },
      ],
      { read: tables([], [v6]), proc: reader, ownUid: OWN },
    );
    expect([...got.keys()]).toEqual(["six"]);
    expect(got.get("six")).toContain("v6holder");
  });

  // MUTANT: count a socket that is not in LISTEN (dies: "free" gets a
  // sentence).
  it("gives no sentence for a port with no listener, an ESTABLISHED socket included", () => {
    const { reader, scanned } = proc({
      200: { uid: OWN, links: ["socket:[444]"], comm: "client" },
    });
    const got = describePortHolders([{ name: "free", port: 4125 }], {
      read: tables([line(4125, OWN, 444, "01")]),
      proc: reader,
      ownUid: OWN,
    });
    expect([got.size, scanned]).toEqual([0, []]);
  });

  // MUTANT: scan for a foreign listener too (dies on `scanned` and on the
  // pid in the sentence).
  it("names only the OS user of a listener that is another user's, without a scan", () => {
    const { reader, scanned } = proc({
      500: { uid: FOREIGN, links: ["socket:[555]"], comm: "squatter" },
    });
    const sentence = describePortHolders([{ name: "late", port: 4123 }], {
      read: tables([line(4123, FOREIGN, 555)]),
      proc: reader,
      ownUid: OWN,
    }).get("late");
    expect(scanned).toEqual([]);
    expect([named(sentence, FOREIGN), named(sentence, 500)]).toEqual([
      true,
      false,
    ]);
  });

  // MUTANT: skip the scan for every foreign uid, root included (dies: no
  // pid named).
  it("as root, names the pid of another user's listener", () => {
    const { reader } = proc({
      500: { uid: FOREIGN, links: ["socket:[555]"], comm: "squatter" },
    });
    const sentence = describePortHolders([{ name: "late", port: 4123 }], {
      read: tables([line(4123, FOREIGN, 555)]),
      proc: reader,
      ownUid: 0,
    }).get("late");
    expect(named(sentence, 500)).toBe(true);
    expect(sentence).toContain("squatter");
  });

  // MUTANT: let a throw from fdLinks escape (dies: the call throws).
  // MUTANT: no uid sentence when no pid is found (dies: undefined).
  it("gives the uid when the holder's fds cannot be read", () => {
    const { reader } = proc({
      600: { uid: OWN, links: "unreadable", comm: "hidden" },
    });
    const sentence = describePortHolders([{ name: "late", port: 4123 }], {
      read: tables([line(4123, OWN, 666)]),
      proc: reader,
      ownUid: OWN,
    }).get("late");
    expect([named(sentence, OWN), named(sentence, 600)]).toEqual([true, false]);
  });

  // MUTANT: put comm in the sentence as it is (dies on the control
  // characters).
  it("keeps control characters of the process name out of the sentence", () => {
    const { reader } = proc({
      200: {
        uid: OWN,
        links: ["socket:[222]"],
        comm: "ev\nil\u001b[31m\u007f\u0085x\n",
      },
    });
    const sentence = describePortHolders([{ name: "late", port: 4123 }], {
      read: tables([line(4123, OWN, 222)]),
      proc: reader,
      ownUid: OWN,
    }).get("late");
    expect(named(sentence, 200)).toBe(true);
    // eslint-disable-next-line no-control-regex
    expect(/[\u0000-\u001f\u007f-\u009f]/.test(sentence ?? "x\n")).toBe(false);
  });

  it("names the pid when its name cannot be read", () => {
    const { reader } = proc({
      200: { uid: OWN, links: ["socket:[222]"], comm: null },
    });
    const sentence = describePortHolders([{ name: "late", port: 4123 }], {
      read: tables([line(4123, OWN, 222)]),
      proc: reader,
      ownUid: OWN,
    }).get("late");
    expect(named(sentence, 200)).toBe(true);
  });

  it("gives no sentence when the socket tables cannot be read", () => {
    const { reader, scanned } = proc({
      200: { uid: OWN, links: ["socket:[222]"], comm: "holder" },
    });
    const got = describePortHolders([{ name: "late", port: 4123 }], {
      read: () => {
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      },
      proc: reader,
      ownUid: OWN,
    });
    expect([got.size, scanned]).toEqual([0, []]);
  });

  // The real kernel, the real /proc: the case of the 12-07 restore, a
  // process outside the app that listens on its port. Two children of this
  // uid listen, each on its own port. The one with the lower pid is the
  // decoy, so some lower pid of this uid always holds a socket, and a holder
  // found by "has a socket" names the wrong process. Pids wrap, so the
  // target is picked by pid, never by spawn order.
  it("names a real listener in another process by its pid and name", async () => {
    const own = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data() {} },
    });
    const spawnListener = () =>
      Bun.spawn(
        [
          process.execPath,
          "-e",
          "const s = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } }); console.log(s.port); setInterval(() => {}, 1000);",
        ],
        { stdout: "pipe", stderr: "ignore" },
      );
    const portOf = async (child: ReturnType<typeof spawnListener>) => {
      const reader = child.stdout.getReader();
      let out = "";
      while (!out.includes("\n")) {
        const { value, done } = await reader.read();
        if (done) break;
        out += new TextDecoder().decode(value);
      }
      reader.releaseLock();
      return Number(out.trim());
    };
    const children = [spawnListener(), spawnListener()];
    try {
      const ports = await Promise.all(children.map(portOf));
      const [decoy, target] = children
        .map((child, i) => ({ pid: child.pid, port: ports[i] }))
        .sort((a, b) => a.pid - b.pid);
      expect([decoy.port > 0, target.port > 0]).toEqual([true, true]);
      // The decoy holds a listener of this uid: the condition that makes a
      // "has a socket" holder wrong. Read from the kernel, not through the
      // scan under test.
      const decoyRow = (readListeners() ?? []).find(
        (row) => row.port === decoy.port,
      );
      const decoySockets = readdirSync(`/proc/${decoy.pid}/fd`).map((fd) => {
        try {
          return readlinkSync(`/proc/${decoy.pid}/fd/${fd}`);
        } catch {
          return "";
        }
      });
      expect([
        decoyRow?.uid,
        decoySockets.includes(`socket:[${decoyRow?.inode}]`),
      ]).toEqual([process.getuid!(), true]);
      const comm = readFileSync(`/proc/${target.pid}/comm`, "utf8").trim();
      const sentence = describePortHolders([
        { name: "late", port: target.port },
      ]).get("late");
      expect([
        named(sentence, target.pid),
        named(sentence, decoy.pid),
        named(sentence, process.pid),
      ]).toEqual([true, false, false]);
      expect(sentence).toContain(comm);
    } finally {
      for (const child of children) child.kill();
      await Promise.all(children.map((child) => child.exited));
      own.stop(true);
    }
  });
});
