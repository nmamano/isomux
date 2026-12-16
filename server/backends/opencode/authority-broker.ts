import { API_ROUTES } from "../../routes/table.ts";
import { matchRoute } from "../../routes/match.ts";
import { passesRouteStageOne } from "../../identity/dispatch.ts";
import { type Identity } from "../../identity/index.ts";
import { createHmac } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadOrCreateAppProxyKey } from "../../app-proxy-secret.ts";
import { STATE_ROOT } from "../../config.ts";
import { SPLIT_CONFIG } from "../../split/roots.ts";
import { chmodShare } from "../../split/share-mode.ts";
import { ensureMemberShareFolder } from "../../member-share-files.ts";
import {
  memberAuthoritySocketPath,
  openCodeAuthoritySocketPath,
} from "./office-proxy-shared.ts";
import {
  hostForEnv,
  memberShareOf,
  onMemberHostForgotten,
} from "../../member-hosts.ts";
import { memberOsUserState } from "../../member-os-users.ts";
import { readProcessHop, type ProcessHop } from "./process-identity.ts";
import {
  httpResponse,
  readPeerCredentials,
  socketFileDescriptor,
} from "../../unix-socket-server.ts";

import {
  BrokerResponseWriter,
  parseRequestHead,
  RequestHeadError,
  StreamingRequestBody,
  type RequestHead,
} from "./authority-request.ts";
import {
  agentCapabilities,
  capabilityFailureCode,
} from "../../policy/capabilities.ts";

// One transport's binding of the agent's handle. Two transports of one agent
// can be bound at once (a session swap while the old one closes): each has
// its own entry under the handle, and only an active one serves calls.
interface TurnBinding {
  agentId: string;
  token: string;
  active: boolean;
  // When activate() last ran, in activation order: on one server the latest
  // active binding serves.
  activation: number;
  serverPid: number;
  serverStartTicks: string;
  calls: number;
}

interface ConnectionData {
  peer: PeerIdentity | null;
  buffer: Buffer;
  handled: boolean;
  body: StreamingRequestBody | null;
  abort: AbortController;
  writer: BrokerResponseWriter | null;
}

export interface OpenCodeAuthorityBinding {
  readonly handle: string;
  // The broker's socket, which the agent's office calls name.
  readonly socketPath: string;
  activate(serverPid: number): string;
  deactivate(): void;
  unbind(): void;
}

// The connecting process as read when the broker accepts the connection. The
// request-time ancestry walk must start at this same process.
interface PeerIdentity {
  pid: number;
  uid: number;
  startTicks: string;
}

export interface OpenCodeAuthorityProcessReaders {
  readPeerCredentials(fd: number): { pid: number; uid: number } | null;
  readProcessHop(pid: number): ProcessHop | null;
}

const HOST_PROCESS_READERS: OpenCodeAuthorityProcessReaders = {
  readPeerCredentials,
  readProcessHop: (pid) => readProcessHop(pid),
};

const MAX_REQUEST_HEAD_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_CALLS_PER_TURN = 32;
const MAX_ANCESTRY_DEPTH = 32;
const PROXY_TIMEOUT_MS = 30_000;
const PORT = process.env.PORT || "4000";
const HANDLE_LENGTH = 32;

// The turn handle is the agent's, not the transport's (GitHub #113): an HMAC
// of the agent id under one office key, so text that carries it (a schedule
// prompt the agent wrote, its conversation) stays valid after an idle
// release, a session swap or an office restart, and the instructions stay
// the same text. The key loads at the first bind, never at import; only a
// successful load is cached.
let turnHandleKey: Buffer | null = null;

function agentTurnHandle(agentId: string): string {
  turnHandleKey ??= loadOrCreateAppProxyKey(
    join(STATE_ROOT, "secrets", "opencode-turn.key"),
  );
  return createHmac("sha256", turnHandleKey)
    .update(agentId)
    .digest("base64url")
    .slice(0, HANDLE_LENGTH);
}

