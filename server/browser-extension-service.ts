import { recordAudit } from "./audit-store.ts";
import manifest from "../browser-extension/manifest.json";
import { browserDisplay } from "./browser-extension-display";
import type { ServerWebSocket } from "bun";
import {
  armHelloDeadline,
  clearSocketTimers,
  overdue,
  startHeartbeat,
  validDeviceSecret,
  type DeviceSocketData,
} from "./device-pairing";
import {
  BrowserExtensionBridge,
  EXTENSION_MAX_BYTES,
  browserCredentialHash,
  type ExtensionConnection,
} from "./browser-extension-bridge";
import {
  BrowserExtensionStore,
  extensionOrigin,
} from "./browser-extension-store";
import {
  BROWSER_EXTENSION_PROTOCOL,
  CHROME_WEB_STORE_URL,
  EXTENSION_SET_ACCESS_PACKAGE,
  extensionOutdated,
  fields,
  validExtensionPackage,
  type BrowserAccess,
  type Fields,
  type MemberBrowserStatus,
} from "../shared/browser-extension-protocol";

// The deadline, heartbeat, last message and close code are the shared device
// socket lifecycle (device-pairing.ts).
export interface ExtensionWsData extends DeviceSocketData {
  kind: "extension";
  origin: string;
  connection?: ExtensionConnection;
  credentialHash?: string;
}
export const EXTENSION_SOCKET_PATH = "/browser-extension/ws";
export { EXTENSION_MAX_BYTES };

// The host classifier runs first. This separate socket never uses office auth.
// The Origin check only keeps web pages out: a page cannot send a
// chrome-extension Origin, but any non-browser client can. The control is the
// first frame's pairing code or credential (both 256 bits, see
// browser-extension-store.ts). A wrong one closes the socket and leaves the
// member's live code and connections alone.
export function extensionUpgradeAllowed(
  req: Request,
  canonicalOrigin: string,
): boolean {
  const url = new URL(req.url);
  const canonical = new URL(canonicalOrigin);
  return (
    req.method === "GET" &&
    url.pathname === EXTENSION_SOCKET_PATH &&
    !url.search &&
    req.headers.get("host") === canonical.host &&
    (canonical.protocol === "https:" ||
      (canonical.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(canonical.hostname))) &&
    extensionOrigin(req.headers.get("origin") ?? "")
  );
}

export class BrowserExtensionService {
  readonly bridge: BrowserExtensionBridge;
  private sockets = new Set<ServerWebSocket<ExtensionWsData>>();
  // The package each credential's extension reported in this server run; null
  // when its hello had none (before 0.4.5). Read only for paired browsers.
  private packages = new Map<string, string | null>();
  // The credentials whose last hello in this server run said install store.
  private storeInstalls = new Set<string>();
  // A revalidate is queued for the next microtask (revalidateSoon).
  private revalidateQueued = false;
  private readonly storeUrl: string | null;
  constructor(
    readonly store: BrowserExtensionStore,
    private access: {
      memberExists(member: string): boolean;
      mayUse(member: string, agent: string): boolean;
      mayReach?(member: string, agent: string): boolean;
      managerOf?(agent: string): string | undefined;
      memberName?(member: string): string;
      agentName?(agent: string): string;
      agents?(member: string): string[];
      officeOrigins?(): string[];
      // A member paired a browser (step asks, task c71cb60f).
      paired?(member: string): void;
      // A browser told its access setting (browser-access asks, task
      // 09e2ea81).
      accessChanged?(): void;
      // The agent's room, for the share picker.
      agentRoom?(agent: string): { id: string; name: string } | undefined;
      // Room ids in the member's own order, for the share picker.
      roomOrder?(member: string): readonly string[];
      // Delivers a shared page to the agent as the member's message.
      share?(
        member: string,
        agentId: string,
        text: string,
      ): Promise<{ ok: true } | { ok: false; code: string }>;
    },
    // Tests only: the store listing, which is CHROME_WEB_STORE_URL in
    // production.
    options: { storeUrl?: string | null } = {},
  ) {
    this.storeUrl =
      options.storeUrl === undefined ? CHROME_WEB_STORE_URL : options.storeUrl;
    this.bridge = new BrowserExtensionBridge({
      memberForCredentialHash: (hash) => {
        const member = store.memberForHash(hash);
        return member && access.memberExists(member) ? member : undefined;
      },
      browserName: (hash) => store.browserForHash(hash)?.browser.name ?? "",
      browserId: (hash) => store.browserForHash(hash)?.browser.id ?? "",
      agents: (member) => access.agents?.(member) ?? [],
      mayUse: (member, agent) => access.mayUse(member, agent),
      mayReach: (member, agent) => !!access.mayReach?.(member, agent),
      managerOf: (agent) => access.managerOf?.(agent),
      officeOrigins: () => access.officeOrigins?.() ?? [],
      storeUrl: this.storeUrl,
      ...(access.agentRoom
        ? { agentRoom: (agent: string) => access.agentRoom!(agent) }
        : {}),
      ...(access.roomOrder
        ? { roomOrder: (member: string) => access.roomOrder!(member) }
        : {}),
      ...(access.share
        ? {
            // Audited without the page: the target is the agent.
            share: async (member: string, agentId: string, text: string) => {
              const result = await access.share!(member, agentId, text);
              if (result.ok)
                recordAudit({
                  actor: {
                    kind: "member",
                    id: member,
                    name: access.memberName?.(member) ?? member,
                  },
                  operation: "browserExtension.share",
                  targets: [agentId],
                  fields: [],
                });
              return result;
            },
          }
        : {}),
      ...(access.memberName && access.agentName
        ? {
            memberDisplay: (member: string) =>
              browserDisplay(member, access.memberName!(member)),
            agentDisplay: (agent: string) =>
              browserDisplay(agent, access.agentName!(agent)),
          }
        : {}),
    });
  }
  // Whose agents may open tabs in the browser, and the picked members when
  // the member picked some.
  private agentTabs(
    hash: string,
  ): Pick<MemberBrowserStatus["browsers"][number], "agentTabs" | "members"> {
    const connection = this.bridge.forCredentialHash(hash);
    const agentTabs = connection?.agentTabs ?? null;
    if (agentTabs !== "members") return { agentTabs };
    return {
      agentTabs,
      members: connection!.access.members.map((id) =>
        browserDisplay(id, this.access.memberName?.(id) ?? id),
      ),
    };
  }

