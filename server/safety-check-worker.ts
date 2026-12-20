// The worker thread of safety-check-pool.ts: one check per message.
import { parentPort } from "node:worker_threads";
import { evaluateProposedAction } from "./safety-policy.ts";
import type {
  SafetyCheckReply,
  SafetyCheckRequest,
} from "./safety-check-pool.ts";

parentPort?.on("message", (request: SafetyCheckRequest) => {
  let reply: SafetyCheckReply;
  try {
    reply = {
      id: request.id,
      ok: true,
      decision: evaluateProposedAction(request.action, request.context),
    };
  } catch {
    reply = { id: request.id, ok: false };
  }
  parentPort!.postMessage(reply);
});
