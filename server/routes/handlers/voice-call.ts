// agents.call (task d49f6630): one WebRTC session of a member's call with an
// agent. The route's guard checks the agent's room; the handler takes a
// member's own session only.

import { fail, ok, type RouteHandler } from "../executor.ts";
import { startGoogleCall } from "../../voice-google-live.ts";
import {
  GOOGLE_VOICE_KEY_NAME,
  MAX_OFFER_SDP_CHARS,
  voiceNameFor,
  type AgentCallRes,
  type VoiceName,
} from "../../../shared/voice.ts";
import { keyMissing, speechFailed, type VoiceDeps } from "./voice.ts";

export interface VoiceCallDeps extends Pick<VoiceDeps, "keyFor" | "fetch"> {
  agentName(agentId: string): string | null;
  // The member's choice in Integrations > Voice.
  voiceNameOf(userId: string): VoiceName | undefined;
}

export function voiceCallHandlers(
  deps: VoiceCallDeps,
): Record<string, RouteHandler> {
  return {
    "agents.call": async (ctx) => {
      const { scope, userId } = ctx.identity;
      if (scope !== "user" || !userId)
        return fail(
          403,
          "call_not_supported",
          "Only a member can call an agent, from the office page.",
        );
      const offerSdp = (ctx.body as { offerSdp?: unknown } | undefined)
        ?.offerSdp;
      if (
        typeof offerSdp !== "string" ||
        !offerSdp.trim() ||
        offerSdp.length > MAX_OFFER_SDP_CHARS
      )
        return fail(
          422,
          "invalid_request",
          `offerSdp must be 1 to ${MAX_OFFER_SDP_CHARS} characters`,
        );
      const agentName = deps.agentName(ctx.params.id);
      if (agentName === null) return fail(404, "not_found", "No such agent.");
      const key = deps.keyFor(userId, "google")?.key;
      if (!key) return keyMissing(GOOGLE_VOICE_KEY_NAME);
      const call = await startGoogleCall(
        {
          key,
          offerSdp,
          agentName,
          voice: voiceNameFor("google", deps.voiceNameOf(userId)),
          signal: ctx.req.signal,
        },
        deps,
      );
      return call.ok
        ? ok({ answerSdp: call.answerSdp } satisfies AgentCallRes)
        : speechFailed("google", call);
    },
  };
}
