// The proof of a member's sandboxed app through their runner
// (member-app-proof.ts), with the production client on a runner that this file
// plays: the member controls theirs, so it can answer anything, or nothing.
// The same proof on the office's own systemd is in app-supervisor-isolation.test.ts.

import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunnerAgentHost } from "./agent-runner/client.ts";
import {
  createFrameDecoder,
  encodeData,
  encodeJson,
  FRAME_JSON,
  FRAME_STDOUT,
  type RunnerRequest,
} from "./agent-runner/frames.ts";
import { MEMBER_PROOF_MS, proveMemberApp } from "./member-app-proof.ts";

const UID = 4711;
const UNIT = "isomux-app-hello.service";
const READY = "/home/ann/.space/apps/units/hello.ready";
const ID = "0123456789abcdef0123456789abcdef";

interface Answers {
  // What `systemctl show` prints. "hangs": it started and never ends.
  // "silent": the runner takes the request and says nothing.
  show: string | "hangs" | "silent";
  code?: number;
  ready: string | null | "silent";
}
const shown = (active = "active", id = ID, unit = UNIT) =>
  `Id=${unit}\nActiveState=${active}\nInvocationID=${id}\n`;

let dir = "";
let server: Server | null = null;
const open = new Set<Socket>();
afterEach(async () => {
  for (const socket of open) socket.destroy();
  await new Promise<void>((done) =>
    server ? server.close(() => done()) : done(),
  );
  server = null;
  rmSync(dir, { recursive: true, force: true });
});

async function runner(answers: Answers) {
  dir = mkdtempSync(join(tmpdir(), "member-proof-"));
  const path = join(dir, "s");
  const requests: RunnerRequest[] = [];
  const answer = (socket: Socket, request: RunnerRequest) => {
    // The last frame of an operation ends its connection.
    const say = (...frames: Buffer[]) => socket.end(Buffer.concat(frames));
    if (request.op === "info")
      return say(
        encodeJson({
          type: "info",
          uid: UID,
          gid: UID,
          user: "ann",
          home: "/home/ann",
          env: { PATH: "/theirs", LEAK: "x" },
          bundleHash: null,
        }),
      );
    if (request.op === "spawn") {
      if (answers.show === "silent") return;
      socket.write(encodeJson({ type: "spawned", pid: 99 }));
      if (answers.show === "hangs") return;
      return say(
        ...encodeData(FRAME_STDOUT, Buffer.from(answers.show)),
        encodeJson({ type: "exit", code: answers.code ?? 0, signal: null }),
      );
    }
    if (request.op === "fs") {
      if (answers.ready === "silent") return;
      if (answers.ready === null)
        return say(
          encodeJson({ type: "error", code: "ENOENT", message: "gone" }),
        );
      return say(
        ...encodeData(FRAME_STDOUT, Buffer.from(answers.ready)),
        encodeJson({ type: "fs" }),
      );
    }
  };
  server = createServer((socket) => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
    socket.on("error", () => {});
    const decode = createFrameDecoder();
    socket.on("data", (chunk: Buffer) => {
      for (const frame of decode(chunk)) {
        if (frame.type !== FRAME_JSON) continue;
        const message = JSON.parse(frame.payload.toString());
        if (!("op" in message)) continue;
        requests.push(message as RunnerRequest);
        answer(socket, message as RunnerRequest);
      }
    });
  });
  await new Promise<void>((done) => server!.listen(path, done));
  const { host } = await RunnerAgentHost.connectMember(path, {
    userId: "u-ann",
    uid: UID,
    share: "/share/ann",
    readPeerUid: () => UID,
  });
  requests.length = 0;
  const prove = (limitMs?: number) =>
    proveMemberApp({
      host,
      uid: UID,
      unit: UNIT,
      readyFile: READY,
      ...(limitMs === undefined ? {} : { limitMs }),
    });
  return { prove, requests };
}

it("holds only for the run that wrote the ready file, and only for an answer it understands", async () => {
  const cases: [string, Answers, boolean][] = [
    ["this run", { show: shown(), ready: ID }, true],
    ["this run, with a line end", { show: shown(), ready: `${ID}\n` }, true],
    ["no ready file", { show: shown(), ready: null }, false],
    ["another run", { show: shown(), ready: ID.replace("0", "f") }, false],
    ["no id anywhere", { show: shown("active", ""), ready: "" }, false],
    ["a short id", { show: shown("active", "ab"), ready: "ab" }, false],
    ["starting", { show: shown("activating"), ready: ID }, false],
    ["stopping", { show: shown("deactivating"), ready: ID }, false],
    ["another unit", { show: shown("active", ID, "x"), ready: ID }, false],
    ["nothing said", { show: "", ready: ID }, false],
    ["systemctl failed", { show: shown(), code: 1, ready: ID }, false],
    [
      "a ready file with no end",
      { show: shown(), ready: `${ID}${" ".repeat(3 << 20)}` },
      false,
    ],
  ];
  for (const [what, answers, want] of cases) {
    const { prove } = await runner(answers);
    expect([what, await prove()]).toEqual([what, want]);
    await new Promise<void>((done) => server!.close(() => done()));
    server = null;
    rmSync(dir, { recursive: true, force: true });
  }
});

it("asks systemctl of the member's own manager, with that environment and no more", async () => {
  const { prove, requests } = await runner({ show: shown(), ready: ID });
  expect(await prove()).toBe(true);
  const [spawn] = requests.flatMap((r) => (r.op === "spawn" ? [r] : []));
  expect(spawn!.argv.slice(0, 3)).toEqual(["systemctl", "--user", "show"]);
  expect(spawn!.argv).toContain(UNIT);
  const env = { ...spawn!.env, ...spawn!.fullEnv };
  expect(env).toMatchObject({
    XDG_RUNTIME_DIR: `/run/user/${UID}`,
    DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${UID}/bus`,
  });
  // Their own PATH could name another systemctl.
  expect(env.PATH).not.toContain("theirs");
});

// A stranger's request starts one, and the next one 1.5 s later.
it("a runner that hangs costs the limit and leaves no connection open", async () => {
  expect(MEMBER_PROOF_MS).toBeLessThanOrEqual(2_000);
  for (const answers of [
    { show: "silent", ready: ID },
    { show: "hangs", ready: ID },
    { show: shown(), ready: "silent" },
  ] satisfies Answers[]) {
    const { prove, requests } = await runner(answers);
    const begin = performance.now();
    expect(await prove(150)).toBe(false);
    const took = performance.now() - begin;
    expect(took).toBeGreaterThan(100);
    expect(took).toBeLessThan(1_000);
    // The enabling condition: the runner was asked.
    expect(requests.length).toBeGreaterThan(0);
    for (let i = 0; i < 100 && open.size > 0; i++) await Bun.sleep(5);
    expect(open.size).toBe(0);
    await new Promise<void>((done) => server!.close(() => done()));
    server = null;
    rmSync(dir, { recursive: true, force: true });
  }
});

it("a runner that is gone is a no", async () => {
  const { prove } = await runner({ show: shown(), ready: ID });
  await new Promise<void>((done) => server!.close(() => done()));
  server = null;
  rmSync(dir, { recursive: true, force: true });
  expect(await prove()).toBe(false);
});
