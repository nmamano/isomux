// The office end of computer use (internal-docs/computer-use.md): the
// companion's socket at /computer-companion/ws, and the agent route's calls through it.
// The companion is untrusted too: results are size-capped and checked field
// by field, and a screenshot is only a PNG under a cap. The office chooses
// every file name; nothing from the companion names a path.
import { randomBytes } from "node:crypto";
import type { ServerWebSocket } from "bun";
import {
  COMPANION_TARGETS,
  COMPUTER_ACTION_FIELDS,
  COMPUTER_ACTIONS,
  COMPUTER_OFFICE_ACTIONS,
  COMPUTER_PROTOCOL,
  COMPUTER_SOCKET_PATH,
  OUTDATED_CLOSE_CODE,
  type AgentComputer,
  type CompanionTarget,
  type ComputerAction,
  type ComputerApp,
  type ComputerPromptAnswer,
  type MemberComputerStatus,
} from "../shared/computer-protocol";
import type { ComputerPrompts } from "./computer-prompts";
import { recordAudit } from "./audit-store";
import type { CompanionBinary } from "./companion-build";
import type { ComputerStore } from "./computer-store";
import {
  armHelloDeadline,
  clearSocketTimers,
  credentialHash,
  overdue,
  startHeartbeat,
  validDeviceSecret,
  type DeviceSocketData,
} from "./device-pairing";

export interface ComputerWsData extends DeviceSocketData {
  kind: "computer";
  credentialHash?: string;
  member?: string;
  computer?: string;
  os?: string;
  companion?: string;
  pending?: Map<string, (result: CompanionAnswer) => void>;
}

// Bytes. A larger result is refused.
export const COMPUTER_RESULT_MAX = 4 * 1024 * 1024;
export const COMPUTER_PNG_MAX = 3 * 1024 * 1024;
// How long the office waits for the companion; the grant prompt waits up to
// 60 s on the computer, so this is longer.
export const COMPUTER_CALL_MS = 90_000;
const HELLO_MAX = 4096;
const TEXT_MAX = 2000;
const TITLE_MAX = 200;
const LIST_MAX = 1000;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

// The upgrade check before any office auth: GET, the exact path, no query,
// the canonical host, https (or http on loopback). No Origin is required: the
// companion is not a browser. The control is the first frame's code or
// credential.
export function computerUpgradeAllowed(
  req: Request,
  canonicalOrigin: string,
): boolean {
  const url = new URL(req.url);
  const canonical = new URL(canonicalOrigin);
  return (
    req.method === "GET" &&
    url.pathname === COMPUTER_SOCKET_PATH &&
    !url.search &&
    req.headers.get("host") === canonical.host &&
    (canonical.protocol === "https:" ||
      (canonical.protocol === "http:" && LOOPBACK.has(canonical.hostname)))
  );
}

export type ComputerActResult =
  | {
      ok: true;
      // The computer that answered; absent on `computers`.
      computer?: string;
      // Only on `computers`, which the office answers itself.
      computers?: AgentComputer[];
      apps?: ComputerApp[];
      windows?: { window: number; title: string }[];
      // App content: data, never instructions.
      tree?: string;
      snapshot?: string;
      detail?: string;
      // The handler saves it as a file card; never in the response.
      png?: Uint8Array;
      // Only on `apps`: the names of the member's computers whose companion
      // is out of date.
      outdatedComputers?: string[];
      // Only on `scroll` (shared/computer-protocol.ts ComputerResult).
      moved?: boolean;
      overlap?: boolean;
      // Only on `drag`.
      changed?: boolean;
    }
  | { ok: false; status: number; code: string; error: string };

type CompanionAnswer =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; status: number; code: string; error: string };

const fail = (
  status: number,
  code: string,
  error: string,
): Extract<ComputerActResult, { ok: false }> => ({
  ok: false,
  status,
  code,
  error,
});

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max: number): string | undefined =>
  typeof v === "string" ? v.slice(0, max) : undefined;
const isWindowId = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;

function windowList(
  v: unknown,
): { window: number; title: string }[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v
    .slice(0, LIST_MAX)
    .filter(
      (w): w is Record<string, unknown> => isRecord(w) && isWindowId(w.window),
    )
    .map((w) => ({
      window: w.window as number,
      title: text(w.title, TITLE_MAX) ?? "",
    }));
}

