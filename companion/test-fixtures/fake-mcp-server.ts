// A stdio JSON-RPC server for mcp.test.ts. argv[2] is a log file: it records
// each method it receives, one per line. Tools: echo (returns its args as
// text and structured content), slow {ms}, env {name}, image, fail, die
// {code}, received (the names of the calls so far, itself included). As Cua
// Driver's Mac daemon since 0.83, it refuses a call while another one runs.
// Before the first tools/call answer it sends a server->client
// request and a notification, which a client must not take for an answer.
import { appendFileSync } from "node:fs";

const logFile = process.argv[2];
const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");
let pushed = false;
let busy = false;
const received: string[] = [];
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let nl: number;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    if (line.trim()) void handle(JSON.parse(line) as Message);
  }
});
process.stdin.on("end", () => process.exit(0));

type Message = {
  id?: number | string;
  method?: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
};
async function handle(m: Message) {
  if (m.method) appendFileSync(logFile, m.method + "\n");
  if (m.method === "initialize")
    return send({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "fake", version: "0" },
      },
    });
  if (m.method !== "tools/call") return;
  if (!pushed) {
    pushed = true;
    // Same id as the pending call: only a message without a method answers it.
    send({ jsonrpc: "2.0", id: m.id, method: "roots/list", params: {} });
    send({
      jsonrpc: "2.0",
      method: "notifications/message",
      params: { level: "info", data: "hi" },
    });
  }
  received.push(m.params?.name ?? "");
  if (busy)
    return send({
      jsonrpc: "2.0",
      id: m.id,
      error: {
        code: -32000,
        message: "A call is in progress. No actions queued.",
      },
    });
  const args = m.params?.arguments ?? {};
  const reply = (result: unknown) => send({ jsonrpc: "2.0", id: m.id, result });
  switch (m.params?.name) {
    case "echo":
      return reply({
        content: [{ type: "text", text: JSON.stringify(args) }],
        structuredContent: args,
      });
    case "slow":
      busy = true;
      await Bun.sleep(Number(args.ms));
      busy = false;
      return reply({
        content: [{ type: "text", text: "slow " + String(args.ms) }],
      });
    case "received":
      return reply({
        content: [{ type: "text", text: JSON.stringify(received) }],
      });
    case "env":
      return reply({
        content: [
          { type: "text", text: process.env[String(args.name)] ?? "<unset>" },
        ],
      });
    case "image":
      return reply({
        content: [
          { type: "text", text: "a" },
          { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
          { type: "text", text: "b" },
        ],
      });
    case "fail":
      return reply({
        isError: true,
        content: [{ type: "text", text: "refused: no" }],
      });
    case "die":
      process.exit(Number(args.code ?? 3));
  }
}
