// The store of an agent's current engine session, kept as the agent user or
// the member (server/engine-session-store.ts keepSessionFiles).
import {
  keepSessionFiles,
  type KeepInput,
} from "../../engine-session-store.ts";
import { requireSafeId } from "../../safe-id.ts";
import { runEntry } from "./io.ts";

await runEntry((input) => {
  const keep = input as KeepInput;
  // The SafeId of the server does not cross a process.
  requireSafeId(keep.sessionId);
  return keepSessionFiles(keep);
});
