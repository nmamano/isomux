// The companion's outbound socket to the office: hello with a pairing code or
// a saved credential, then calls in and results out, with ping/pong.
import {
  COMPUTER_ACTIONS,
  COMPUTER_PROMPT_ANSWERS,
  COMPUTER_PROTOCOL,
  COMPUTER_SOCKET_PATH,
  type ComputerCall,
  type ComputerPromptAnswer,
  type ComputerPromptClosed,
  type ComputerPromptOpened,
  type ComputerResult,
} from "../shared/computer-protocol";

export type OfficeAuth = { code: string } | { credential: string };

export interface OfficeHooks {
  // The office paired this computer: save the credential.
  paired?(credential: string): void;
  // The office refused the code or credential: stop, pair again.
  refused?(): void;
  // The office speaks a newer protocol: update. With a credential the
  // connection keeps dialing; with only a pairing code it stops ("outdated").
  outdated?(): void;
  // The office let this computer in.
  ready?(): void;
  // The member's answer from a card in their Isomux Inbox (a promptAnswer
  // frame after the office let this computer in): core.answerPrompt.
  promptAnswer?(id: string, answer: ComputerPromptAnswer): void;
  // The prompts whose card is open (core.openPrompts): sent again each
  // time the office lets this computer in, since a closed socket closed
  // their cards.
  openPrompts?(): ComputerPromptOpened[];
  log?(line: string): void;
  // "connecting" at each dial (the first and every retry), "connected" when
  // the office accepts the hello (ready or paired).
  status?(status: "connecting" | "connected"): void;
  // Tests only: reconnect delays.
  reconnectMs?: number;
  // Tests only: how long without a frame from the office before the
  // companion leaves the socket and dials again.
  silenceMs?: number;
}

