// Edits of a recorded OpenCode turn: the frames a test cuts, adds or replaces
// before the fake server plays them.
import {
  fixtureTurn,
  type FakeTurn,
  type Frame,
} from "../backends/opencode/fake-opencode-v2.ts";

// A recorded turn whose frames a test edits.
export function editedTurn(
  name: string,
  edit: (frames: Frame[]) => Frame[],
  index = 0,
  options: Omit<FakeTurn, "frames" | "session"> = {},
): FakeTurn {
  const recorded = fixtureTurn(name, index, options);
  return { ...recorded, frames: edit(recorded.frames) };
}

const DELTAS = new Set(["session.text.delta", "session.reasoning.delta"]);
// Each text and reasoning delta cut into deltas of `size` characters, as
// 2.1.4 streams a real model's answer.
export function chunked(frames: Frame[], size = 3): Frame[] {
  return frames.flatMap((frame) => {
    if (!DELTAS.has(frame.type)) return [frame];
    const delta = String(frame.data.delta);
    const out: Frame[] = [];
    for (let at = 0; at < delta.length; at += size)
      out.push({
        ...frame,
        data: { ...frame.data, delta: delta.slice(at, at + size) },
      });
    return out;
  });
}

// A second reasoning part with no text after the first one ends, as a model
// that keeps its reasoning to itself streams it.
export function withEmptyReasoning(frames: Frame[]): Frame[] {
  const ended = frames.findIndex((f) => f.type === "session.reasoning.ended");
  const started = frames.find((f) => f.type === "session.reasoning.started")!;
  const part = (type: string, offset: number, data = {}): Frame => ({
    ...frames[ended],
    id: `${frames[ended].id}_empty_${offset}`,
    type,
    created: frames[ended].created! + offset,
    data: { ...started.data, ordinal: 1, ...data },
  });
  return [
    ...frames.slice(0, ended + 1),
    part("session.reasoning.started", 1),
    part("session.reasoning.ended", 3, { text: "" }),
    ...frames.slice(ended + 1),
  ];
}

export const terminalIndex = (frames: Frame[]) =>
  frames.findIndex(
    (frame) =>
      frame.type.startsWith("session.execution.") &&
      frame.type !== "session.execution.started",
  );

// A turn that ends with this failure instead of its recorded end.
export function failingTurn(error: Record<string, unknown>): FakeTurn {
  return editedTurn("text-reasoning", (frames) => {
    const session = frames.find((f) => f.type === "session.inbox.enqueued")!
      .data.sessionID;
    const delivered = frames.findIndex(
      (frame) => frame.type === "session.inbox.delivered",
    );
    return [
      ...frames.slice(0, delivered + 1),
      {
        type: "session.execution.failed",
        created: frames[delivered].created! + 10,
        data: { sessionID: session, error },
      },
    ];
  });
}