// This ceiling admits every route available to an agent. The executor resolves
// the actual token and applies its capabilities and all live resource guards.
// Built at use, not at import: the set is the policy core's
// (server/policy/capabilities.ts), memoised there.
function agentCeiling(): Identity {
  return {
    scope: "agent",
    userId: null,
    role: "member",
    capabilities: agentCapabilities(true),
  };
}

export class OpenCodeAuthorityBroker {
  // Each handle's bindings, by the transport (owner) that bound it.
  private readonly turns = new Map<string, Map<symbol, TurnBinding>>();
  private activations = 0;
  private server: ReturnType<typeof Bun.listen<ConnectionData>> | null = null;

  constructor(
    private readonly socketPath = openCodeAuthoritySocketPath(),
    // The OpenCode processes run as the agent user: in split mode that is
    // not this process's uid.
    private readonly expectedUid = SPLIT_CONFIG?.agentUid ??
      process.getuid?.() ??
      -1,
    private readonly upstreamOrigin = `http://127.0.0.1:${PORT}`,
    private readonly readers = HOST_PROCESS_READERS,
    private readonly split = SPLIT_CONFIG !== null,
    // A member's broker: the share its socket is in. The folder gets the
    // member's group from the share (member-share-files.ts,
    // ensureMemberShareFolder), never from the office's chmod.
    private readonly memberShare: string | null = null,
  ) {}

  bind(agentId: string, token: string): OpenCodeAuthorityBinding {
    const handle = agentTurnHandle(agentId);
    this.ensureListening();
    const owner = Symbol(agentId);
    const binding: TurnBinding = {
      agentId,
      token,
      active: false,
      activation: 0,
      serverPid: 0,
      serverStartTicks: "",
      calls: 0,
    };
    const bindings = this.turns.get(handle) ?? new Map<symbol, TurnBinding>();
    bindings.set(owner, binding);
    this.turns.set(handle, bindings);
    const remove = () => {
      const current = this.turns.get(handle);
      if (current?.get(owner) !== binding) return;
      current.delete(owner);
      if (current.size === 0) this.turns.delete(handle);
    };
    return {
      handle,
      socketPath: this.socketPath,
      activate: (serverPid) => {
        binding.active = false;
        const identity = this.readers.readProcessHop(serverPid);
        if (!identity)
          throw new Error("OpenCode server process identity is unreadable.");
        // A close() since the bind cleared the map: bound again.
        if (this.turns.get(handle)?.get(owner) !== binding) {
          const current =
            this.turns.get(handle) ?? new Map<symbol, TurnBinding>();
          current.set(owner, binding);
          this.turns.set(handle, current);
        }
        binding.serverPid = serverPid;
        binding.serverStartTicks = identity.startTicks;
        binding.calls = 0;
        binding.activation = ++this.activations;
        binding.active = true;
        return handle;
      },
      deactivate: () => {
        binding.active = false;
      },
      unbind: () => {
        binding.active = false;
        remove();
      },
    };
  }

  // True when this broker listens (or will) at `socketPath` for `uid`.
  serves(socketPath: string, uid: number): boolean {
    return this.socketPath === socketPath && this.expectedUid === uid;
  }

  close(): void {
    this.turns.clear();
    this.server?.stop(true);
    this.server = null;
    rmSync(this.socketPath, { force: true });
  }

