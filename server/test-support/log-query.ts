// A log query as the logs route builds it: the executor checks `session`
// (RouteDef.safeIds) and parseLogQuery takes the checked id.

import { parseLogQuery } from "../log-search.ts";
import { requireSafeId } from "../safe-id.ts";

export function parseQuery(text: string): ReturnType<typeof parseLogQuery> {
  const query = new URLSearchParams(text);
  const session = query.get("session");
  return parseLogQuery(query, session === null ? null : requireSafeId(session));
}
