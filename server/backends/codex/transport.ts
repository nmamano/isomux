// The App Server connection as a Codex session uses it.

import type {
  JsonRpcId,
  NotificationHandler,
  ServerRequestHandler,
} from "./client.ts";
import type { CodexSafetyHookIdentity } from "./safety-hook-install.ts";
import type { InitializeParams } from "./_generated/InitializeParams.ts";
import type { InitializeResponse } from "./_generated/InitializeResponse.ts";

export const CLIENT_INFO_NAME = "isomux";
export const CLIENT_INFO_VERSION = "1.0.0";

// The narrow transport surface CodexSession depends on - exactly the subset of
// JsonRpcLiteClient it calls (lifecycle, request, pending-approval error
// response, and the four handler registrations). Extracted so the T2
// adapter-contract tests can drive the *real* translation logic with curated
// JSON-RPC provider events through a fake transport, without spawning a codex
// subprocess. JsonRpcLiteClient satisfies this structurally; production wiring
// is unchanged (the constructor still builds a real client when none is
// injected). Keep this session-scoped and free of test-only helpers - fixture
// driving lives on the fake in test-support/codex-session-fixture.ts, not
// here.
export interface CodexTransport {
  // isolate: the App Server runs in its own PID namespace
  // (server/process-isolation.ts).
  start(options?: {
    isolate?: boolean;
  }): Promise<CodexSafetyHookIdentity | null>;
  initialize(params: InitializeParams): Promise<InitializeResponse>;
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  respondWithError(
    id: JsonRpcId,
    code: number,
    message: string,
    data?: unknown,
  ): void;
  onNotification(handler: NotificationHandler): () => void;
  onServerRequest(handler: ServerRequestHandler): () => void;
  onStderr(handler: (chunk: string) => void): () => void;
  onExit(
    handler: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): () => void;
  close(): Promise<void>;
  // Resolves when the client is closed and nothing of its App Server runs.
  // Absent on a stand-in with no process.
  processEnded?(): Promise<void>;
}

// What the parts of a CodexSession (rate limits, background work) read of it
// and send through it. The values change after the constructor, so each one is
// a function.
export interface CodexSessionAccess {
  // Settles when the thread started, or could not.
  bootstrapped(): Promise<void>;
  bootstrapError(): Error | null;
  threadId(): string | null;
  closed(): boolean;
  request: CodexTransport["request"];
}
