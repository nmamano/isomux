// The JSON-RPC client the companion holds to `cua-driver mcp`, against a
// fake stdio server (test-fixtures/fake-mcp-server.ts).
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { McpClient } from "./mcp";

const dir = mkdtempSync(join(tmpdir(), "companion-mcp-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const server = join(import.meta.dir, "test-fixtures", "fake-mcp-server.ts");
let n = 0;
async function start(
  options: { env?: Record<string, string>; timeoutMs?: number } = {},
) {
  const log = join(dir, `methods-${++n}.log`);
  const client = await McpClient.spawn(
    [process.execPath, server, log],
    options,
  );
  return {
    client,
    methods: () => readFileSync(log, "utf8").trim().split("\n"),
  };
}

test("spawn initializes before the first call; results keep text, structure and images", async () => {
  const { client, methods } = await start();
  try {
    const echo = await client.call("echo", { pid: 7, text: "hi" });
    // A notification gets no answer, so its order is read after a call that
    // the server handled later.
    expect(methods().slice(0, 3)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
    ]);
    expect(echo.isError).toBe(false);
    expect(echo.structured).toEqual({ pid: 7, text: "hi" });
    expect(JSON.parse(echo.text)).toEqual({ pid: 7, text: "hi" });
    const image = await client.call("image", {});
    expect(image.text).toBe("a\nb");
    expect(image.images).toEqual([
      { mimeType: "image/png", data: "iVBORw0KGgo=" },
    ]);
    const fail = await client.call("fail", {});
    expect(fail.isError).toBe(true);
    expect(fail.text).toContain("refused");
  } finally {
    client.close();
  }
});

// Cua Driver's Mac daemon refuses a call while another one runs (since 0.83).
test("calls at the same time go out one after the other, in order, and each one gets its own answer", async () => {
  const { client } = await start();
  try {
    const done: string[] = [];
    const [slow, ...rest] = await Promise.all([
      client.call("slow", { ms: 150 }).finally(() => done.push("slow")),
      ...[1, 2, 3].map((n) =>
        client.call("echo", { n }).finally(() => done.push(`echo ${n}`)),
      ),
    ]);
    expect(slow.text).toBe("slow 150");
    expect(rest.map((r) => r.structured)).toEqual([
      { n: 1 },
      { n: 2 },
      { n: 3 },
    ]);
    expect(done).toEqual(["slow", "echo 1", "echo 2", "echo 3"]);
  } finally {
    client.close();
  }
});

test("a timeout fails only that call: the next one waits until the driver has answered the late one", async () => {
  const { client } = await start({ timeoutMs: 5000 });
  try {
    const started = performance.now();
    await expect(client.call("slow", { ms: 600 }, 50)).rejects.toThrow();
    // The caller does not wait for the late answer.
    expect(performance.now() - started).toBeLessThan(500);
    expect((await client.call("echo", { n: 2 })).structured).toEqual({ n: 2 });
  } finally {
    client.close();
  }
});

// The caller has given up, so an input must not reach an app after that.
test("a call whose time ends while it waits is never sent; its time runs from the call", async () => {
  const { client } = await start({ timeoutMs: 5000 });
  try {
    const order: string[] = [];
    const slow = client
      .call("slow", { ms: 600 })
      .then(() => order.push("slow"));
    const late = client.call("echo", {}, 50).then(
      () => order.push("sent"),
      () => order.push("expired"),
    );
    const next = client.call("received", {});
    await Promise.all([slow, late]);
    expect(order).toEqual(["expired", "slow"]);
    expect(JSON.parse((await next).text)).toEqual(["slow", "received"]);
  } finally {
    client.close();
  }
});

test("the child's exit fails the call it runs and every call that waits, and resolves exited", async () => {
  const { client } = await start();
  const calls = [
    client.call("die", { code: 3 }),
    client.call("echo", {}),
    client.call("echo", {}),
  ];
  expect((await Promise.allSettled(calls)).map((c) => c.status)).toEqual([
    "rejected",
    "rejected",
    "rejected",
  ]);
  expect(await client.exited).toBe(3);
  // A call after the exit fails at once instead of hanging.
  await expect(client.call("echo", {})).rejects.toThrow();
});

test("the child gets the given environment (telemetry off for the driver)", async () => {
  const { client } = await start({ env: { DO_NOT_TRACK: "1" } });
  try {
    expect((await client.call("env", { name: "DO_NOT_TRACK" })).text).toBe("1");
  } finally {
    client.close();
  }
});
