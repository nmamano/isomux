// The frames a recovered turn replays from its session's state: OpenCode's
// /api/event replays nothing (T2), so what a lost stream missed comes from
// the session and its messages.
import { asRecord, numberField, stringField } from "./records.ts";
import type { TurnInput } from "./transport.ts";

// Isomux's own frames, never on OpenCode's stream: a recovery's replay of a
// part that can still stream. It updates the part and does not end it, so
// the deltas and the ended frame that follow still count.
export const OPEN_TEXT_REPLAY = "isomux.replay.text.open";
export const OPEN_REASONING_REPLAY = "isomux.replay.reasoning.open";

export function sseFrames(events: object[]): Uint8Array {
  return new TextEncoder().encode(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
  );
}

// A delivered frame that a silence lost: 2.1.4 lists the turn's input only
// once it is delivered (probe, 2026-10-28), so the input in the messages
// arms the turn, and its end frame counts. Its created time is server time,
// as the frame's is; without one, only an idle item after it ends the turn.
export function armFromMessages(turn: TurnInput, messages: unknown[]): void {
  if (turn.armed || turn.id === null) return;
  const input = messages
    .map(asRecord)
    .find((item) => item.type === "user" && item.id === turn.id);
  if (!input) return;
  turn.armed = true;
  turn.deliveredAt = numberField(asRecord(input.time), "created") ?? undefined;
}

// The outcome of a session that went idle after this turn's input, or null:
// from GET /api/session/:id (its idle time is a server time, compared with
// the server time of the input's delivery), or from an idle item after the
// turn's own input in its messages.
export function finishedAfterInput(
  session: Record<string, unknown>,
  messages: unknown[],
  turn: TurnInput,
): string | null {
  const idle = numberField(asRecord(session.time), "idle");
  const outcome = stringField(session, "outcome");
  if (
    turn.armed &&
    turn.deliveredAt !== undefined &&
    idle !== null &&
    idle >= turn.deliveredAt &&
    outcome
  )
    return outcome;
  if (turn.id === null) return null;
  const items = messages.map(asRecord);
  const input = items.findIndex(
    (item) => item.type === "user" && item.id === turn.id,
  );
  if (input < 0) return null;
  const after = items.slice(input + 1).find((item) => item.type === "idle");
  return after ? (stringField(after, "outcome") ?? null) : null;
}

// The terminal frame that a session's outcome stands for.
export function outcomeFrame(
  sessionId: string,
  outcome: string,
  rejected: boolean,
): object {
  if (outcome === "succeeded")
    return {
      type: "session.execution.succeeded",
      data: { sessionID: sessionId },
    };
  if (outcome === "interrupted")
    return {
      type: "session.execution.interrupted",
      data: { sessionID: sessionId, reason: rejected ? "shutdown" : "user" },
    };
  return { type: "session.execution.failed", data: { sessionID: sessionId } };
}

// The open turn's answers from its messages, as the frames the stream sends
// for them: the assistant items after the turn's own input. Earlier ones
// belong to earlier turns. The loop takes from them only what it has not
// shown (R3): an ended part shows once, whole, a part that can still stream
// only updates its text, and a tool already called or ended is not shown
// again.
export function turnReplayFrames(
  sessionId: string,
  raw: unknown[],
  inputId: string | null,
): object[] {
  if (inputId === null) return [];
  const items = raw.map(asRecord);
  const input = items.findIndex(
    (item) => item.type === "user" && item.id === inputId,
  );
  if (input < 0) return [];
  const frames: object[] = [];
  const frame = (type: string, data: Record<string, unknown>) =>
    frames.push({ type, data: { sessionID: sessionId, ...data } });
  for (const item of items.slice(input + 1)) {
    if (item.type !== "assistant") continue;
    const message = stringField(item, "id");
    if (!message) continue;
    const at = { assistantMessageID: message };
    const ordinals = { text: 0, reasoning: 0 };
    const finished = numberField(asRecord(item.time), "completed") !== null;
    const content = Array.isArray(item.content)
      ? item.content.map(asRecord)
      : [];
    for (const [index, part] of content.entries()) {
      if (part.type === "text" || part.type === "reasoning") {
        // 2.1.4 stores the end of a reasoning part, not of a text part. A
        // part without that mark can still stream when it is the last part
        // of an unfinished message.
        const time = asRecord(part.time);
        const open =
          part.type === "reasoning" && numberField(time, "created") !== null
            ? numberField(time, "completed") === null
            : !finished && index === content.length - 1;
        frame(
          open
            ? part.type === "text"
              ? OPEN_TEXT_REPLAY
              : OPEN_REASONING_REPLAY
            : `session.${part.type}.ended`,
          {
            ...at,
            ordinal: ordinals[part.type]++,
            text: stringField(part, "text") ?? "",
          },
        );
        continue;
      }
      if (part.type !== "tool") continue;
      const id = stringField(part, "id");
      if (!id) continue;
      const state = asRecord(part.state);
      frame("session.tool.input.started", {
        ...at,
        id,
        name: stringField(part, "name") ?? "unknown",
      });
      const child = stringField(asRecord(state.metadata), "sessionID");
      if (child)
        frame("session.tool.progress", {
          ...at,
          id,
          metadata: { sessionID: child },
        });
      frame("session.tool.called", { ...at, id, input: asRecord(state.input) });
      if (state.status === "completed")
        frame("session.tool.success", {
          ...at,
          id,
          content: state.content,
          metadata: state.metadata,
        });
      else if (state.status === "error" || state.status === "failed")
        frame("session.tool.failed", { ...at, id, error: state.error });
    }
    if (finished)
      frame("session.step.ended", {
        ...at,
        tokens: item.tokens,
        cost: item.cost,
      });
  }
  return frames;
}