export interface OfficeConnection {
  close(): void;
  // Resolves when the connection stops for good: refused, closed, or
  // outdated with no credential to update with.
  readonly done: Promise<"refused" | "closed" | "outdated">;
  // From now on, answers each new call with code "companion_updating";
  // resolves when no call is in flight.
  drain(): Promise<void>;
  // Takes calls again.
  undrain(): void;
  // Asks the office to forget this computer. True when the office answered
  // "unpaired" (or "refused": it does not list the computer either); false
  // when not connected, on a close before an answer, or after timeoutMs
  // (default 5 s). Then the connection stops for good.
  unpair(timeoutMs?: number): Promise<boolean>;
  // Sends a prompt frame on the socket the office let in; dropped when
  // there is none (a reconnect sends openPrompts again, and the office
  // closed the cards of the old socket).
  sendPrompt(frame: ComputerPromptOpened | ComputerPromptClosed): void;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

// The office origin of a pairing key: https, or http for the loopback hosts
// only (the browser extension's rule). Undefined for anything else.
export function socketUrl(origin: string): string | undefined {
  const u = URL.parse(origin);
  if (!u || u.username || u.password) return undefined;
  if (u.protocol === "https:") return `wss://${u.host}${COMPUTER_SOCKET_PATH}`;
  if (u.protocol === "http:" && LOOPBACK.has(u.hostname))
    return `ws://${u.host}${COMPUTER_SOCKET_PATH}`;
  return undefined;
}

// A pairing key is "<office origin>#<code>". Undefined when it does not parse.
export function parsePairingKey(
  key: string,
): { origin: string; code: string } | undefined {
  const trimmed = key.trim();
  const hash = trimmed.indexOf("#");
  if (hash <= 0) return undefined;
  const origin = trimmed.slice(0, hash);
  const code = trimmed.slice(hash + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(code)) return undefined;
  const u = URL.parse(origin);
  if (!u || u.origin !== origin) return undefined;
  return { origin, code };
}

const MAX_RECONNECT_MS = 60_000;

export function connect(
  url: string,
  auth: OfficeAuth,
  handler: (call: ComputerCall) => Promise<ComputerResult>,
  hello: { companion: string; os: string; computerName: string },
  hooks: OfficeHooks = {},
): OfficeConnection {
  let current: OfficeAuth = auth;
  let socket: WebSocket | undefined;
  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let finish!: (how: "refused" | "closed" | "outdated") => void;
  const done = new Promise<"refused" | "closed" | "outdated">((resolve) => {
    finish = resolve;
  });
  // An update drains: new calls are answered as updating, and the drain
  // resolves when the calls in flight have answered.
  let draining = false;
  let inFlight = 0;
  const drained: (() => void)[] = [];
  const log = (line: string) => hooks.log?.(line);
  const status = (s: "connecting" | "connected") => {
    try {
      hooks.status?.(s);
    } catch {
      // The tray's trouble is not the connection's.
    }
  };
  const base = hooks.reconnectMs ?? 1000;
  // The office pings every 15 s. After a sleep or a network change a socket
  // can stay open here while the office closed it long ago.
  const silenceMs = hooks.silenceMs ?? 45_000;
  let silenceTimer: ReturnType<typeof setTimeout> | undefined;
  // The office answered this socket's hello (ready or paired).
  let letIn = false;
  // An unpair waiting for the office's answer.
  let unpairing: ((unpaired: boolean) => void) | undefined;
  let unpairTimer: ReturnType<typeof setTimeout> | undefined;
  const settleUnpair = (unpaired: boolean) => {
    const settle = unpairing;
    unpairing = undefined;
    clearTimeout(unpairTimer);
    settle?.(unpaired);
  };

  // The prompts with an open card, on a socket the office just let in: a
  // closed socket closed their cards at the office.
  const sendOpenPrompts = (ws: WebSocket) => {
    let frames: ComputerPromptOpened[] = [];
    try {
      frames = hooks.openPrompts?.() ?? [];
    } catch {
      frames = [];
    }
    for (const frame of frames)
      try {
        ws.send(JSON.stringify(frame));
      } catch {
        return;
      }
  };

  const stop = (how: "refused" | "closed" | "outdated") => {
    if (stopped) return;
    stopped = true;
    settleUnpair(false);
    clearTimeout(retryTimer);
    clearTimeout(silenceTimer);
    try {
      socket?.close();
    } catch {
      // already closed
    }
    finish(how);
  };

  const answer = (ws: WebSocket, result: ComputerResult) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(result));
  };

  const onCall = async (ws: WebSocket, m: Record<string, unknown>) => {
    const id = typeof m.id === "string" ? m.id : undefined;
    if (!id) return;
    const agent = m.agent as { id?: unknown; name?: unknown } | undefined;
    if (
      !agent ||
      typeof agent.id !== "string" ||
      typeof agent.name !== "string" ||
      !COMPUTER_ACTIONS.includes(m.action as ComputerCall["action"]) ||
      !m.args ||
      typeof m.args !== "object" ||
      Array.isArray(m.args)
    ) {
      answer(ws, {
        kind: "result",
        id,
        ok: false,
        code: "bad_call",
        error: "The call is not valid.",
      });
      return;
    }
    // A guard: a call read after the connection stopped must not run. Bun
    // delivers no frame after stop() closes the socket today.
    if (stopped) return;
    // The member picked Unpair: a call the office sent before it read the
    // unpair frame must not act on the computer.
    if (unpairing) {
      answer(ws, {
        kind: "result",
        id,
        ok: false,
        code: "companion_unpairing",
        error: "The member is unpairing this computer.",
      });
      return;
    }
    if (draining) {
      answer(ws, {
        kind: "result",
        id,
        ok: false,
        code: "companion_updating",
        error: "The companion is installing an update. Try again in a minute.",
      });
      return;
    }
    inFlight++;
    let result: ComputerResult;
    try {
      result = await handler({
        kind: "call",
        id,
        agent: { id: agent.id, name: agent.name },
        action: m.action as ComputerCall["action"],
        args: m.args as Record<string, unknown>,
      });
      result = { ...result, id };
    } catch (error) {
      log(`An action failed: ${(error as Error).message}`);
      result = {
        kind: "result",
        id,
        ok: false,
        code: "companion_error",
        error: "The companion could not run this action.",
      };
    } finally {
      inFlight--;
    }
    answer(ws, result);
    if (inFlight === 0) for (const resolve of drained.splice(0)) resolve();
  };

  const retry = () => {
    attempt++;
    const delay = Math.min(
      base * 2 ** Math.min(attempt - 1, 10),
      MAX_RECONNECT_MS,
    );
    retryTimer = setTimeout(open, delay);
  };

  const open = () => {
    if (stopped) return;
    status("connecting");
    const ws = new WebSocket(url);
    socket = ws;
    letIn = false;
    // A dead peer may never answer a close, so the socket is left at once.
    const heard = () => {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => {
        if (socket !== ws || stopped) return;
        if (unpairing) {
          stop("closed");
          return;
        }
        log("Lost the connection to the office. Connecting again...");
        socket = undefined;
        ws.onclose = null;
        ws.onmessage = null;
        try {
          ws.close();
        } catch {
          // already closed
        }
        retry();
      }, silenceMs);
    };
    heard();
    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          kind: "hello",
          version: COMPUTER_PROTOCOL,
          ...current,
          ...hello,
        }),
      );
    };
    ws.onmessage = (event) => {
      heard();
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!m || typeof m !== "object") return;
      switch (m.kind) {
        case "paired":
          if (typeof m.credential === "string") {
            current = { credential: m.credential };
            attempt = 0;
            letIn = true;
            hooks.paired?.(m.credential);
            log("Paired with the office.");
            status("connected");
            sendOpenPrompts(ws);
          }
          return;
        case "ready":
          attempt = 0;
          letIn = true;
          log("Connected to the office.");
          status("connected");
          hooks.ready?.();
          sendOpenPrompts(ws);
          return;
        case "outdated":
          // The office closes the socket next; with a credential the
          // companion dials again while it updates.
          hooks.outdated?.();
          if (!("credential" in current)) stop("outdated");
          return;
        case "refused":
          log(
            "The office refused this computer. Run the companion again to pair it.",
          );
          // The office does not list this computer either.
          settleUnpair(true);
          hooks.refused?.();
          stop("refused");
          return;
        case "unpaired":
          if (!unpairing) return;
          log("The office forgot this computer.");
          settleUnpair(true);
          stop("closed");
          return;
        case "ping":
          attempt = 0;
          ws.send(JSON.stringify({ kind: "pong" }));
          return;
        case "call":
          void onCall(ws, m);
          return;
        case "promptAnswer":
          if (
            letIn &&
            typeof m.id === "string" &&
            COMPUTER_PROMPT_ANSWERS.includes(m.answer as ComputerPromptAnswer)
          )
            try {
              hooks.promptAnswer?.(m.id, m.answer as ComputerPromptAnswer);
            } catch {
              // The core's trouble is not the connection's.
            }
          return;
      }
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      socket = undefined;
      clearTimeout(silenceTimer);
      if (stopped) return;
      // Closed before the office answered the unpair.
      if (unpairing) {
        stop("closed");
        return;
      }
      retry();
    };
    ws.onerror = () => {
      // onclose follows.
    };
  };
  open();
  return {
    close: () => stop("closed"),
    done,
    drain: () => {
      draining = true;
      if (inFlight === 0) return Promise.resolve();
      return new Promise<void>((resolve) => drained.push(resolve));
    },
    undrain: () => {
      draining = false;
    },
    sendPrompt: (frame) => {
      const ws = socket;
      if (stopped || !letIn || ws?.readyState !== WebSocket.OPEN) return;
      try {
        ws.send(JSON.stringify(frame));
      } catch {
        // closed meanwhile: the office closes its cards
      }
    },
    unpair: (timeoutMs = 5000) => {
      const ws = socket;
      if (stopped || unpairing || !letIn || ws?.readyState !== WebSocket.OPEN)
        return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        unpairing = resolve;
        unpairTimer = setTimeout(() => stop("closed"), timeoutMs);
        try {
          ws.send(JSON.stringify({ kind: "unpair" }));
        } catch {
          stop("closed");
        }
      });
    },
  };
}
