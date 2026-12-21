// The prompt frames on the companion's socket (task 1557fc23): a card answer
// reaches the core only from an office that let this computer in, the open
// prompts go again on each socket it lets in, and a prompt frame never goes
// on a socket it has not let in.
import { test, expect, afterEach } from "bun:test";
import type { Server, ServerWebSocket } from "bun";
import { connect, type OfficeConnection } from "./office";
import {
  COMPUTER_SOCKET_PATH,
  type ComputerPromptAnswer,
  type ComputerPromptOpened,
} from "../shared/computer-protocol";

type Frame = Record<string, unknown>;
const asFrame = (f: ComputerPromptOpened): Frame => ({ ...f });
let server: Server<unknown> | undefined;
let connection: OfficeConnection | undefined;
afterEach(() => {
  connection?.close();
  connection = undefined;
  void server?.stop(true);
  server = undefined;
});

function fakeOffice() {
  const sockets: { ws: ServerWebSocket<unknown>; frames: Frame[] }[] = [];
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      if (
        new URL(req.url).pathname === COMPUTER_SOCKET_PATH &&
        srv.upgrade(req, { data: undefined })
      )
        return undefined;
      return new Response("no", { status: 404 });
    },
    websocket: {
      open(ws) {
        sockets.push({ ws, frames: [] });
      },
      message(ws, data) {
        sockets.find((s) => s.ws === ws)!.frames.push(JSON.parse(String(data)));
      },
    },
  });
  const url = `ws://127.0.0.1:${server.port}${COMPUTER_SOCKET_PATH}`;
  const until = async <T>(get: () => T | undefined, what: string) => {
    for (let i = 0; i < 400; i++) {
      const v = get();
      if (v !== undefined) return v;
      await Bun.sleep(5);
    }
    throw new Error("timed out waiting for " + what);
  };
  const send = (i: number, frame: Frame) =>
    sockets[i].ws.send(JSON.stringify(frame));
  const of = (i: number, kind: string) =>
    (sockets[i]?.frames ?? []).filter((f) => f.kind === kind);
  return { url, sockets, until, send, of };
}

const hello = { companion: "0.1.0", os: "windows 11", computerName: "Laptop" };
const card = (id: string): ComputerPromptOpened => ({
  kind: "prompt",
  id,
  agent: { id: "agent-1", name: "Helper" },
  app: { name: "Calculator", whole: false },
});
// A ping answered proves every frame sent before it was read.
const drained = async (office: ReturnType<typeof fakeOffice>, i: number) => {
  const before = office.of(i, "pong").length;
  office.send(i, { kind: "ping" });
  await office.until(
    () => (office.of(i, "pong").length > before ? true : undefined),
    "pong",
  );
};

test("a card answer reaches the core only after the office let the socket in, and only in the frame's own shape", async () => {
  const office = fakeOffice();
  const answers: [string, ComputerPromptAnswer][] = [];
  connection = connect(
    office.url,
    { credential: "C".repeat(43) },
    () => Promise.reject(new Error("no calls")),
    hello,
    {
      promptAnswer: (id, answer) => answers.push([id, answer]),
      reconnectMs: 20,
    },
  );
  await office.until(() => office.of(0, "hello")[0], "hello");
  // Before "ready": not the office this companion is paired with yet.
  office.send(0, { kind: "promptAnswer", id: "p1", answer: "always" });
  await drained(office, 0);
  expect(answers).toEqual([]);

  office.send(0, { kind: "ready" });
  for (const bad of [
    { kind: "promptAnswer", id: "p1", answer: "Always" },
    { kind: "promptAnswer", id: "p1", answer: "allow" },
    { kind: "promptAnswer", id: "p1" },
    { kind: "promptAnswer", id: 7, answer: "session" },
    { kind: "promptAnswer", answer: "session" },
  ])
    office.send(0, bad);
  office.send(0, { kind: "promptAnswer", id: "p1", answer: "session" });
  await office.until(() => answers[0], "promptAnswer hook");
  await drained(office, 0);
  expect(answers).toEqual([["p1", "session"]]);
});

test("the open prompts go on every socket the office lets in, and a prompt frame is dropped while none is", async () => {
  const office = fakeOffice();
  let open = [card("p1"), card("p2")];
  connection = connect(
    office.url,
    { code: "the-code" },
    () => Promise.reject(new Error("no calls")),
    hello,
    { openPrompts: () => open, reconnectMs: 20 },
  );
  await office.until(() => office.of(0, "hello")[0], "hello");
  // Not let in yet: nothing goes.
  connection.sendPrompt(card("early"));
  await drained(office, 0);
  expect(office.of(0, "prompt")).toEqual([]);

  // Let in by pairing: the open prompts go.
  office.send(0, { kind: "paired", credential: "C".repeat(43) });
  await office.until(
    () => (office.of(0, "prompt").length === 2 ? true : undefined),
    "open prompts on socket 0",
  );
  expect(office.of(0, "prompt")).toEqual([
    asFrame(card("p1")),
    asFrame(card("p2")),
  ]);
  connection.sendPrompt({
    kind: "promptClosed",
    id: "p1",
    answer: "deny",
    by: "computer",
    waited: [],
  });
  await office.until(() => office.of(0, "promptClosed")[0], "promptClosed");

  // The office goes away: the next socket gets the prompts open then, once
  // it is let in, and nothing before.
  open = [card("p2")];
  office.sockets[0].ws.close();
  await office.until(() => office.of(1, "hello")[0], "second hello");
  connection.sendPrompt(card("between"));
  await drained(office, 1);
  expect(office.of(1, "prompt")).toEqual([]);
  office.send(1, { kind: "ready" });
  await office.until(
    () => office.of(1, "prompt")[0],
    "open prompts on socket 1",
  );
  await drained(office, 1);
  expect(office.of(1, "prompt")).toEqual([asFrame(card("p2"))]);
  expect(
    [...office.of(0, "prompt"), ...office.of(1, "prompt")].map((f) => f.id),
  ).not.toContain("early");
  expect(office.of(1, "prompt").map((f) => f.id)).not.toContain("between");
});
