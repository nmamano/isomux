// Test support: a list of posted messages (server/messaging/posted.ts) that
// keeps nothing, for a rig in which no agent changes a message.

import type { PostedStore } from "../messaging/posted.ts";

export const noPosted: PostedStore = {
  add: () => {},
  find: () => null,
  byAsk: () => null,
  beginEdit: () => null,
  remove: () => {},
};
