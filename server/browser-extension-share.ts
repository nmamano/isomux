// A page a member shares from the extension's popup, on its way to an agent.

import {
  type Fields,
  shareableUrl,
} from "../shared/browser-extension-protocol";
import { formatSharedPage } from "../shared/browser-share";

// The office's side of a page share.
export type PageShares = {
  room(agent: string): { id: string; name: string } | undefined;
  roomOrder(): readonly string[];
  deliver(
    agent: string,
    text: string,
  ): Promise<{ ok: true } | { ok: false; code: string }>;
};

// Delivers a page the member shares to an agent they reach. Resolves with why
// it was not delivered, or with nothing.
export async function sharePage(
  msg: Fields,
  reach: (agentId: string) => boolean,
  shares: Pick<PageShares, "deliver">,
): Promise<string | undefined> {
  let error: string | undefined;
  const url = shareableUrl(msg.url);
  if (
    typeof msg.agentId !== "string" ||
    url === undefined ||
    typeof msg.title !== "string" ||
    (msg.selection !== undefined && typeof msg.selection !== "string")
  )
    error = "invalid_share";
  else if (!reach(msg.agentId)) error = "agent_unavailable";
  else
    try {
      const result = await shares.deliver(
        msg.agentId,
        formatSharedPage({
          url,
          title: msg.title,
          ...(msg.selection === undefined ? {} : { selection: msg.selection }),
        }),
      );
      if (!result.ok) error = result.code;
    } catch {
      error = "share_failed";
    }
  return error;
}
