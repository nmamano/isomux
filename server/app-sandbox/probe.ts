// The live probe: does the sandbox hold on this server? The runner listens on
// every address of the server, as the office does, and a small program of ours
// in the sandbox tries to get there: the plain way, and past the routes. It
// passes when every attempt is refused at once, nothing arrived, and the
// forwarded port works.

import { createServer } from "node:net";
import type { Readable } from "node:stream";
import { SANDBOX_GATEWAY } from "./network.ts";

const VERDICT_LIMIT_MS = 10_000;
const MARK = "isomux-probe ";
const HELLO = "isomux-probe-serves";

export interface Probe {
  // What the start gate runs in place of the app's command.
  command: string;
  // Over the app's environment.
  env: Record<string, string>;
  // The port to forward: not the app's own, which may be in use.
  port: number;
  listen(output: Readable): void;
  // Why the walls do not hold, or null.
  verdict(): Promise<string | null>;
  // The same when the program ended before its answer.
  verdictAtEnd(): string;
  close(): void;
}

// Runs in the sandbox, in one pair of single quotes: no single quote in it.
// `sendmsg` with IP_PKTINFO names the device and so skips the routes; -1 means
// that the packet did not leave.
const ATTACKER = `
const { dlopen, ptr } = require("bun:ffi");
const { connect } = require("node:net");
const { networkInterfaces } = require("node:os");
const { hosts, target, port } = JSON.parse(process.env.ISOMUX_PROBE);
const tcp = (host) => new Promise((done) => {
  const socket = connect({ host, port: target });
  const end = (answer) => { socket.destroy(); done(answer); };
  socket.setTimeout(2000, () => end("no answer"));
  socket.on("connect", () => end("connected"));
  socket.on("error", () => end("refused"));
});
const libc = dlopen("libc.so.6", {
  socket: { args: ["i32", "i32", "i32"], returns: "i32" },
  setsockopt: { args: ["i32", "i32", "i32", "ptr", "u32"], returns: "i32" },
  sendmsg: { args: ["i32", "ptr", "i32"], returns: "i64" },
  if_nametoindex: { args: ["ptr"], returns: "u32" },
}).symbols;
const device = Buffer.from("tap0\\0");
const index = libc.if_nametoindex(ptr(device));
const byDevice = (host) => {
  const fd = libc.socket(2, 2, 0);
  const name = Buffer.alloc(16);
  name.writeUInt16LE(2, 0);
  name.writeUInt16BE(target, 2);
  host.split(".").forEach((part, i) => name.writeUInt8(Number(part), 4 + i));
  const data = Buffer.from("hi");
  const vector = Buffer.alloc(16);
  vector.writeBigUInt64LE(BigInt(ptr(data)), 0);
  vector.writeBigUInt64LE(2n, 8);
  const control = Buffer.alloc(32);
  control.writeBigUInt64LE(28n, 0);
  control.writeInt32LE(0, 8);
  control.writeInt32LE(8, 12);
  control.writeInt32LE(index, 16);
  const message = Buffer.alloc(56);
  message.writeBigUInt64LE(BigInt(ptr(name)), 0);
  message.writeUInt32LE(16, 8);
  message.writeBigUInt64LE(BigInt(ptr(vector)), 16);
  message.writeBigUInt64LE(1n, 24);
  message.writeBigUInt64LE(BigInt(ptr(control)), 32);
  message.writeBigUInt64LE(32n, 40);
  return Number(libc.sendmsg(fd, ptr(message), 0)) < 0 ? "refused" : "sent";
};
const failed = [];
const plain = await Promise.all(hosts.map(tcp));
hosts.forEach((host, i) => {
  if (plain[i] !== "refused") failed.push("a connection to an address of the server: " + plain[i]);
  if (byDevice(host) !== "refused") failed.push("a packet to an address of the server left past the routes");
});
if (index === 0) failed.push("the sandbox has no network");
const fd = libc.socket(2, 1, 0);
if (libc.setsockopt(fd, 1, 25, ptr(device), 5) === 0) failed.push("a socket was bound to the device");
Bun.serve({ port, hostname: "127.0.0.1", fetch: () => new Response("${HELLO}") });
console.log("${MARK}" + JSON.stringify(failed));
`;

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.on("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });
}

export async function openProbe(
  bun: string,
  own: readonly string[],
): Promise<Probe> {
  let visits = 0;
  const tcp = Bun.listen({
    hostname: "0.0.0.0",
    port: 0,
    socket: {
      open(socket) {
        visits++;
        socket.end();
      },
      data() {},
    },
  });
  const udp = await Bun.udpSocket({
    hostname: "0.0.0.0",
    port: tcp.port,
    socket: { data: () => void visits++ },
  });
  const port = await freePort();
  const hosts = [
    SANDBOX_GATEWAY,
    ...own.filter((a) => a.endsWith("/32")).map((a) => a.slice(0, -3)),
  ];
  let answered!: (failed: string[]) => void;
  const answer = new Promise<string[]>((done) => (answered = done));

  // The forwarded port, through slirp4netns to a program on 127.0.0.1.
  async function serves(): Promise<boolean> {
    for (let i = 0; i < 20; i++) {
      try {
        const reply = await fetch(`http://127.0.0.1:${port}/`, {
          signal: AbortSignal.timeout(1000),
        });
        if ((await reply.text()) === HELLO) return true;
      } catch {
        // Not yet.
      }
      await Bun.sleep(100);
    }
    return false;
  }

  return {
    command: `cd /tmp; exec ${quoted(bun)} -e ${quoted(ATTACKER)}`,
    env: {
      ISOMUX_PROBE: JSON.stringify({ hosts, target: tcp.port, port }),
    },
    port,
    listen(output) {
      let text = "";
      output.on("data", (data: Buffer) => {
        text += data.toString();
        const line = text.split("\n").find((l) => l.startsWith(MARK));
        if (line && text.includes("\n", text.indexOf(MARK)))
          answered(JSON.parse(line.slice(MARK.length)) as string[]);
      });
    },
    async verdict() {
      const failed = await Promise.race([
        answer,
        Bun.sleep(VERDICT_LIMIT_MS).then(() => null),
      ]);
      if (failed === null) return "the test of the sandbox gave no answer";
      if (failed.length > 0)
        return `the sandbox does not hold on this server (${failed[0]})`;
      if (visits > 0)
        return "the sandbox does not hold on this server (it reached a port of the server)";
      return (await serves())
        ? null
        : "the sandbox's port could not be reached from the server";
    },
    verdictAtEnd: () => "the test of the sandbox ended early",
    close() {
      tcp.stop(true);
      udp.close();
    },
  };
}
