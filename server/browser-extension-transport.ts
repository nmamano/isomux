import type { ConnectOverCDPTransport } from "playwright-core";
import type { ExtensionConnection } from "./browser-extension-connection";

type Message = {
  id?: unknown;
  sessionId?: unknown;
  method?: unknown;
  params?: { type?: unknown };
};

// Public Playwright seam. Agent CDP never traverses an HTTP/WS endpoint.
export function browserExtensionTransport(
  connection: ExtensionConnection,
  agentId: string,
  retainGrant = false,
  target?: string,
): ConnectOverCDPTransport & {
  signal: AbortSignal;
  inputs: number;
  mouseReleases: number;
  beforeInput?: () => Promise<boolean>;
  held?: Promise<void>;
} {
  let closed = false;
  // The Input commands that wait for beforeInput.
  let waiting: Message[] | undefined;
  const deliver = (message: Message) => {
    if (
      message.method === "Input.dispatchMouseEvent" &&
      message.params?.type === "mouseReleased"
    )
      transport.mouseReleases++;
    void assignment.receive(message);
  };
  const hold = async (hook: () => Promise<boolean>) => {
    // A hook that fails left no record of the page: its input does not go out.
    const send = await hook().catch(() => false);
    const messages = waiting!;
    waiting = undefined;
    for (const message of messages) {
      if (closed) return;
      if (send) deliver(message);
      else
        transport.onmessage?.({
          id: message.id,
          sessionId: message.sessionId,
          error: { code: -32000, message: "The action ended before its input" },
        });
    }
  };
  const controller = new AbortController();
  const transport: ConnectOverCDPTransport & {
    signal: AbortSignal;
    inputs: number;
    mouseReleases: number;
    // One-shot, set by one action: its first Input command, and those after
    // it, wait for the answer. False drops them with an error answer.
    beforeInput?: () => Promise<boolean>;
    // Settles when the Input commands that wait are sent or dropped.
    held?: Promise<void>;
  } = {
    signal: controller.signal,
    // Input commands sent so far. An action that sent none dispatched no input.
    inputs: 0,
    // Mouse releases handed to the browser bridge, not proof the page applied them.
    mouseReleases: 0,
    send(message) {
      if (closed || !assignment)
        throw new Error("Browser transport is not available");
      const command = message as Message;
      const { method } = command;
      if (typeof method !== "string" || !method.startsWith("Input."))
        return deliver(command);
      // Counted at once: an action that ends during the wait has an unknown
      // outcome.
      transport.inputs++;
      if (waiting) return void waiting.push(command);
      const hook = transport.beforeInput;
      if (!hook) return deliver(command);
      transport.beforeInput = undefined;
      waiting = [command];
      transport.held = hold(hook);
    },
    close() {
      if (closed) return;
      closed = true;
      controller.abort();
      assignment?.close();
      // Playwright records a command callback after send returns. Deliver close
      // on the next microtask so a synchronous refusal cannot strand that call.
      queueMicrotask(() =>
        transport.onclose?.(
          "Browser control ended; pending outcomes may be unknown",
        ),
      );
    },
  };
  const assignment = connection.assign(
    agentId,
    {
      send: (message) => {
        if (!closed) transport.onmessage?.(message);
      },
      close: () => transport.close(),
    },
    retainGrant,
    target,
  );
  return transport;
}
