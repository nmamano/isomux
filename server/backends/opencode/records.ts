// Readers for the JSON OpenCode returns: a value that is not the expected
// shape reads as absent, never as an error.

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

export function stringField(
  value: Record<string, unknown>,
  key: string,
): string | null {
  return typeof value[key] === "string" ? value[key] : null;
}

export function numberField(
  value: Record<string, unknown>,
  key: string,
): number | null {
  return typeof value[key] === "number" && Number.isFinite(value[key])
    ? value[key]
    : null;
}

export function positiveNumber(record: Record<string, unknown>, field: string) {
  const value = numberField(record, field);
  return value !== null && value > 0 ? value : null;
}

export function listData(raw: unknown): unknown[] {
  const data = asRecord(raw).data;
  return Array.isArray(data) ? data : [];
}

// One server-sent event: its data lines as a frame.
export function parseSseChunk(chunk: string): Record<string, unknown> | null {
  const text = chunk
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  return text ? parseFrame(text) : null;
}

// The session a frame belongs to; a form names it inside the form.
export function frameSession(frame: Record<string, unknown>): string | null {
  const data = asRecord(frame.data);
  return (
    stringField(data, "sessionID") ??
    stringField(asRecord(data.form), "sessionID")
  );
}

// The frames that end an execution.
export const TERMINAL_FRAMES = new Set([
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
]);

function parseFrame(data: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(data));
  } catch {
    return null;
  }
}
