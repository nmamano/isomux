// The processes of one session, counted or ended by the agent user
// (server/process-session-end.ts).
import {
  checkedSessionRequest,
  endProcessSession,
  processesLeft,
} from "../../process-session-end.ts";
import { runEntry } from "./io.ts";

await runEntry((input) => {
  const { session, signal } = checkedSessionRequest(input);
  return signal ? endProcessSession(session, signal) : processesLeft(session);
});