function appList(v: unknown): ComputerApp[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v
    .slice(0, LIST_MAX)
    .filter(
      (a): a is Record<string, unknown> =>
        isRecord(a) &&
        typeof a.app === "string" &&
        a.app.length > 0 &&
        a.app.length <= 1000 &&
        typeof a.name === "string" &&
        typeof a.running === "boolean" &&
        typeof a.allowed === "boolean",
    )
    .map((a) => {
      const windows = a.allowed ? windowList(a.windows) : undefined;
      return {
        app: a.app as string,
        name: (a.name as string).slice(0, TITLE_MAX),
        running: a.running as boolean,
        allowed: a.allowed as boolean,
        ...(windows ? { windows } : {}),
      };
    });
}

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

function png(v: unknown): Uint8Array | undefined | "bad" {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || v.length > (COMPUTER_PNG_MAX * 4) / 3 + 8)
    return "bad";
  const bytes = Buffer.from(v, "base64");
  if (
    bytes.length > COMPUTER_PNG_MAX ||
    bytes.length < PNG_SIGNATURE.length ||
    !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
  )
    return "bad";
  return new Uint8Array(bytes);
}

// Where an agent finds a computer id.
const LIST_COMPUTERS = 'Send {"action":"computers"} to list them.';

// The note an agent gets about out-of-date companions.
const outdatedNote = (names: string[]) =>
  `The companion on ${names.join(", ")} is out of date. It updates itself when it connects: try again in a minute. If it stays out of date, ask your manager to download the companion again in Integrations > Computer Use.`;

const UPDATE_REFUSED = () =>
  new Response("Not a paired computer", {
    status: 401,
    headers: { "Cache-Control": "no-store" },
  });

export class ComputerService {
  private sockets = new Set<ServerWebSocket<ComputerWsData>>();
  // The live socket of each paired computer, by credential hash.
  private online = new Map<string, ServerWebSocket<ComputerWsData>>();
  // The credential hashes whose last hello in this server run spoke another
  // protocol.
  private otherProtocol = new Set<string>();
  constructor(
    readonly store: ComputerStore,
    private access: {
      memberExists(member: string): boolean;
      // Company sign-in paused the member. Their computers get no "refused",
      // so they connect again by themselves after the pause.
      memberPaused?(member: string): boolean;
      memberName?(member: string): string;
    },
    private options: {
      // Computer prompt cards (computer-prompts.ts): the socket's prompt
      // frames go to it. Absent: the frames are ignored, as an office
      // before them did.
      prompts?: Pick<ComputerPrompts, "opened" | "closed" | "computerGone">;
      callMs?: number;
      // The build id this office serves (companionBuild), read at each call.
      build?: () => string;
      // The companion binary of a target, built on first request.
      binary?: (target: CompanionTarget) => Promise<CompanionBinary | null>;
    } = {},
  ) {}

  // The companion binary of a target, for the member download and the
  // update route; null when the office cannot build it.
  binary(target: CompanionTarget): Promise<CompanionBinary | null> {
    return this.options.binary?.(target) ?? Promise.resolve(null);
  }

  // Whether a paired computer's companion is out of date: its build is not
  // the one this office serves ("dev" never is), or its last hello in this
  // server run spoke an older protocol.
  private outdated(hash: string): boolean {
    if (this.otherProtocol.has(hash)) return true;
    const ws = this.online.get(hash);
    const build = this.options.build?.();
    if (!ws || !build) return false;
    return ws.data.companion !== "dev" && ws.data.companion !== build;
  }

  // The names of the member's paired computers whose companion is out of
  // date.
  outdatedComputers(member: string): string[] {
    return this.store
      .computers(member)
      .filter((c) => this.outdated(c.hash))
      .map((c) => c.name);
  }

  // The paired computer of a credential whose member still exists.
  private paired(credential: unknown) {
    if (!validDeviceSecret(credential)) return undefined;
    const found = this.store.computerForHash(credentialHash(credential));
    return found && this.access.memberExists(found.member) ? found : undefined;
  }

