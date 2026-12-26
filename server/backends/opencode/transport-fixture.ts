// The transport on a fake OpenCode server, and the reads of its events, for the
// transport tests (transport*.test.ts). Each test file passes closeTransports to
// its own afterEach.

import { OpenCodeTransport } from "./transport.ts";
import type {
  OpenCodeContextBreakdown,
  OpenCodeTransportOptions,
} from "./transport-types.ts";
import {
  FAKE_CWD,
  fakeOpenCode,
  fakeSupervisor,
  type FakeLeaseOptions,
  type FakeOptions,
} from "./fake-opencode-v2.ts";
import type { NormalizedEvent } from "../types.ts";
import { translatorFor } from "../../../shared/i18n/translate.ts";
import {
  renderLogText,
  type LogText,
} from "../../../shared/i18n/log-message.ts";

// Isomux's own lines are messages each reader words (task c37a7365); these
// checks read the English render.
export const english = (text: LogText) =>
  renderLogText(translatorFor("en"), text);

type Completion = Extract<NormalizedEvent, { kind: "turn_completed" }>;

export const cleanups: (() => void | Promise<void>)[] = [];

// Each test file passes this to its own afterEach.
export async function closeTransports(): Promise<void> {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}

// Real time, bounded: the fake plays its frames on event-loop turns.
export async function until(
  condition: () => boolean,
  ms = 3_000,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() >= deadline)
      throw new Error(`the awaited condition did not come in ${ms} ms`);
    await Bun.sleep(2);
  }
}

export function setup(
  options: {
    fake?: FakeOptions;
    lease?: FakeLeaseOptions;
    transport?: Partial<OpenCodeTransportOptions>;
  } = {},
) {
  const fake = fakeOpenCode(options.fake);
  cleanups.push(fake.restore);
  const lease = fakeSupervisor(options.lease);
  const contexts: OpenCodeContextBreakdown[] = [];
  const transport = new OpenCodeTransport({
    cwd: FAKE_CWD,
    model: "provider/model",
    effort: "high",
    systemPrompt: "system",
    supervisor: lease.supervisor,
    completedStepSink: (breakdown) => contexts.push(breakdown),
    ...options.transport,
  });
  cleanups.push(() => transport.close());
  const events: NormalizedEvent[] = [];
  const completions = () =>
    events.filter(
      (event): event is Completion => event.kind === "turn_completed",
    );
  // One turn: its events, from send() to its turn_completed. A case that ends
  // with its turn open leaves the wait behind: its throw is then nobody's, and
  // must not fail another test. An awaited turn still throws.
  const turn = (...args: Parameters<typeof runTurn>) => {
    const ended = runTurn(...args);
    ended.catch(() => {});
    return ended;
  };
  const runTurn = async (
    parts: { type: "text"; text: string }[] = [{ type: "text", text: "go" }],
    onEvent?: (event: NormalizedEvent) => void,
  ) => {
    const from = events.length;
    const ended = completions().length;
    await transport.send(parts, (event) => {
      events.push(event);
      onEvent?.(event);
    });
    await until(() => completions().length > ended);
    const own = events.slice(from);
    return { events: own, end: own.find((e) => e.kind === "turn_completed") };
  };
  return { fake, lease, transport, events, contexts, completions, turn };
}

export const kinds = (
  events: NormalizedEvent[],
  ...wanted: NormalizedEvent["kind"][]
) => events.filter((event) => wanted.includes(event.kind));
export const textOf = (events: NormalizedEvent[]) =>
  events.flatMap((e) => (e.kind === "assistant_text" ? [e.text] : [])).join("");
export const toolCalls = (events: NormalizedEvent[]) =>
  events.filter(
    (e): e is Extract<NormalizedEvent, { kind: "tool_call" }> =>
      e.kind === "tool_call",
  );
export const toolResults = (events: NormalizedEvent[]) =>
  events.filter(
    (e): e is Extract<NormalizedEvent, { kind: "tool_result" }> =>
      e.kind === "tool_result",
  );
export const approvals = (events: NormalizedEvent[]) =>
  events.filter(
    (e): e is Extract<NormalizedEvent, { kind: "approval_request" }> =>
      e.kind === "approval_request",
  );
