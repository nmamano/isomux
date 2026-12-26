// What stays open with an API token: the sockets that get each new entry of
// its log (GET /ws), and the reads that wait for replies (mcp-endpoint.ts).

import type { ServerWebSocket } from "bun";
import { isLiveApiTokenOwnedBy, listApiTokens } from "./api-tokens.ts";
import { companyAllows } from "./company-sign-in/accounts.ts";
import type { ApiTokenWsData } from "./isomux-office.ts";
import { getUserById } from "./users.ts";

export const apiTokenSockets = new Set<ServerWebSocket<ApiTokenWsData>>();

// Closes the socket when its token works no more, or not for now.
export function liveTokenSocket(ws: ServerWebSocket<ApiTokenWsData>): boolean {
  const { tokenId, userId } = ws.data;
  if (
    getUserById(userId) &&
    isLiveApiTokenOwnedBy(tokenId, userId) &&
    companyAllows(userId, "api-token")
  )
    return true;
  ws.close(1008, "API token unavailable");
  apiTokenSockets.delete(ws);
  return false;
}

// read_replies waiters, by token id. The token log's entry sink
// (wireEventSinks, server/office-event-fanout.ts) wakes them.
const tokenLogWaiters = new Map<string, Set<() => void>>();
export function wakeTokenLogWaiters(tokenId: string): void {
  const waiters = tokenLogWaiters.get(tokenId);
  if (!waiters) return;
  for (const wake of [...waiters]) wake();
}
export function waitForTokenLogEntry(
  tokenId: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve) => {
    let waiters = tokenLogWaiters.get(tokenId);
    if (!waiters) {
      waiters = new Set();
      tokenLogWaiters.set(tokenId, waiters);
    }
    const set = waiters;
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      set.delete(done);
      if (set.size === 0 && tokenLogWaiters.get(tokenId) === set)
        tokenLogWaiters.delete(tokenId);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    set.add(done);
    if (signal.aborted) done();
    else signal.addEventListener("abort", done);
  });
}

// A pause of the member: the sockets close, and each waiting read asks again
// and is refused.
export function endApiTokenConnections(userId: string): void {
  for (const ws of [...apiTokenSockets])
    if (ws.data.userId === userId) liveTokenSocket(ws);
  for (const { id } of listApiTokens(userId)) wakeTokenLogWaiters(id);
}