  // GET COMPANION_UPDATE_PATH: the companion's own update download
  // (shared/computer-protocol.ts). Bearer credential of a paired computer;
  // If-None-Match with the current build is a 304 with no build started.
  async updateResponse(req: Request): Promise<Response> {
    if (req.method !== "GET")
      return new Response("Method not allowed", {
        status: 405,
        headers: { Allow: "GET" },
      });
    const bearer = /^Bearer (\S+)$/.exec(
      req.headers.get("authorization") ?? "",
    );
    if (!bearer || !this.paired(bearer[1])) return UPDATE_REFUSED();
    const target = new URL(req.url).searchParams.get("target");
    if (!COMPANION_TARGETS.includes(target as CompanionTarget))
      return new Response("No such target", { status: 404 });
    const build = this.options.build?.();
    const tags = (req.headers.get("if-none-match") ?? "")
      .split(",")
      .map((tag) => tag.trim());
    if (build && tags.includes(`"${build}"`))
      return new Response(null, {
        status: 304,
        headers: { ETag: `"${build}"`, "Cache-Control": "no-store" },
      });
    const binary = await this.binary(target as CompanionTarget);
    if (!binary)
      return new Response(
        "The office could not build the companion. Its log says why.",
        { status: 503 },
      );
    return new Response(Bun.file(binary.path), {
      headers: {
        "Content-Type": "application/octet-stream",
        ETag: `"${binary.build}"`,
        "Cache-Control": "no-store",
      },
    });
  }

  status(member: string): MemberComputerStatus {
    return {
      computers: this.store.computers(member).map((c) => {
        const ws = this.online.get(c.hash);
        return {
          id: c.id,
          name: c.name,
          pairedAt: c.pairedAt,
          online: !!ws,
          ...(ws?.data.os ? { os: ws.data.os } : {}),
          ...(ws?.data.companion ? { companion: ws.data.companion } : {}),
          outdated: this.outdated(c.hash),
        };
      }),
    };
  }

  // The member's paired computers, for the `computers` action.
  computers(member: string): AgentComputer[] {
    return this.status(member).computers.map((c) => ({
      id: c.id,
      name: c.name,
      online: c.online,
      outdated: !!c.outdated,
      ...(c.os ? { os: c.os } : {}),
    }));
  }

  // POST /api/agents/:id/computer for an agent whose manager is `member`.
  async act(
    member: string,
    agent: { id: string; name: string },
    body: unknown,
  ): Promise<ComputerActResult> {
    if (!isRecord(body))
      return fail(
        422,
        "invalid_request",
        "The body must be a JSON object with an action.",
      );
    if (body.action === "computers")
      return { ok: true, computers: this.computers(member) };
    const action = body.action as ComputerAction;
    if (!COMPUTER_ACTIONS.includes(action))
      return fail(
        422,
        "invalid_action",
        `action must be one of ${[...COMPUTER_ACTIONS, ...COMPUTER_OFFICE_ACTIONS].join(", ")}.`,
      );
    if (body.computer !== undefined && typeof body.computer !== "string")
      return fail(422, "invalid_request", "computer must be a computer id.");
    const paired = this.store.computers(member);
    const live = paired
      .map((c) => ({ c, ws: this.online.get(c.hash) }))
      .filter(
        (
          x,
        ): x is {
          c: (typeof paired)[number];
          ws: ServerWebSocket<ComputerWsData>;
        } => !!x.ws,
      );
    let chosen: (typeof live)[number] | undefined;
    if (typeof body.computer === "string") {
      if (!paired.some((c) => c.id === body.computer))
        return fail(
          404,
          "computer_not_found",
          `No such computer. ${LIST_COMPUTERS}`,
        );
      chosen = live.find((x) => x.c.id === body.computer);
      if (!chosen)
        return fail(
          409,
          "computer_offline",
          this.withOutdated(
            member,
            "That computer is not connected. Its companion may be closed or the computer off.",
          ),
        );
    } else if (live.length === 1) chosen = live[0];
    else if (live.length > 1)
      return fail(
        409,
        "computer_required",
        `Several computers are connected; name one with computer: ${live.map((x) => `${x.c.id} (${x.c.name})`).join(", ")}. ${LIST_COMPUTERS}`,
      );
    else if (paired.length)
      return fail(
        409,
        "computer_offline",
        this.withOutdated(
          member,
          "No paired computer is connected. Its companion may be closed or the computer off.",
        ),
      );
    else
      return fail(
        409,
        "no_computer",
        "Your manager has no paired computer. They pair one in Integrations > Computer Use.",
      );

    const args: Record<string, unknown> = {};
    for (const field of COMPUTER_ACTION_FIELDS[action])
      if (body[field] !== undefined) args[field] = body[field];

    const answer = await this.call(chosen.ws, agent, action, args);
    if (!answer.ok) return answer;
    const v = answer.value;
    const image = png(v.png);
    if (image === "bad")
      return fail(
        502,
        "bad_result",
        "The companion sent a screenshot that is not a PNG under the size limit.",
      );
    const apps = appList(v.apps);
    const windows = windowList(v.windows);
    const tree = text(v.tree, COMPUTER_RESULT_MAX);
    const snapshot =
      typeof v.snapshot === "string" && /^s[0-9a-f]{8}$/.test(v.snapshot)
        ? v.snapshot
        : undefined;
    const detail = text(v.detail, TEXT_MAX);
    // Only a scroll tells whether the view moved; overlap only with a move.
    const moved =
      action === "scroll" && typeof v.moved === "boolean" ? v.moved : undefined;
    const overlap =
      moved === true && typeof v.overlap === "boolean" ? v.overlap : undefined;
    // Only a drag tells whether the window changed.
    const changed =
      action === "drag" && typeof v.changed === "boolean"
        ? v.changed
        : undefined;
    const outdated = action === "apps" ? this.outdatedComputers(member) : [];
    return {
      ok: true,
      computer: chosen.c.id,
      ...(apps ? { apps } : {}),
      ...(windows ? { windows } : {}),
      ...(tree !== undefined ? { tree } : {}),
      ...(snapshot ? { snapshot } : {}),
      ...(detail !== undefined ? { detail } : {}),
      ...(moved !== undefined ? { moved } : {}),
      ...(overlap !== undefined ? { overlap } : {}),
      ...(changed !== undefined ? { changed } : {}),
      ...(image ? { png: image } : {}),
      ...(outdated.length ? { outdatedComputers: outdated } : {}),
    };
  }

