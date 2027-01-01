// agents.call (task d49f6630): one WebRTC session of a member's call with an
// agent. It also starts the agent's released session (task b8ae3a53).
// agents.callReport (task cfa90da8): what happened in the call, as a line in
// the server log. The route's guard checks the agent's room; the handlers take
// a member's own session only.

import { fail, ok, type RouteHandler } from "../executor.ts";
import { startGoogleCall } from "../../voice-google-live.ts";
import {
  CALL_EVENTS,
  CALL_NUMBERS,
  GOOGLE_VOICE_KEY_NAME,
  MAX_CALL_LANGUAGE_CHARS,
  MAX_CALL_REPORT_EVENTS,
  MAX_CALL_REPORT_SECONDS,
  MAX_OFFER_SDP_CHARS,
  type AgentCallRes,
} from "../../../shared/voice.ts";
import { keyMissing, speechFailed, type VoiceDeps } from "./voice.ts";

export interface VoiceCallDeps extends Pick<VoiceDeps, "keyFor" | "fetch"> {
  agentName(agentId: string): string | null;
  // Starts the agent's released session, so the first words do not wait for it.
  // Returns at once.
  wakeForCall(agentId: string): void;
}

function hasOnly(value: object, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

// The member's language. One that cannot be a tag must not stop the call.
function languageOf(value: unknown): string | undefined {
  const tag = typeof value === "string" ? value.trim() : "";
  return tag && tag.length <= MAX_CALL_LANGUAGE_CHARS ? tag : undefined;
}

function isNumber(value: unknown, max: number): value is number {
  return typeof value === "number" && value >= 0 && value <= max;
}

// "voice 0.8 sound 0.6 peak 0.1 noise 0.004", or only the number when the event
// has no other one.
function numbersText(
  event: Record<string, unknown>,
  numbers: Record<string, { max: number; optional?: boolean }>,
): string | null {
  const names = Object.keys(numbers);
  if (!hasOnly(event, ["at", "name", ...names])) return null;
  const parts: string[] = [];
  for (const name of names) {
    const { max, optional } = numbers[name];
    if (optional && !(name in event)) continue;
    const value = event[name];
    if (!isNumber(value, max)) return null;
    parts.push(names.length === 1 ? `${value}` : `${name} ${value}`);
  }
  return parts.join(" ");
}

// "62.2 hold sound" or "63 loaded 17.5", or null when it is not one of
// CALL_EVENTS. The words of a member must not reach the log, so nothing else
// passes.
function eventText(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  // Never a copy: a test watches which fields a route reads.
  const event = value as Record<string, unknown>;
  const { at, name } = event;
  if (
    !isNumber(at, MAX_CALL_REPORT_SECONDS) ||
    typeof name !== "string" ||
    !Object.hasOwn(CALL_EVENTS, name)
  )
    return null;
  if (Object.hasOwn(CALL_NUMBERS, name)) {
    const text = numbersText(
      event,
      CALL_NUMBERS[name as keyof typeof CALL_NUMBERS],
    );
    return text === null ? null : `${at} ${name} ${text}`;
  }
  if (!hasOnly(event, ["at", "name", "reason"])) return null;
  const { reason } = event;
  const reasons: readonly unknown[] =
    CALL_EVENTS[name as keyof typeof CALL_EVENTS];
  if (reasons.length === 0) return "reason" in event ? null : `${at} ${name}`;
  return reasons.includes(reason) ? `${at} ${name} ${String(reason)}` : null;
}

// The events of a report, or null when any part of it is wrong.
function reportOf(body: unknown): { callId: string; text: string } | null {
  if (typeof body !== "object" || body === null) return null;
  const { callId, events } = body as Record<string, unknown>;
  if (
    !hasOnly(body, ["callId", "events"]) ||
    typeof callId !== "string" ||
    !/^[0-9a-f]{8}$/.test(callId) ||
    !Array.isArray(events) ||
    events.length === 0 ||
    events.length > MAX_CALL_REPORT_EVENTS
  )
    return null;
  const texts = events.map(eventText);
  return texts.includes(null) ? null : { callId, text: texts.join("; ") };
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
      const { offerSdp, language } = (ctx.body ?? {}) as {
        offerSdp?: unknown;
        language?: unknown;
      };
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
      deps.wakeForCall(ctx.params.id);
      const call = await startGoogleCall(
        {
          key,
          offerSdp,
          agentName,
          language: languageOf(language),
          signal: ctx.req.signal,
        },
        deps,
      );
      return call.ok
        ? ok({ answerSdp: call.answerSdp } satisfies AgentCallRes)
        : speechFailed("google", call);
    },
    "agents.callReport": (ctx) => {
      const { scope, userId } = ctx.identity;
      if (scope !== "user" || !userId)
        return fail(
          403,
          "call_not_supported",
          "Only a member can report on a call, from the office page.",
        );
      if (deps.agentName(ctx.params.id) === null)
        return fail(404, "not_found", "No such agent.");
      const report = reportOf(ctx.body);
      if (report === null)
        return fail(
          422,
          "invalid_request",
          "The report has no events, or a field, an event or a time that is not allowed.",
        );
      console.log(
        `[voice] call ${report.callId} with ${ctx.params.id}: ${report.text}`,
      );
      return ok({});
    },
  };
}