  private ensureListening(): void {
    if (this.server) return;
    const directory = dirname(this.socketPath);
    // Split mode: the agent user's group may pass through and connect; only
    // the server can create, rename or remove entries (design 3.1.1).
    if (this.memberShare) ensureMemberShareFolder(this.memberShare, directory);
    else {
      const directoryMode = this.split ? 0o2750 : 0o700;
      mkdirSync(directory, { recursive: true, mode: directoryMode });
      chmodShare(directory, directoryMode);
    }
    rmSync(this.socketPath, { force: true });
    this.server = Bun.listen<ConnectionData>({
      unix: this.socketPath,
      data: {
        peer: null,
        buffer: Buffer.alloc(0),
        handled: false,
        body: null,
        abort: new AbortController(),
        writer: null,
      },
      socket: {
        open: (socket) => {
          const fd = socketFileDescriptor(socket);
          socket.data = {
            peer: fd === null ? null : this.readPeer(fd),
            buffer: Buffer.alloc(0),
            handled: false,
            body: null,
            abort: new AbortController(),
            writer: new BrokerResponseWriter(socket),
          };
        },
        data: (socket, chunk) => {
          if (socket.data.body) {
            socket.data.body.push(chunk);
            return;
          }
          if (socket.data.handled) return;
          const buffer = Buffer.concat([socket.data.buffer, chunk]);
          const headEnd = buffer.indexOf("\r\n\r\n");
          if (
            (headEnd < 0 ? buffer.length : headEnd + 4) > MAX_REQUEST_HEAD_BYTES
          ) {
            socket.data.handled = true;
            socket.data.writer!.send(
              httpResponse(413, "OpenCode office request head is too large."),
            );
            return;
          }
          if (headEnd < 0) {
            socket.data.buffer = buffer;
            return;
          }
          socket.pause();
          socket.data.handled = true;
          socket.data.buffer = Buffer.alloc(0);
          let request: RequestHead;
          try {
            request = parseRequestHead(buffer.subarray(0, headEnd));
          } catch (error) {
            socket.data.writer!.send(
              httpResponse(
                error instanceof RequestHeadError ? error.status : 400,
                error instanceof RequestHeadError
                  ? error.message
                  : "Invalid OpenCode office request.",
              ),
            );
            return;
          }
          const body = new StreamingRequestBody(request.contentLength, socket);
          socket.data.body = body;
          const signal = AbortSignal.any([
            socket.data.abort.signal,
            AbortSignal.timeout(PROXY_TIMEOUT_MS),
          ]);
          signal.addEventListener(
            "abort",
            () => {
              body.abort(new Error("OpenCode office request aborted."));
              // A response already partly written cannot be replaced by a 502.
              // Bound a stalled reader too, and release its queued response.
              if (socket.data.writer?.draining) {
                socket.data.writer.close();
                socket.terminate();
              }
            },
            { once: true },
          );
          let initial: Buffer | null = buffer.subarray(headEnd + 4);
          void this.proxy(
            request,
            socket.data.peer,
            body.stream,
            signal,
            () => {
              const readBody = () => {
                body.admit(initial!);
                initial = null;
              };
              // Other Expect values are ignored. Never forward Expect upstream.
              if (
                request.headers.get("expect")?.toLowerCase() === "100-continue"
              )
                socket.data.writer!.interim(
                  Buffer.from("HTTP/1.1 100 Continue\r\n\r\n"),
                  readBody,
                );
              else readBody();
            },
          ).then(
            (response) => {
              body.abort(new Error("OpenCode office request finished."));
              socket.data.writer!.send(response);
            },
            () => {
              body.abort(new Error("OpenCode office request failed."));
              socket.data.writer!.send(
                httpResponse(502, "OpenCode office request failed."),
              );
            },
          );
        },
        drain: (socket) => {
          socket.data.writer?.drain();
        },
        close: (socket) => {
          socket.data.writer?.close();
          socket.data.abort.abort();
        },
        error: (socket) => {
          socket.data.writer?.close();
          socket.data.abort.abort();
        },
      },
    });
    // A process needs write permission on a socket to connect. Until this
    // chmod the socket is closed to the group, the safe direction.
    if (this.split || this.memberShare) chmodSync(this.socketPath, 0o660);
    // The member reaches the socket only through its group, which comes from
    // the folder. Else the share check would refuse it at their next connect.
    if (
      this.memberShare &&
      lstatSync(this.socketPath).gid !== lstatSync(this.memberShare).gid
    ) {
      this.close();
      throw new Error(
        `${this.socketPath} did not get the group of ${this.memberShare}`,
      );
    }
  }

  private readPeer(fd: number): PeerIdentity | null {
    const credentials = this.readers.readPeerCredentials(fd);
    if (!credentials) return null;
    const hop = this.readers.readProcessHop(credentials.pid);
    return hop ? { ...credentials, startTicks: hop.startTicks } : null;
  }

