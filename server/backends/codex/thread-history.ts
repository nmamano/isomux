// The stored history of a Codex thread: its turns, and a fork before a turn.

import { JsonRpcLiteClient } from "./client.ts";
import type { ThreadForkParams } from "./_generated/v2/ThreadForkParams.ts";

// Raw turn shape assembled from the paged turn and item APIs. We type loosely
// here because the orchestrator only consumes a couple of fields; the
// generated Turn type is richer than we need.
interface RawTurn {
  id: string;
  // ThreadItem union is broad (~20 variants); the consumers here narrow by
  // `type` and read id/text/content directly. Keep loose to avoid coupling
  // the helper to the generated schema.
  items: unknown[];
}

const THREAD_HISTORY_PAGE_LIMIT = 100;
const THREAD_HISTORY_PAGE_CAP = 1_000;
// The first page of a read that looks for the newest turns.
const THREAD_HISTORY_NEWEST_LIMIT = 5;

// JSON-RPC "method not found". Codex answers thread/items/list with it for a
// thread stored with legacy history (threads from before paginated history);
// those threads still list their turns with the items inline.
const JSON_RPC_METHOD_NOT_FOUND = -32601;

// One pass over thread/turns/list. With itemsView "full" each turn carries its
// items; with "notLoaded" the items come from thread/items/list. The turns
// come oldest first. With `until`, newest first, and the pass ends at the page
// that completes these turn ids: Codex takes longer to list more turns.
export async function listThreadTurns(
  client: Pick<JsonRpcLiteClient, "request">,
  threadId: string,
  itemsView: "notLoaded" | "full",
  until?: ReadonlySet<string>,
): Promise<RawTurn[]> {
  const turns: RawTurn[] = [];
  const seenIds = new Set<string>();
  let cursor: string | null = null;
  const seenTurnCursors = new Set<string>();
  for (let page = 0; page < THREAD_HISTORY_PAGE_CAP; page += 1) {
    const resp: { data?: unknown[]; nextCursor?: string | null } =
      await client.request<{
        data?: unknown[];
        nextCursor?: string | null;
      }>("thread/turns/list", {
        threadId,
        cursor,
        limit:
          until && page === 0
            ? THREAD_HISTORY_NEWEST_LIMIT
            : THREAD_HISTORY_PAGE_LIMIT,
        sortDirection: until ? "desc" : "asc",
        itemsView,
      });
    for (const raw of resp.data ?? []) {
      const id = (raw as { id?: unknown })?.id;
      if (typeof id !== "string" || seenIds.has(id)) continue;
      const items = (raw as { items?: unknown })?.items;
      turns.push({
        id,
        items:
          itemsView === "full" && Array.isArray(items)
            ? [...(items as unknown[])]
            : [],
      });
      seenIds.add(id);
    }
    if (until && [...until].every((id) => seenIds.has(id))) break;
    const next: string | null = resp.nextCursor ?? null;
    if (!next) break;
    if (seenTurnCursors.has(next))
      throw new Error("thread/turns/list returned a repeated cursor");
    seenTurnCursors.add(next);
    cursor = next;
    if (page === THREAD_HISTORY_PAGE_CAP - 1)
      throw new Error("thread/turns/list exceeded the page cap");
  }
  return turns;
}

// Paged parent-thread history. Used by
// both getSessionMessages (flattens to NormalizedMessage[]) and
// forkSessionBeforeMessage (needs the turn that holds the edited message).
export async function readThreadTurns(
  client: Pick<JsonRpcLiteClient, "request">,
  threadId: string,
): Promise<RawTurn[]> {
  const turns = await listThreadTurns(client, threadId, "notLoaded");
  const byId = new Map(turns.map((turn) => [turn.id, turn]));

  let cursor: string | null = null;
  const seenItemCursors = new Set<string>();
  for (let page = 0; page < THREAD_HISTORY_PAGE_CAP; page += 1) {
    let resp: {
      data?: Array<{ turnId?: unknown; item?: unknown }>;
      nextCursor?: string | null;
    };
    try {
      resp = await client.request<{
        data?: Array<{ turnId?: unknown; item?: unknown }>;
        nextCursor?: string | null;
      }>("thread/items/list", {
        threadId,
        cursor,
        limit: THREAD_HISTORY_PAGE_LIMIT,
        sortDirection: "asc",
      });
    } catch (err) {
      if (
        page === 0 &&
        (err as { code?: unknown })?.code === JSON_RPC_METHOD_NOT_FOUND
      )
        return listThreadTurns(client, threadId, "full");
      throw err;
    }
    for (const entry of resp.data ?? []) {
      if (typeof entry.turnId === "string" && entry.item !== undefined)
        byId.get(entry.turnId)?.items.push(entry.item);
    }
    const next: string | null = resp.nextCursor ?? null;
    if (!next) break;
    if (seenItemCursors.has(next))
      throw new Error("thread/items/list returned a repeated cursor");
    seenItemCursors.add(next);
    cursor = next;
    if (page === THREAD_HISTORY_PAGE_CAP - 1)
      throw new Error("thread/items/list exceeded the page cap");
  }
  return turns;
}

// Locate the turn (by index) whose items array contains an item with the
// given id. Returns -1 if not found. Used by forkThreadBeforeItem to
// translate from item-level message uuid → the turn to fork before.
function findTurnIndexContainingItemId(
  turns: RawTurn[],
  itemId: string,
): number {
  for (let i = 0; i < turns.length; i++) {
    const items = turns[i].items;
    for (const item of items) {
      if ((item as { id?: unknown })?.id === itemId) return i;
    }
  }
  return -1;
}

// Fork a thread so that the child ends before the turn that holds
// targetItemId. The edit target is a message isomux sent with turn/start, so
// it opens its turn, and that turn and every later one are excluded
// (thread/fork beforeTurnId). An agent steer is a userMessage inside a running
// turn (turn/steer), but it is never an edit target. null forks the whole
// history. Returns the child thread id. Codex 0.160 has no thread/rollback,
// so the fork must not be rolled back after the fact.
export async function forkThreadBeforeItem(
  client: Pick<JsonRpcLiteClient, "request">,
  threadId: string,
  targetItemId: string | null,
): Promise<string> {
  const params: ThreadForkParams = { threadId, excludeTurns: true };
  if (targetItemId !== null) {
    const turns = await readThreadTurns(client, threadId);
    const targetTurnIndex = findTurnIndexContainingItemId(turns, targetItemId);
    if (targetTurnIndex === -1) {
      throw new Error(
        "forkSessionBeforeMessage: target message not found in thread turns",
      );
    }
    params.beforeTurnId = turns[targetTurnIndex].id;
  }
  const resp = await client.request<{ thread: { id: string } }>(
    "thread/fork",
    params,
  );
  return resp.thread.id;
}
