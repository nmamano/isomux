// Ends, as the agent user, what the finished commands of agents left running
// (server/marked-process-end.ts).
import { endMarkedProcesses } from "../../marked-process-end.ts";
import type { MarkedProcessRequest } from "../../marked-process-end.ts";
import { runEntry } from "./io.ts";

await runEntry((input) => endMarkedProcesses(input as MarkedProcessRequest));
