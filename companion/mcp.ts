// A plain JSON-RPC 2.0 client for one MCP server over stdio (the
// `cua-driver mcp` child). No MCP SDK.
import type { Subprocess } from "bun";
import { pipeDone } from "./ui-runner";

export interface ToolResult {
  isError: boolean;
  // The text content parts, joined by newlines.
  text: string;
  structured?: Record<string, unknown>;
  images: { mimeType: string; data: string }[];
}

export interface McpOptions {
  env?: Record<string, string>;
  // Per call, unless the call gives its own.
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 60_000;

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

function toolResult(raw: unknown): ToolResult {
  const r = (raw && typeof raw === "object" ? raw : {}) as {
    isError?: unknown;
    content?: unknown;
    structuredContent?: unknown;
  };
  const texts: string[] = [];
  const images: ToolResult["images"] = [];
  for (const part of Array.isArray(r.content) ? r.content : []) {
    const p = (part ?? {}) as Record<string, unknown>;
    if (p.type === "text" && typeof p.text === "string") texts.push(p.text);
    else if (
      p.type === "image" &&
      typeof p.data === "string" &&
      typeof p.mimeType === "string"
    )
      images.push({ mimeType: p.mimeType, data: p.data });
  }
  const s = r.structuredContent;
  return {
    isError: r.isError === true,
    text: texts.join("\n"),
    ...(s && typeof s === "object" && !Array.isArray(s)
      ? { structured: s as Record<string, unknown> }
      : {}),
    images,
  };
}

export class McpClient {
  private nextId = 0;
  private pending = new Map<number, Pending>();
  // Requests go out one at a time: Cua Driver's Mac daemon refuses a call
  // while another one runs. `running` is the id of the one the driver works
  // on, until its answer arrives, also when its caller has given up.
  private waiting: { id: number; method: string; params: unknown }[] = [];
  private running: number | undefined;
  private closedError: Error | undefined;
  private readonly exit: Promise<number | null>;
  private constructor(
    private proc: Subprocess<"pipe", "pipe", "ignore">,
    private timeoutMs: number,
  ) {
    this.exit = proc.exited.then(() => {
      this.fail(new Error("the driver stopped"));
      return proc.signalCode ? null : proc.exitCode;
    });
    void this.read();
  }

  // Spawns the server, runs initialize and notifications/initialized.
  static async spawn(
    cmd: string[],
    options: McpOptions = {},
  ): Promise<McpClient> {
    const proc = Bun.spawn(cmd, {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
      env: { ...process.env, ...options.env },
      // No console window (the companion has none to share).
      windowsHide: true,
    });
    const client = new McpClient(proc, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    try {
      await client.request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "isomux-companion", version: "1" },
      });
      client.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    } catch (error) {
      client.close();
      throw error;
    }
    return client;
  }

  private send(message: unknown): void {
    if (this.closedError) throw this.closedError;
    // A driver that dies mid-write must not end the companion.
    pipeDone(this.proc.stdin.write(JSON.stringify(message) + "\n"));
    pipeDone(this.proc.stdin.flush());
  }

  private async read(): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for await (const chunk of this.proc.stdout) {
        buffer += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (line) this.receive(line);
        }
      }
    } catch {
      // The exit handler fails what is pending.
    }
  }

  private receive(line: string): void {
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!m || typeof m !== "object") return;
    if (typeof m.method === "string") {
      // A request from the server: this client offers nothing.
      if (m.id !== undefined && m.id !== null)
        this.send({
          jsonrpc: "2.0",
          id: m.id,
          error: { code: -32601, message: "Method not found" },
        });
      return;
    }
    if (typeof m.id !== "number") return;
    const pending = this.pending.get(m.id);
    if (pending) {
      this.pending.delete(m.id);
      clearTimeout(pending.timer);
      if (m.error) {
        const e = m.error as { message?: unknown };
        pending.reject(
          new Error(typeof e.message === "string" ? e.message : "MCP error"),
        );
      } else pending.resolve(m.result);
    }
    if (m.id !== this.running) return;
    this.running = undefined;
    this.sendNext();
  }

  private sendNext(): void {
    while (this.running === undefined) {
      const next = this.waiting.shift();
      if (!next) return;
      // Its time ended while it waited: it is never sent.
      if (!this.pending.has(next.id)) continue;
      this.running = next.id;
      this.send({ jsonrpc: "2.0", ...next });
    }
  }

  private request(
    method: string,
    params: unknown,
    timeoutMs = this.timeoutMs,
  ): Promise<unknown> {
    if (this.closedError) return Promise.reject(this.closedError);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.waiting.push({ id, method, params });
      this.sendNext();
    });
  }

  private fail(error: Error): void {
    this.closedError ??= error;
    this.waiting = [];
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(error);
      this.pending.delete(id);
    }
  }

  // Calls at the same time go out in order, each after the answer of the one
  // before. The time limit runs from here, the wait included. A timeout
  // rejects that call only; the child's exit rejects every call.
  // A call the caller has not awaited yet when the child exits is still
  // marked handled, so its rejection waits for the caller.
  call(
    name: string,
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<ToolResult> {
    const result = this.request(
      "tools/call",
      { name, arguments: args },
      timeoutMs ?? this.timeoutMs,
    ).then(toolResult);
    result.catch(() => {});
    return result;
  }
  // Resolves when the child exits (code, or null when killed).
  get exited(): Promise<number | null> {
    return this.exit;
  }
  close(): void {
    this.fail(new Error("closed"));
    try {
      pipeDone(this.proc.stdin.end());
    } catch {
      // already closed
    }
    // `cua-driver mcp` stops on stdin EOF; a child that does not is killed.
    const timer = setTimeout(() => this.proc.kill(), 2000);
    timer.unref?.();
    void this.proc.exited.then(() => clearTimeout(timer));
  }
}
