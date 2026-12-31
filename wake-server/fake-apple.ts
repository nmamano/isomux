// Apple's push service for the tests: HTTP/2 without TLS, on this machine.
import type { AddressInfo } from "node:net";
import http2, {
  type IncomingHttpHeaders,
  type ServerHttp2Session,
  type ServerHttp2Stream,
} from "node:http2";

export interface FakePush {
  headers: IncomingHttpHeaders;
  body: string;
  /** Which connection it came on, from 0. */
  line: number;
}
/** What Apple says to a push: status and reason, or "silent" for no answer. */
export type FakeAnswer = { status: number; reason?: string } | "silent";

export interface FakeApple {
  origin: string;
  pushes: FakePush[];
  /** The most pushes that were on their way at the same time. */
  most: number;
  /** Connections since the start. */
  lines: number;
  answer: (push: FakePush) => FakeAnswer | Promise<FakeAnswer>;
  /** Tells each open connection to end, and lets its pushes finish. */
  goAway(): void;
  /** Cuts each open connection, with what is on its way. */
  cut(): void;
  stop(): Promise<void>;
}

/** One push at a time on a new connection, then `streams`, as Apple does it. */
export async function fakeApple(streams = 100): Promise<FakeApple> {
  const sessions = new Map<ServerHttp2Session, number>();
  let live = 0;
  const server = http2.createServer({ settings: { maxConcurrentStreams: 1 } });
  server.on("session", (session) => {
    sessions.set(session, apple.lines++);
    session.on("error", () => {});
    session.on("close", () => sessions.delete(session));
  });
  const answer = async (
    stream: ServerHttp2Stream,
    push: FakePush,
    session: ServerHttp2Session,
  ) => {
    const it = await apple.answer(push);
    if (it === "silent" || stream.destroyed) return;
    if (apple.pushes.find(({ line }) => line === push.line) === push)
      session.settings({ maxConcurrentStreams: streams });
    stream.respond({ ":status": it.status });
    stream.end(it.reason ? JSON.stringify({ reason: it.reason }) : "");
  };
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    const session = stream.session as ServerHttp2Session;
    const push = { headers, body: "", line: sessions.get(session)! };
    apple.pushes.push(push);
    apple.most = Math.max(apple.most, ++live);
    stream.on("error", () => {});
    stream.on("close", () => live--);
    stream.setEncoding("utf8");
    stream.on("data", (part: string) => (push.body += part));
    stream.on("end", () => void answer(stream, push, session));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const apple: FakeApple = {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    pushes: [],
    most: 0,
    lines: 0,
    answer: () => ({ status: 200 }),
    goAway: () => {
      for (const session of sessions.keys()) session.goaway(0, 2 ** 31 - 1);
    },
    cut: () => {
      for (const session of sessions.keys()) session.destroy();
    },
    stop: () => {
      apple.cut();
      return new Promise((done) => server.close(() => done()));
    },
  };
  return apple;
}
