import manifest from "../browser-extension/manifest.json";
import { credentialHash } from "./device-pairing";
import {
  BROWSER_EXTENSION_PROTOCOL,
  type BrowserGrantScope,
  type BridgePeer,
  type BrowserDisplay,
  EXTENSION_MAX_BYTES,
  type AgentTabsScope,
} from "../shared/browser-extension-protocol";
import { OfficeOrigins } from "./browser-office-gate";
import type { GrantClock } from "./browser-extension-grant";
import {
  ExtensionConnection,
  grantClock,
  type BrowserTab,
  routingTier,
  RESUME_GRACE_MS,
} from "./browser-extension-connection";

export { EXTENSION_MAX_BYTES };
export { LIFT_LINGER_MS } from "./browser-extension-draw-lease";

/** The browser and member of an offer whose browser is offline. */
export type OfflineOffer = { browser: string; member: string };

// An offer that a connection loss took: the extension offers it again with
// the same target when it reconnects. Only in memory: after an office
// restart, a target of a browser that has not reconnected yet is unknown.
type LostOffer = {
  credentialHash: string;
  memberId: string;
  scope: BrowserGrantScope;
  expiresAt: number | null;
};

export const browserCredentialHash = credentialHash;

// No HTTP listener or production route is registered here. The caller supplies
// a browser-only hash lookup and live member/agent authorization on every use.
// A member can pair several browsers; each credential has at most one live
// connection, and an agent sees the offers of all of them as one set. An
// agent also sees the "office" offers of other members who can reach it.
export class BrowserExtensionBridge {
  private live = new Map<string, ExtensionConnection>();
  // Offers lost to a connection loss, by target, until they come back or end.
  private lost = new Map<string, LostOffer>();
  readonly offices: OfficeOrigins;
  constructor(
    private readonly access: {
      memberForCredentialHash(hash: string): string | undefined;
      browserName?(hash: string): string;
      // The browser's id in the store, for agentTabBrowsers.
      browserId?(hash: string): string;
      mayUse(memberId: string, agentId: string): boolean;
      mayReach?(memberId: string, agentId: string): boolean;
      // The member who manages the agent, or undefined for an unknown agent.
      managerOf?(agentId: string): string | undefined;
      memberDisplay?(member: string): BrowserDisplay;
      agentDisplay?(agent: string): BrowserDisplay;
      agents?(member: string): string[];
      officeOrigins?(): string[];
      // The extension's store listing, sent in ready when there is one.
      storeUrl?: string | null;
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
    private clock: GrantClock = grantClock,
  ) {
    this.offices = new OfficeOrigins(() => access.officeOrigins?.() ?? []);
  }

  connect(credential: string, peer: BridgePeer): ExtensionConnection {
    const hash = browserCredentialHash(credential);
    const member = this.access.memberForCredentialHash(hash);
    if (!member) throw new Error("Browser connection refused");
    // A reconnect after a network change can come before the office sees the
    // old socket close: the new hello replaces that connection, whose ON
    // offers wait to resume as after any loss (task e95cef18).
    this.live.get(hash)?.close("replaced");
    const connection = new ExtensionConnection(
      member,
      peer,
      (agent) =>
        this.access.memberForCredentialHash(hash) === member &&
        this.access.mayUse(member, agent),
      () => {
        if (this.live.get(hash) === connection) this.live.delete(hash);
        for (const offer of connection.lostOffers)
          this.lost.set(offer.handle, {
            credentialHash: hash,
            memberId: member,
            scope: offer.scope,
            expiresAt: offer.expiresAt,
          });
        // Bounds the record without a timer.
        this.pruneLost();
      },
      this.access.memberDisplay
        ? () => this.access.memberDisplay!(member)
        : undefined,
      this.access.agentDisplay
        ? (agent) => this.access.agentDisplay!(agent)
        : undefined,
      () => this.access.agents?.(member) ?? [],
      this.clock,
      () => this.access.memberForCredentialHash(hash) === member,
      hash,
      // One individual offer per agent across all of the member's browsers,
      // including offers that are still attaching.
      (agent) => this.connections(member).some((c) => c.holdsAgent(agent)),
      this.offices,
      (agent) =>
        this.access.memberForCredentialHash(hash) === member &&
        !!this.access.mayReach?.(member, agent),
      (agent) => this.access.managerOf?.(agent),
      this.access.memberDisplay
        ? (other) => this.access.memberDisplay!(other)
        : undefined,
      this.access.share
        ? {
            room: (agent) => this.access.agentRoom?.(agent),
            roomOrder: () => this.access.roomOrder?.(member) ?? [],
            deliver: (agent, text) => this.access.share!(member, agent, text),
          }
        : undefined,
    );
    connection.onOfferEnded = (handle) => this.lost.delete(handle);
    this.live.set(hash, connection);
    try {
      peer.send({
        kind: "ready",
        version: BROWSER_EXTENSION_PROTOCOL,
        debuggerRecovery: true,
        // The extension sends its ON offers again after a connection loss.
        offerResume: true,
        // The office takes offers to every agent the member can reach.
        officeScope: true,
        // Members can let agents open their own tabs (task 73a9fb57).
        agentTabs: true,
        // The extension sends {kind:"access"} and offers "shared" tabs.
        access: true,
        // The extension sends {kind:"files"} and takes {kind:"reload"}.
        reload: true,
        // The extension sends {kind:"share"} (task 68da3968).
        ...(this.access.share ? { share: true } : {}),
        // The office's extension package, so an older extension can say so.
        package: manifest.version,
        // An unpacked extension links the store listing.
        ...(this.access.storeUrl ? { storeUrl: this.access.storeUrl } : {}),
        generation: connection.generation,
      });
      connection.sendMetadata();
    } catch (error) {
      connection.close("send_failed");
      throw error;
    }
    return connection;
  }

  connections(memberId: string): ExtensionConnection[] {
    return [...this.live.values()].filter((c) => c.memberId === memberId);
  }

  forCredentialHash(hash: string): ExtensionConnection | undefined {
    return this.live.get(hash);
  }

  // manager: the agent's manager, whose browsers come first.
  targets(manager: string | undefined, agent: string): BrowserTab[] {
    return this.offers(manager, agent).map(({ tab }) => tab);
  }

  // Every browser's offers the agent can use: another member's browser
  // yields only its "office" offers, since the others need the manager.
  private offers(
    manager: string | undefined,
    agent: string,
  ): { connection: ExtensionConnection; tab: BrowserTab }[] {
    const live = [...this.live.values()];
    return [
      ...live.filter((c) => c.memberId === manager),
      ...live.filter((c) => c.memberId !== manager),
    ].flatMap((connection) =>
      connection.targets(agent).map((t) => ({
        connection,
        tab: {
          target: t.target,
          scope: t.scope,
          browser: this.access.browserName?.(connection.credentialHash) ?? "",
          member: this.access.memberDisplay?.(connection.memberId).name ?? "",
          title: t.title,
          url: t.url,
          ...(t.officePageRefused ? { officePageRefused: true as const } : {}),
        },
      })),
    );
  }

  // Without a target: the agent's own tab, else a sole offer from
  // its manager's browsers, else a sole offer of another member.
  private choose(
    manager: string | undefined,
    agent: string,
  ): {
    offers: { connection: ExtensionConnection; tab: BrowserTab }[];
    chosen?: { connection: ExtensionConnection; tab: BrowserTab };
  } {
    const tier = routingTier(
      this.offers(manager, agent),
      (o) => o.tab.scope,
      (o) => o.connection.memberId === manager,
    );
    return { offers: tier, chosen: tier.length === 1 ? tier[0] : undefined };
  }

  resolve(
    manager: string | undefined,
    agent: string,
    target?: string,
  ):
    | {
        connection: ExtensionConnection;
        grant: string;
        target: string;
        offerOrigin: string | undefined;
        // A tab the agent opened, or a page its site opened from it.
        opened: boolean;
      }
    | undefined {
    const chosen =
      target !== undefined
        ? this.offers(manager, agent).find((o) => o.tab.target === target)
        : this.choose(manager, agent).chosen;
    if (!chosen) return undefined;
    const grant = chosen.connection.offered(agent, chosen.tab.target);
    return grant
      ? {
          connection: chosen.connection,
          grant,
          target: chosen.tab.target,
          offerOrigin: chosen.connection.offerOrigin(grant),
          opened: chosen.tab.scope.kind === "opened",
        }
      : undefined;
  }

  ambiguous(manager: string | undefined, agent: string): boolean {
    return this.choose(manager, agent).offers.length > 1;
  }

  /** The browser of the offer with this target when a connection loss took
   * it and it may come back with the same target, and the agent may use it. */
  offline(handle: string, agent: string): OfflineOffer | undefined {
    this.pruneLost();
    const offer = this.lost.get(handle);
    return offer && this.lostFor(offer, agent)
      ? this.lostDisplay(offer)
      : undefined;
  }

  /** The offers of the agent's own tabs (opened or offered to it alone)
   * whose browser is offline, as offline() reports them. */
  offlineOwn(agent: string): OfflineOffer[] {
    this.pruneLost();
    return [...this.lost.values()]
      .filter(
        ({ scope }) =>
          (scope.kind === "agent" || scope.kind === "opened") &&
          scope.agentId === agent,
      )
      .map((offer) => this.lostDisplay(offer));
  }

  // A lost offer stays while its browser is paired, its deadline has not
  // passed, and it can still come back: the browser is offline, its new
  // connection is offering it again, or that connection is younger than
  // RESUME_GRACE_MS. Any other end of the offer removes it at once
  // (onOfferEnded).
  private pruneLost(): void {
    const now = this.clock.now();
    for (const [handle, offer] of this.lost) {
      const live = this.live.get(offer.credentialHash);
      const state = live?.offerState(handle);
      const kept =
        this.access.memberForCredentialHash(offer.credentialHash) ===
          offer.memberId &&
        (offer.expiresAt === null || now < offer.expiresAt) &&
        (!live ||
          state === "attaching" ||
          (state === undefined && now - live.openedAt < RESUME_GRACE_MS));
      if (!kept) this.lost.delete(handle);
    }
  }

  // Who learns of a lost offer: the agents its scope gave it to, by the
  // member's reach now, since the browser's access left with it.
  private lostFor({ scope, memberId }: LostOffer, agent: string): boolean {
    switch (scope.kind) {
      case "agent":
      case "opened":
        return scope.agentId === agent;
      case "all":
        return this.access.mayUse(memberId, agent);
      default:
        return (
          this.access.mayUse(memberId, agent) ||
          !!this.access.mayReach?.(memberId, agent)
        );
    }
  }

  private lostDisplay(offer: LostOffer): OfflineOffer {
    return {
      browser: this.access.browserName?.(offer.credentialHash) ?? "",
      member: this.access.memberDisplay?.(offer.memberId).name ?? "",
    };
  }

  /** The connected browsers where the agent may open a tab: the manager's
   * first, then other members' browsers with agent tabs for All agents. */
  agentTabBrowsers(
    manager: string | undefined,
    agent: string,
  ): AgentTabBrowser[] {
    return this.openers(manager, agent).map(({ entry }) => entry);
  }

  /** Whether a connected browser of the manager lets the agent open a tab,
   * so open without a browser named uses it or asks for one. */
  mayOpen(manager: string | undefined, agent: string): boolean {
    return this.openers(manager, agent).some(
      (o) => o.connection.memberId === manager,
    );
  }

  private openers(
    manager: string | undefined,
    agent: string,
  ): {
    connection: ExtensionConnection;
    via: AgentTabsScope;
    entry: AgentTabBrowser;
  }[] {
    const live = [...this.live.values()];
    return [
      ...live.filter((c) => c.memberId === manager),
      ...live.filter((c) => c.memberId !== manager),
    ].flatMap((connection) => {
      const via = connection.openVia(agent);
      return via
        ? [
            {
              connection,
              via,
              entry: {
                id: this.access.browserId?.(connection.credentialHash) ?? "",
                browser:
                  this.access.browserName?.(connection.credentialHash) ?? "",
                member:
                  this.access.memberDisplay?.(connection.memberId).name ?? "",
              },
            },
          ]
        : [];
    });
  }

  /** Opens a tab for the agent in a browser of its manager, or in browser
   * (an id or a name from agentTabBrowsers). The tab shows about:blank; the
   * caller navigates it. */
  async open(
    manager: string | undefined,
    agent: string,
    browser?: string,
  ): Promise<OpenResult> {
    const openers = this.openers(manager, agent);
    const candidates =
      browser === undefined
        ? openers.filter((o) => o.connection.memberId === manager)
        : openers.filter(
            (o) => o.entry.id === browser || o.entry.browser === browser,
          );
    if (candidates.length > 1)
      return {
        ok: false,
        code: "browser_target_required",
        browsers: candidates.map((o) => o.entry),
      };
    const chosen = candidates[0];
    if (!chosen) {
      if (browser !== undefined) return { ok: false, code: "invalid_request" };
      return {
        ok: false,
        code:
          manager !== undefined && this.connections(manager).length
            ? "agent_tabs_off"
            : "browser_offline",
      };
    }
    const opened = await chosen.connection.openTab(
      agent,
      chosen.via,
      manager === undefined
        ? undefined
        : this.access.memberDisplay?.(manager).name,
    );
    return "target" in opened
      ? {
          ok: true,
          connection: chosen.connection,
          target: opened.target,
          browser: chosen.entry.browser,
          member: chosen.entry.member,
        }
      : { ok: false, code: opened.code };
  }
}

export type AgentTabBrowser = { id: string; browser: string; member: string };
export type OpenResult =
  | {
      ok: true;
      connection: ExtensionConnection;
      target: string;
      browser: string;
      member: string;
    }
  | {
      ok: false;
      code:
        | "agent_tabs_off"
        | "browser_offline"
        | "browser_target_required"
        | "invalid_request"
        | "action_failed";
      // The candidates, for browser_target_required.
      browsers?: AgentTabBrowser[];
    };