  private async proxy(
    request: RequestHead,
    peer: PeerIdentity | null,
    requestBody: ReadableStream<Uint8Array>,
    signal: AbortSignal,
    admit: () => void,
  ): Promise<Buffer> {
    const handle = request.headers.get("x-isomux-turn") ?? "";
    const bindings = this.turns.get(handle);
    const ancestry = peer
      ? readVerifiedAncestry(peer, (pid) => this.readers.readProcessHop(pid))
      : null;
    const ancestryText =
      ancestry?.map((hop) => `${hop.pid}:${hop.startTicks}`).join(",") ??
      "refused";
    console.info(
      `[opencode-office-proxy] agent=${bindings?.values().next().value?.agentId ?? "unknown"} peer=${peer?.pid ?? "unknown"} ancestry=${ancestryText} method=${request.method} path=${request.url.pathname}`,
    );
    if (peer?.uid !== this.expectedUid || !ancestry)
      return httpResponse(403, ancestryFailureMessage(ancestry));
    if (!bindings) return httpResponse(403, UNKNOWN_HANDLE_MESSAGE);
    // The active binding whose server the call runs under; on one server,
    // the latest activated.
    let turn: TurnBinding | null = null;
    for (const binding of bindings.values()) {
      if (!binding.active) continue;
      const serverHop = ancestry.find((hop) => hop.pid === binding.serverPid);
      if (serverHop?.startTicks !== binding.serverStartTicks) continue;
      if (!turn || binding.activation > turn.activation) turn = binding;
    }
    if (!turn) return httpResponse(403, ancestryFailureMessage(ancestry));
    if (turn.calls >= MAX_CALLS_PER_TURN)
      return httpResponse(
        429,
        "OpenCode office call limit reached for this turn.",
      );
    const matched = matchRoute(
      API_ROUTES,
      request.method,
      request.url.pathname,
    );
    let ceiling: Identity;
    try {
      ceiling = agentCeiling();
    } catch (err) {
      // The policy core could not build the set: 500 with its code, not the
      // 502 of a failed proxy.
      const failure = capabilityFailureCode(err);
      if (failure === null) throw err;
      return httpResponse(500, failure);
    }
    if (!matched || !passesRouteStageOne(matched.route.auth, ceiling))
      return httpResponse(
        403,
        "This Isomux API route is not available through OpenCode.",
      );
    turn.calls += 1;
    const upstream = new URL(request.url.pathname, this.upstreamOrigin);
    for (const [name, value] of request.url.searchParams)
      upstream.searchParams.append(name, value);
    const contentType = request.headers.get("content-type");
    admit();
    const response = await fetch(upstream, {
      method: request.method,
      headers: {
        authorization: `Bearer ${turn.token}`,
        ...(contentType !== null ? { "content-type": contentType } : {}),
        ...(request.contentLength
          ? { "content-length": String(request.contentLength) }
          : {}),
      },
      body: request.contentLength ? requestBody : undefined,
      signal,
    });
    const contentLength = response.headers.get("content-length");
    if (
      contentLength &&
      /^\d+$/.test(contentLength) &&
      Number(contentLength) > MAX_RESPONSE_BYTES
    ) {
      await response.body?.cancel();
      return httpResponse(
        502,
        "OpenCode office response exceeded the size limit.",
      );
    }
    const body = await readCappedResponse(response);
    if (!body)
      return httpResponse(
        502,
        "OpenCode office response exceeded the size limit.",
      );
    return httpResponse(
      response.status,
      scrubToken(body, turn.token),
      response.headers.get("content-type") ?? undefined,
    );
  }
}

// On the bytes, not on decoded text: an image (GET /api/apps/:name/thumbnail)
// passes unchanged, and a text body gets the same result as a string replace,
// because the token is ASCII.
function scrubToken(body: Buffer, token: string): Buffer {
  const needle = Buffer.from(token);
  if (needle.length === 0) return body;
  const parts: Buffer[] = [];
  let from = 0;
  for (
    let at = body.indexOf(needle);
    at !== -1;
    at = body.indexOf(needle, from)
  ) {
    parts.push(body.subarray(from, at), REDACTED);
    from = at + needle.length;
  }
  if (from === 0) return body;
  parts.push(body.subarray(from));
  return Buffer.concat(parts);
}

