// Small pure helpers of the transport (transport.ts).

import {
  OPENCODE_TURN_HANDLE_PLACEHOLDER,
  openCodeAuthoritySocketPath,
} from "./office-proxy-shared.ts";
import { asRecord, stringField } from "./records.ts";

// The office calls of a text with this binding: the turn handle in its
// place, and a member's socket in place of the office's (system-prompt.ts
// writes the office's), so a member's agent never names the office socket.
// The office's text stays as it is, apart from the handle.
export function fillAuthority(
  text: string,
  binding: { handle: string; socketPath: string },
): string {
  const filled = text.replaceAll(
    OPENCODE_TURN_HANDLE_PLACEHOLDER,
    binding.handle,
  );
  const office = openCodeAuthoritySocketPath();
  return binding.socketPath === office
    ? filled
    : filled.replaceAll(office, binding.socketPath);
}

// `work`, or a rejection as soon as `signal` aborts: for a wait on a member's
// host, which takes no signal.
export function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error("The wait was stopped."));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

// A tool result's text items, one per line.
export function toolText(content: unknown): string {
  return (Array.isArray(content) ? content.map(asRecord) : [])
    .filter((item) => item.type === "text")
    .map((item) => stringField(item, "text") ?? "")
    .join("\n");
}
