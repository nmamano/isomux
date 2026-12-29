// Test helper: an office where a move can pair, and the new office's calls,
// with no cookie.

import { expect } from "bun:test";
import { dirname } from "path";
import { STATE_ROOT } from "../config.ts";
import { parseMoveCode } from "../office-move.ts";
import type { MoveSeams } from "../office-move-wiring.ts";
import type { TestServer } from "./harness.ts";

// Its home is the folder of the state root.
export const move = (): MoveSeams => ({
  home: dirname(STATE_ROOT),
  runUnits: () => ({ code: 0, stdout: "", stderr: "" }),
  exec: () => Promise.resolve({ code: 0, stdout: "0\t.\n", timedOut: false }),
  requestStop: () => {},
});

async function moveCall(
  srv: TestServer,
  method: string,
  path: string,
  { session, body }: { session?: string; body?: unknown },
) {
  const res = await fetch(`${srv.baseUrl}${path}`, {
    method,
    headers: {
      Connection: "close",
      ...(session ? { Authorization: `Bearer ${session}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return {
    status: res.status,
    // A locked office answers with a page.
    body: (await res.json().catch(() => ({}))) as Record<string, unknown>,
  };
}
const NOWHERE = { release: null, commit: null, homePath: "/nowhere" };
const redeem = (srv: TestServer, token: string, newBox: unknown) =>
  moveCall(srv, "POST", "/api/move/redeem", { body: { token, newBox } });

// What the owner of this session makes. `use` is "open" while it works, else
// the status of the refusal.
export interface OpenMove {
  use(): Promise<"open" | number>;
}
async function mintedToken(srv: TestServer, rawSessionId: string) {
  const res = await srv.http("/api/office/move/code", {
    method: "POST",
    rawSessionId,
  });
  expect(res.status).toBe(200);
  return parseMoveCode(((await res.json()) as { code: string }).code)!.token;
}
export async function moveCode(
  srv: TestServer,
  rawSessionId: string,
): Promise<OpenMove> {
  const token = await mintedToken(srv, rawSessionId);
  return {
    // Another home path: only the holder of a good code hears of it, and the
    // code stays.
    use: async () => {
      const { status } = await redeem(srv, token, NOWHERE);
      return status === 409 ? "open" : status;
    },
  };
}
export async function pairedMove(
  srv: TestServer,
  rawSessionId: string,
): Promise<OpenMove> {
  const token = await mintedToken(srv, rawSessionId);
  const { ours } = (await redeem(srv, token, NOWHERE)).body;
  const paired = await redeem(srv, token, ours);
  expect(paired.status).toBe(200);
  return {
    use: async () => {
      const { status } = await moveCall(srv, "GET", "/api/move/status", {
        session: String(paired.body.session),
      });
      return status === 200 ? "open" : status;
    },
  };
}