const REDACTED = Buffer.from("[REDACTED]");

async function readCappedResponse(response: Response): Promise<Buffer | null> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
}

const UNKNOWN_HANDLE_MESSAGE =
  "OpenCode office call refused because its turn header is unknown. Use the socket and turn header in your instructions.";

function ancestryFailureMessage(ancestry: ProcessHop[] | null): string {
  return ancestry
    ? "OpenCode office call refused because it did not come from the active server turn."
    : "OpenCode office call refused because its process ancestry was lost. Do not retry it in a loop: run the same call in the foreground, not through nohup, disown, a background job, or a daemon.";
}

function readVerifiedAncestry(
  peer: PeerIdentity,
  readHop: (pid: number) => ProcessHop | null,
): ProcessHop[] | null {
  const hops: ProcessHop[] = [];
  let current = peer.pid;
  for (let depth = 0; depth < MAX_ANCESTRY_DEPTH && current > 1; depth++) {
    const hop = readHop(current);
    if (!hop) return null;
    hops.push(hop);
    current = hop.parentPid;
  }
  if (current > 1) return null;
  // The walk must start at the process that connected. If it exited and its
  // pid was reused before the request arrived, start ticks differ.
  if (hops[0]?.startTicks !== peer.startTicks) return null;
  // Every hop is read again after the walk. If a process exits or a pid is
  // reused during the walk, start ticks differ and the request fails closed.
  for (const hop of hops) {
    if (readHop(hop.pid)?.startTicks !== hop.startTicks) return null;
  }
  return hops;
}

export const openCodeAuthorityBroker = new OpenCodeAuthorityBroker();

// One broker per OS user of members: <share>/authority/authority.sock, for
// that uid only. Its turn handles exist only there, so a handle of an agent on
// another OS user, or of an office agent, is refused on it. Members on one OS
// user share it (task 12c796b2): they can act as each other's agents anyway.
// The folder is 2750 with the member's group, from the setgid share, and the
// socket 0660 with that group.
const memberBrokers = new Map<string, OpenCodeAuthorityBroker>();
// The OS user name each member's broker was last made or found for, so a
// close finds it after the member's record changed.
const brokerOsUserOf = new Map<string, string>();

// The broker for an agent with `env`: the office's, or its member's. Throws
// for a member whose share or OS user is not known: their OpenCode does not
// start.
export function openCodeAuthorityBrokerForEnv(
  env: object | undefined,
): OpenCodeAuthorityBroker {
  const userId = hostForEnv(env).member;
  if (userId === undefined) return openCodeAuthorityBroker;
  const state = memberOsUserState(userId);
  const share = memberShareOf(userId);
  if (state.kind !== "isolated" || !share)
    throw new Error(`${userId} has no OS user of their own`);
  const socketPath = memberAuthoritySocketPath(share);
  const key = state.osUser.name;
  brokerOsUserOf.set(userId, key);
  const existing = memberBrokers.get(key);
  if (existing?.serves(socketPath, state.osUser.uid)) return existing;
  existing?.close();
  const broker = new OpenCodeAuthorityBroker(
    socketPath,
    state.osUser.uid,
    undefined,
    undefined,
    false,
    share,
  );
  memberBrokers.set(key, broker);
  return broker;
}

// Stops the broker of the member's OS user: its turn handles go, and its
// socket file is removed.
export function closeMemberAuthorityBroker(userId: string): void {
  const state = memberOsUserState(userId);
  const key =
    state.kind === "isolated" ? state.osUser.name : brokerOsUserOf.get(userId);
  brokerOsUserOf.delete(userId);
  if (key === undefined) return;
  memberBrokers.get(key)?.close();
  memberBrokers.delete(key);
}

// Disable or an undone enable (member-hosts.ts, forgetMemberHost): closed
// with the last member on the OS user, kept for the others.
onMemberHostForgotten((userId, last) => {
  if (last) closeMemberAuthorityBroker(userId);
  else brokerOsUserOf.delete(userId);
});
