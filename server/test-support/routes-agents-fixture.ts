// The calls of the agent-lifecycle REST tests (routes-agents-*.test.ts). Each
// test file keeps its own server and stops it in its own afterEach.

import { type TestServer } from "./harness.ts";

export interface Res {
  status: number;
  body: unknown;
}

export async function req(
  srv: TestServer,
  method: string,
  path: string,
  init: { body?: unknown; rawSessionId?: string; bearer?: string } = {},
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.bearer) headers["Authorization"] = `Bearer ${init.bearer}`;
  const res = await srv.http(path, {
    method,
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    rawSessionId: init.rawSessionId,
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

export const errCode = (body: unknown): string | undefined =>
  (body as { error?: { code?: string } }).error?.code;

// Spawn directly via the core (transport-agnostic setup), at an explicit desk.
export async function spawnAt(
  srv: TestServer,
  name: string,
  roomId: string,
  desk: number,
) {
  const a = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    desk,
    undefined,
    roomId,
  );
  if (!a) throw new Error(`spawn failed: ${name}`);
  return a;
}
