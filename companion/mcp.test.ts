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

test("concurrent calls are matched by id, not by order", async () => {
  const { client } = await start();
  try {
    const slow = client.call("slow", { ms: 150 });
    const fast = client.call("echo", { n: 1 });
    expect((await fast).structured).toEqual({ n: 1 });
    expect((await slow).text).toBe("slow 150");
  } finally {
    client.close();
  }
});

test("a timeout fails only that call; the session goes on", async () => {
  const { client } = await start({ timeoutMs: 5000 });
  try {
    const started = Date.now();
    await expect(client.call("slow", { ms: 2000 }, 100)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(1500);
    expect((await client.call("echo", { n: 2 })).structured).toEqual({ n: 2 });
  } finally {
    client.close();
  }
});

test("the child's exit fails every pending call and resolves exited", async () => {
  const { client } = await start();
  const pending = client.call("slow", { ms: 5000 });
  const dying = client.call("die", { code: 3 });
  await expect(pending).rejects.toThrow();
  await expect(dying).rejects.toThrow();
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