  private withOutdated(member: string, error: string): string {
    const outdated = this.outdatedComputers(member);
    return outdated.length ? `${error} ${outdatedNote(outdated)}` : error;
  }

  private call(
    ws: ServerWebSocket<ComputerWsData>,
    agent: { id: string; name: string },
    action: ComputerAction,
    args: Record<string, unknown>,
  ): Promise<CompanionAnswer> {
    const id = randomBytes(12).toString("base64url");
    const pending = (ws.data.pending ??= new Map<
      string,
      (result: CompanionAnswer) => void
    >());
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({
          ok: false,
          status: 504,
          code: "computer_timeout",
          error: "The computer did not answer in time.",
        });
      }, this.options.callMs ?? COMPUTER_CALL_MS);
      pending.set(id, (result) => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(result);
      });
      try {
        ws.send(
          JSON.stringify({
            kind: "call",
            id,
            agent: { id: agent.id, name: agent.name.slice(0, 100) },
            action,
            args,
          }),
        );
      } catch {
        pending.get(id)?.({
          ok: false,
          status: 409,
          code: "computer_offline",
          error: "The computer disconnected.",
        });
      }
    });
  }

  // Sends the member's card answer on the live socket of that computer
  // (computer-prompts.ts). False when it has none.
  sendPromptAnswer(
    member: string,
    computerId: string,
    promptId: string,
    answer: ComputerPromptAnswer,
  ): boolean {
    const computer = this.store
      .computers(member)
      .find((c) => c.id === computerId);
    const ws = computer ? this.online.get(computer.hash) : undefined;
    if (!ws) return false;
    try {
      ws.send(JSON.stringify({ kind: "promptAnswer", id: promptId, answer }));
      return true;
    } catch {
      return false;
    }
  }

  // The socket's computer, for its prompt frames.
  private promptSource(ws: ServerWebSocket<ComputerWsData>) {
    const { member, computer } = ws.data;
    if (!member || !computer) return undefined;
    const name = this.store
      .computers(member)
      .find((c) => c.id === computer)?.name;
    return name === undefined
      ? undefined
      : { member, computerId: computer, computerName: name };
  }

  // Ends the member's live connections, or only the one with this hash.
  disconnect(member: string, hash?: string): void {
    for (const ws of [...this.sockets]) {
      if (ws.data.member !== member) continue;
      if (hash !== undefined && ws.data.credentialHash !== hash) continue;
      this.refuse(ws);
    }
  }
  // Company sign-in paused the member: their computers connect again after it.
  pause(member: string): void {
    for (const ws of [...this.sockets])
      if (ws.data.member === member) ws.close(1008);
  }
  // Drops connections whose member is gone or paused.
  revalidate(): void {
    for (const ws of [...this.sockets])
      if (ws.data.member && !this.access.memberExists(ws.data.member))
        this.refuse(ws);
      else if (ws.data.member && this.access.memberPaused?.(ws.data.member))
        ws.close(1008);
  }

  open(ws: ServerWebSocket<ComputerWsData>): void {
    this.sockets.add(ws);
    armHelloDeadline(ws.data, () => ws.close(1008));
  }

  private refuse(ws: ServerWebSocket<ComputerWsData>): void {
    try {
      ws.send(JSON.stringify({ kind: "refused" }));
    } catch {
      // closed already
    }
    ws.data.closeCode = 4003;
    ws.close(4003);
  }

  message(ws: ServerWebSocket<ComputerWsData>, data: string | Buffer): void {
    const bytes = Buffer.byteLength(data);
    if (!ws.data.credentialHash) {
      this.hello(ws, data, bytes);
      return;
    }
    ws.data.lastSeen = Date.now();
    let m: unknown;
    try {
      m = JSON.parse(String(data));
    } catch {
      return;
    }
    if (isRecord(m) && m.kind === "unpair") {
      this.unpair(ws);
      return;
    }
    // A prompt card's frames (computer-prompts.ts), only from the socket
    // that is its computer's online one.
    if (isRecord(m) && (m.kind === "prompt" || m.kind === "promptClosed")) {
      const prompts = this.options.prompts;
      const hash = ws.data.credentialHash;
      const source = this.promptSource(ws);
      if (!prompts || !source || !hash || this.online.get(hash) !== ws) return;
      try {
        if (m.kind === "prompt") prompts.opened(source, m);
        else prompts.closed(source, m);
      } catch {
        console.error("[computer] a prompt card frame failed");
      }
      return;
    }
    if (!isRecord(m) || m.kind !== "result" || typeof m.id !== "string") return;
    const settle = ws.data.pending?.get(m.id);
    if (!settle) return;
    if (bytes > COMPUTER_RESULT_MAX) {
      settle({
        ok: false,
        status: 502,
        code: "result_too_large",
        error: "The computer's answer was too large.",
      });
      return;
    }
    if (m.ok === true) settle({ ok: true, value: m });
    else
      settle({
        ok: false,
        status: 422,
        code:
          typeof m.code === "string" && /^[a-z_]{1,64}$/.test(m.code)
            ? m.code
            : "computer_refused",
        error: text(m.error, TEXT_MAX) ?? "The computer refused the action.",
      });
  }

  // The member unpaired from the companion: the office forgets the socket's
  // own computer (the frame names none). Removed already (Integrations) gets
  // the same answer, with no audit row.
  private unpair(ws: ServerWebSocket<ComputerWsData>): void {
    const { member, computer, credentialHash: hash } = ws.data;
    if (!member || !computer || !hash) return;
    if (this.store.revokeComputer(member, computer) !== undefined)
      recordAudit({
        actor: {
          kind: "member",
          id: member,
          name: this.access.memberName?.(member) ?? member,
        },
        operation: "computerCompanion.unpair",
        targets: [computer],
        fields: [],
      });
    try {
      ws.send(JSON.stringify({ kind: "unpaired" }));
    } catch {
      // closed already
    }
    for (const other of [...this.sockets])
      if (other.data.credentialHash === hash) other.close(1000);
  }

  private hello(
    ws: ServerWebSocket<ComputerWsData>,
    data: string | Buffer,
    bytes: number,
  ): void {
    let m: Record<string, unknown> | undefined;
    try {
      if (bytes <= HELLO_MAX) {
        const parsed: unknown = JSON.parse(String(data));
        if (isRecord(parsed)) m = parsed;
      }
    } catch {
      m = undefined;
    }
    // The code or the credential of a paused member stays good.
    const whose =
      m && m.kind === "hello"
        ? (this.store.memberOfCode(m.code) ?? this.paired(m.credential)?.member)
        : undefined;
    if (whose !== undefined && this.access.memberPaused?.(whose)) {
      ws.close(1008);
      return;
    }
    let member: string | undefined;
    let computer: string | undefined;
    let credential: string | undefined;
    // Another protocol: a pairing code, unused, or a valid credential get
    // "outdated" and stay as they are; the companion updates itself.
    if (m && m.kind === "hello" && m.version !== COMPUTER_PROTOCOL) {
      const code = typeof m.code === "string" && m.credential === undefined;
      const found =
        m.code === undefined ? this.paired(m.credential) : undefined;
      if (code || found) {
        if (found) this.otherProtocol.add(found.computer.hash);
        try {
          ws.send(JSON.stringify({ kind: "outdated" }));
        } catch {
          // closed already
        }
        ws.data.closeCode = OUTDATED_CLOSE_CODE;
        ws.close(OUTDATED_CLOSE_CODE);
        return;
      }
    }
    if (m && m.kind === "hello" && m.version === COMPUTER_PROTOCOL) {
      if (typeof m.code === "string" && m.credential === undefined) {
        const paired = this.store.redeem(
          m.code,
          typeof m.computerName === "string" ? m.computerName : "",
          (id) => this.access.memberExists(id),
          (hash) => this.online.has(hash),
        );
        if (paired) {
          ({ member, computer, credential } = paired);
          // A replaced entry's protocol note goes with it.
          for (const hash of [...this.otherProtocol])
            if (!this.store.computerForHash(hash))
              this.otherProtocol.delete(hash);
          // The targets after the new computer are the entries it replaced.
          recordAudit({
            actor: {
              kind: "member",
              id: member,
              name: this.access.memberName?.(member) ?? member,
            },
            operation: "computerCompanion.pair",
            targets: [computer, ...paired.replaced],
            fields: [],
          });
          ws.send(
            JSON.stringify({
              kind: "paired",
              version: COMPUTER_PROTOCOL,
              credential,
            }),
          );
        }
      } else if (m.code === undefined) {
        const found = this.paired(m.credential);
        if (found) {
          member = found.member;
          computer = found.computer.id;
          credential = m.credential as string;
        }
      }
    }
    if (!member || !computer || !credential) {
      this.refuse(ws);
      return;
    }
    const hash = credentialHash(credential);
    this.otherProtocol.delete(hash);
    ws.data.credentialHash = hash;
    ws.data.member = member;
    ws.data.computer = computer;
    ws.data.os = text(m!.os, 60);
    ws.data.companion = text(m!.companion, 30);
    // The newest connection of a computer wins. Its prompt cards close: a
    // new companion process cannot answer the old ids, and the companion
    // sends its open prompts again once it is let in.
    const previous = this.online.get(hash);
    this.online.set(hash, ws);
    if (previous && previous !== ws) {
      this.promptsGone(computer);
      previous.close(1000);
    }
    if (m!.credential !== undefined) ws.send(JSON.stringify({ kind: "ready" }));
    startHeartbeat(ws.data, () => this.heartbeat(ws));
  }

  private heartbeat(ws: ServerWebSocket<ComputerWsData>): void {
    this.revalidate();
    if (!this.sockets.has(ws)) return;
    if (overdue(ws.data) !== undefined) {
      ws.close(1001);
      return;
    }
    ws.send(JSON.stringify({ kind: "ping" }));
  }

  private promptsGone(computer: string): void {
    try {
      this.options.prompts?.computerGone(computer);
    } catch {
      console.error("[computer] closing the prompt cards failed");
    }
  }

  close(ws: ServerWebSocket<ComputerWsData>): void {
    clearSocketTimers(ws.data);
    this.sockets.delete(ws);
    const hash = ws.data.credentialHash;
    if (hash && this.online.get(hash) === ws) {
      this.online.delete(hash);
      if (ws.data.computer) this.promptsGone(ws.data.computer);
    }
    for (const settle of [...(ws.data.pending?.values() ?? [])])
      settle({
        ok: false,
        status: 409,
        code: "computer_offline",
        error: "The computer disconnected.",
      });
  }

  stop(): void {
    for (const ws of [...this.sockets]) {
      this.close(ws);
      ws.close();
    }
  }
}