  status(member: string): MemberBrowserStatus {
    const browsers = this.store.browsers(member).map((b) => {
      const reported = this.packages.get(b.hash);
      return {
        id: b.id,
        name: b.name,
        pairedAt: b.pairedAt,
        online: !!this.bridge.forCredentialHash(b.hash),
        ...(reported === undefined ? {} : { package: reported }),
        outdated: extensionOutdated(reported, manifest.version),
        reloadable: this.reloadable(b.hash),
        ...(this.storeInstalls.has(b.hash) ? { store: true } : {}),
        ...this.agentTabs(b.hash),
        ...(this.knownAccess(b.hash)
          ? { access: this.knownAccess(b.hash)! }
          : {}),
      };
    });
    return {
      member: browserDisplay(
        member,
        this.access.memberName?.(member) ?? member,
      ),
      version: manifest.version,
      ...(this.storeUrl ? { storeUrl: this.storeUrl } : {}),
      paired: browsers.length > 0,
      online: browsers.some((b) => b.online),
      browsers,
    };
  }
  // The access setting the online browser told; null before it did.
  private knownAccess(hash: string): BrowserAccess | null {
    const connection = this.bridge.forCredentialHash(hash);
    return connection?.accessKnown ? connection.access : null;
  }
  // One of the member's browsers, as a browser-access step reads it (task
  // 09e2ea81); null for no such browser of the member.
  browserAccess(
    member: string,
    browser: string,
  ): {
    name: string;
    online: boolean;
    access: BrowserAccess | null;
    setAccess: boolean;
    store: boolean;
  } | null {
    const record = this.store.browsers(member).find((b) => b.id === browser);
    if (!record) return null;
    const { hash, name } = record;
    const connection = this.bridge.forCredentialHash(hash);
    return {
      name,
      online: !!connection,
      access: this.knownAccess(hash),
      setAccess:
        !!connection &&
        !extensionOutdated(
          connection.extensionPackage,
          EXTENSION_SET_ACCESS_PACKAGE,
        ),
      store: this.storeInstalls.has(hash),
    };
  }
  memberExists(member: string): boolean {
    return this.access.memberExists(member);
  }
  // Online, with newer files on disk than the package of its hello.
  private reloadable(hash: string): boolean {
    const files = this.bridge.forCredentialHash(hash)?.files;
    const running = this.packages.get(hash);
    return !!files && !!running && extensionOutdated(running, files);
  }
  // Asks the member's browser to load the newer files on disk.
  reload(
    member: string,
    browser: string,
  ): "reloaded" | "browser_not_found" | "browser_offline" | "not_reloadable" {
    const hash = this.store
      .browsers(member)
      .find((b) => b.id === browser)?.hash;
    if (hash === undefined) return "browser_not_found";
    const connection = this.bridge.forCredentialHash(hash);
    if (!connection) return "browser_offline";
    if (!this.reloadable(hash)) return "not_reloadable";
    connection.reload();
    return "reloaded";
  }
  // Sets the access setting of the member's browser (task 09e2ea81): the
  // extension sets `access` only while its access equals `from`. "timeout":
  // no answer within SET_ACCESS_ANSWER_MS, or the connection ended first, so
  // the result is unknown.
  async setAccess(
    member: string,
    browser: string,
    from: BrowserAccess,
    access: BrowserAccess,
  ): Promise<
    | "set"
    | "browser_not_found"
    | "browser_offline"
    | "extension_outdated"
    | "access_changed"
    | "timeout"
  > {
    const now = this.browserAccess(member, browser);
    if (!now) return "browser_not_found";
    if (!now.online) return "browser_offline";
    if (!now.setAccess) return "extension_outdated";
    const hash = this.store
      .browsers(member)
      .find((b) => b.id === browser)!.hash;
    return this.bridge.forCredentialHash(hash)!.requestAccess(from, access);
  }
  // The member's paired browsers whose extension is out of date, and whether
  // each is a store install; with online, only the connected ones.
  outdatedBrowsers(
    member: string,
    online = false,
  ): { name: string; store: boolean }[] {
    return this.store
      .browsers(member)
      .filter(
        (b) =>
          extensionOutdated(this.packages.get(b.hash), manifest.version) &&
          (!online || !!this.bridge.forCredentialHash(b.hash)),
      )
      .map((b) => ({ name: b.name, store: this.storeInstalls.has(b.hash) }));
  }
  // Ends the member's live connections, or only the one with this credential.
  disconnect(
    member: string,
    terminal = false,
    credentialHash?: string,
    cause = "revoked",
  ): void {
    for (const ws of this.sockets) {
      if (ws.data.connection?.memberId !== member) continue;
      if (
        credentialHash !== undefined &&
        ws.data.credentialHash !== credentialHash
      )
        continue;
      if (terminal) ws.send(JSON.stringify({ kind: "refused" }));
      this.end(ws, cause, terminal ? 4003 : 1000);
    }
  }
  // The member changed their room order: their browsers get the share picker
  // in the new order.
  roomOrderChanged(member: string): void {
    for (const connection of this.bridge.connections(member)) {
      // The order is saved by now: a failed send neither fails the member's
      // request nor stops the resend to their other browsers.
      try {
        connection.sendMetadata();
      } catch (err) {
        console.warn(
          `[browser-extension] the resend after a room reorder failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  // revalidate() once, in a microtask: a synchronous burst of agent updates
  // costs one revalidate, and no socket message runs before it (task
  // c7917a93).
  revalidateSoon(): void {
    if (this.revalidateQueued) return;
    this.revalidateQueued = true;
    queueMicrotask(() => {
      this.revalidateQueued = false;
      // A throw here has no caller to go back to, and an unhandled one in a
      // microtask ends the process.
      try {
        this.revalidate();
      } catch (err) {
        console.warn(
          `[browser-extension] the revalidate after an agent update failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    });
  }
  revalidate(): void {
    for (const ws of this.sockets) {
      const connection = ws.data.connection;
      if (!connection) continue;
      if (!this.access.memberExists(connection.memberId))
        this.disconnect(connection.memberId, true, undefined, "member_removed");
      else connection.revalidate();
    }
  }
  open(ws: ServerWebSocket<ExtensionWsData>): void {
    this.sockets.add(ws);
    armHelloDeadline(ws.data, () => ws.close(1008));
  }
  message(ws: ServerWebSocket<ExtensionWsData>, data: string | Buffer): void {
    const bytes = Buffer.byteLength(data);
    const live = ws.data.connection;
    let msg: Fields | undefined;
    if (live) {
      ws.data.lastSeen = Date.now();
      // After the hello, a message the service cannot take ends this
      // connection with a code the extension reconnects after. Refused and
      // 4003 make it stop until the member pairs again (task f63edd81).
      try {
        msg = fields(JSON.parse(String(data)));
      } catch {
        this.end(ws, "bad_message", 1008, { bytes });
        return;
      }
      if (msg.kind === "pong") return;
      if (msg.kind !== "unpair") {
        try {
          if (bytes > EXTENSION_MAX_BYTES) live.receiveOversized(msg, bytes);
          else live.receive(msg, bytes);
        } catch {
          this.end(ws, "receive_error", 1008, { bytes });
        }
        return;
      }
    }
    try {
      if (!live && bytes > 4096) throw new Error();
      msg ??= fields(JSON.parse(String(data)));
      if (!ws.data.connection) {
        if (
          msg.version !== BROWSER_EXTENSION_PROTOCOL ||
          msg.kind !== "hello" ||
          !extensionOrigin(ws.data.origin) ||
          (msg.package !== undefined && !validExtensionPackage(msg.package))
        )
          throw new Error();
        let credential: string;
        if (typeof msg.code === "string" && msg.credential === undefined) {
          const paired = this.store.redeem(msg.code, ws.data.origin, (member) =>
            this.access.memberExists(member),
          );
          recordAudit({
            actor: {
              kind: "member",
              id: paired.member,
              name: this.access.memberName?.(paired.member) ?? paired.member,
            },
            operation: "browserExtension.pair",
            targets: [paired.browser],
            fields: [],
          });
          this.access.paired?.(paired.member);
          credential = paired.credential;
          ws.send(
            JSON.stringify({
              kind: "paired",
              version: BROWSER_EXTENSION_PROTOCOL,
              credential,
            }),
          );
        } else if (msg.code === undefined && validDeviceSecret(msg.credential))
          credential = msg.credential;
        else throw new Error();
        if (
          !this.store.memberForHash(
            browserCredentialHash(credential),
            ws.data.origin,
          )
        )
          throw new Error();
        ws.data.connection = this.bridge.connect(credential, {
          send: (value) => {
            ws.send(JSON.stringify(value));
          },
          close: () => ws.close(ws.data.closeCode),
        });
        console.info(
          "[browser-extension] " +
            JSON.stringify({
              reason: "connection_opened",
              generation: ws.data.connection.generation,
              auth: typeof msg.code === "string" ? "code" : "credential",
              ...(validExtensionPackage(msg.package)
                ? { package: msg.package }
                : {}),
            }),
        );
        ws.data.credentialHash = browserCredentialHash(credential);
        ws.data.connection.extensionPackage = validExtensionPackage(msg.package)
          ? msg.package
          : null;
        ws.data.connection.storeInstall = msg.install === "store";
        ws.data.connection.onAccess = () => this.access.accessChanged?.();
        this.packages.set(
          ws.data.credentialHash,
          ws.data.connection.extensionPackage,
        );
        // Any other install value is ignored: it only picks the update copy.
        if (msg.install === "store")
          this.storeInstalls.add(ws.data.credentialHash);
        else this.storeInstalls.delete(ws.data.credentialHash);
        startHeartbeat(ws.data, () => this.heartbeat(ws));
      } else if (msg.kind === "unpair") {
        const connection = ws.data.connection;
        if (
          msg.generation !== connection.generation ||
          this.bridge.forCredentialHash(ws.data.credentialHash!) !==
            connection ||
          !this.access.memberExists(connection.memberId) ||
          this.store.memberForHash(ws.data.credentialHash!, ws.data.origin) !==
            connection.memberId
        )
          throw new Error();
        const browser = this.store.browserForHash(ws.data.credentialHash!)!;
        this.store.revokeBrowser(connection.memberId, browser.browser.id);
        recordAudit({
          actor: {
            kind: "member",
            id: connection.memberId,
            name:
              this.access.memberName?.(connection.memberId) ??
              connection.memberId,
          },
          operation: "browserExtension.unpair",
          targets: [browser.browser.id],
          fields: [],
        });
        ws.send(
          JSON.stringify({
            kind: "unpaired",
            generation: connection.generation,
          }),
        );
        connection.close("unpaired");
      }
    } catch {
      ws.send(JSON.stringify({ kind: "refused" }));
      this.end(ws, "refused", 4003);
    }
  }
  // Ends the socket's connection with a logged cause, and the socket with
  // code.
  private end(
    ws: ServerWebSocket<ExtensionWsData>,
    cause: string,
    code: number,
    detail: Fields = {},
  ): void {
    ws.data.closeCode = code;
    ws.data.connection?.close(cause, detail);
    ws.close(code);
  }
  heartbeat(ws: ServerWebSocket<ExtensionWsData>): void {
    this.revalidate();
    if (!this.sockets.has(ws)) return;
    const silent = overdue(ws.data);
    if (silent !== undefined) {
      ws.data.connection?.close("pong_overdue", {
        msSinceLastMessage: silent,
      });
      return;
    }
    ws.send(
      JSON.stringify({
        kind: "ping",
        generation: ws.data.connection?.generation,
      }),
    );
  }
  close(
    ws: ServerWebSocket<ExtensionWsData>,
    code?: number,
    reason?: string,
  ): void {
    clearSocketTimers(ws.data);
    this.sockets.delete(ws);
    ws.data.connection?.close("socket_closed", {
      ...(code === undefined ? {} : { code }),
      ...(reason ? { closeReason: reason.slice(0, 120) } : {}),
    });
  }
  stop(): void {
    for (const ws of [...this.sockets]) {
      this.close(ws);
      ws.close();
    }
  }
}
