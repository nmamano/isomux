// The calls of the app REST tests (routes-apps-*.test.ts). Each test file
// keeps its own server and stops it in its own afterEach.

import { type TestServer } from "./harness.ts";
import type { AgentInfo } from "../../shared/types.ts";

interface Res {
  status: number;
  body: unknown;
}
export async function api(
  srv: TestServer,
  path: string,
  init: {
    method?: string;
    body?: unknown;
    rawSessionId?: string;
    bearer?: string;
  } = {},
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (init.bearer) headers["Authorization"] = `Bearer ${init.bearer}`;
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await srv.http(path, {
    method: init.method ?? "GET",
    headers,
    rawSessionId: init.rawSessionId,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

export const errCode = (r: Res): string | undefined =>
  (r.body as { error?: { code?: string } } | null)?.error?.code;

export async function spawnAgent(
  srv: TestServer,
  name: string,
  roomId = srv.agentManager.getRooms()[0].id,
): Promise<AgentInfo> {
  const info = await srv.agentManager.spawn(
    name,
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomId,
    undefined,
    undefined,
    undefined,
    undefined,
    "claude",
  );
  if (!info) throw new Error(`spawn ${name} returned null`);
  return info;
}

// A registration body with a cwd that really exists on this box.
export const body = (
  srv: TestServer,
  name: string,
  over: Record<string, unknown> = {},
) => ({
  name,
  command: "bun run serve.ts",
  cwd: srv.workDir,
  memoryMb: 256,
  cpus: 0.5,
  ...over,
});
