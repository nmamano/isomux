// One connection of a member's browser extension: its grants, their clients, and
// the commands and events between them. The connections of all browsers:
// browser-extension-bridge.ts.

import {
  BROWSER_REATTACH_MS,
  SET_ACCESS_ANSWER_MS,
  type BrowserSetAccessMessage,
  validGrantDuration,
  validGrantExpiry,
  validGrantScope,
  type BrowserGrantScope,
  type BrowserGrantDuration,
  fields,
  pageCommandAllowed,
  SCREENCAST_KICK_PARAMS,
  type BridgePeer,
  type Fields,
  type BrowserDisplay,
  EXTENSION_MAX_BYTES,
  httpOrigin,
  trimOversizedEvent,
  BROWSER_ATTACH_FAILURES,
  type BrowserAttachFailure,
  type AgentTabsScope,
  type BrowserAccess,
  validBrowserAccess,
  validAgentTabsScope,
  validExtensionPackage,
  extensionOutdated,
  type ShareAgent,
} from "../shared/browser-extension-protocol";
import {
  OFFICE_MARKER_HEADER,
  OfficeOrigins,
  officeAppSignIn,
  officePageRefused,
} from "./browser-office-gate";
import {
  clipInDips,
  countReceived,
  envelope,
  eventMethod,
  extensionCause,
  largestReceived,
  listen,
} from "./browser-extension-bridge-helpers";
import type { ScreencastMethod } from "./browser-extension-draw-lease";
import {
  type GrantClock,
  type Assignment,
  type Leave,
  newAssignment,
  leafOf,
  announcePage,
  pageIdOf,
  forgetSession,
  type GrantKind,
  type GrantState,
  noPeer,
  type Resume,
  leavePage,
  openedResume,
  pageEvent,
  type ChildFrame,
  clientTarget,
  announceChildren,
} from "./browser-extension-grant";
import { type PageShares, sharePage } from "./browser-extension-share";

const COMMAND_TIMED_OUT = "Browser command timed out";

// How long a new connection of a browser may take to offer again the tabs
// it held before a connection loss, before their targets read as gone.
export const RESUME_GRACE_MS = 10_000;

// The offers an action without a target chooses from: the agent's own tabs
// (the tabs it opened, and an individual offer from an extension older than
// 0.6.0), else the shared offers (all, office, shared) of its manager's
// browsers, else the shared offers of other members. The one rule for the
// bridge and for each connection.
export function routingTier<T>(
  offers: T[],
  scope: (offer: T) => BrowserGrantScope,
  fromManager: (offer: T) => boolean,
): T[] {
  const own = offers.filter((o) => {
    const kind = scope(o).kind;
    return kind === "agent" || kind === "opened";
  });
  if (own.length) return own;
  const managers = offers.filter(fromManager);
  return managers.length ? managers : offers;
}

// An opened tab starts on about:blank; any other page must be http(s).
const openedPageAllowed = (url: string): boolean =>
  url === "about:blank" || /^https?:\/\//.test(url);

// How long a timed-out command or action may still fence its grant before
// the office retires the grant's CDP client and drops its pending commands.
export const FENCE_CEILING_MS = 30_000;

type Pending = {
  assignment: string;
  resolve(value: Fields): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  done: Promise<void>;
  settled(): void;
  timedOut: boolean;
  // For the logs: the CDP method (or the bridge method) and its session.
  method: string;
  session: "main" | "popup" | "child";
  // The CDP session the command went to; undefined for the tab's own.
  sessionId?: string;
};
export const grantClock: GrantClock = {
  now: () => Date.now(),
  schedule(callback, delayMs) {
    const timer = setTimeout(callback, delayMs);
    timer.unref?.();
    return () => clearTimeout(timer);
  },
};
// Chrome can leave a capture of a hidden tab unanswered while no other tab
// draws (Chrome 151 under Xvfb, task c04479de). A screencast on the tab makes
// Chrome draw it, and the capture then answers with its own image. A second
// capture frees it too, but two captures of one tab in flight can leave the
// tab frozen or empty in the member's window (task f6dc01e6), so the bridge
// never sends a capture of its own. Every capture is a client command, which
// holds the screencast (LIFT_LINGER_MS); one still unanswered after
// CAPTURE_KICK_MS is logged.
export const CAPTURE_KICK_MS = 300;
// Extensions before this version refuse the screencast commands.
export const EXTENSION_KICK_PACKAGE = "0.7.2";
// The client a dispatch came from: its work sends nothing once it left.
type Client = { peer: BridgePeer; actor: string };

// A timed-out action's work in flight, from ExtensionConnection.fence().
export type ActionFence = { held(): boolean; lift(): void };

export type BrowserTab = {
  target: string;
  scope: BrowserGrantScope;
  browser: string;
  // The member whose browser it is.
  member: string;
  title: string;
  url: string;
  officePageRefused?: true;
};

// Why a grant ended, in its grant_released line (task 694e958e).
type ReleaseCause =
  | "agent_tabs_changed"
  | "attach_timeout"
  | "bad_client_message"
  | "check_failed"
  | "client_closed"
  | "connection_closed"
  | "expired"
  | "extension_detached"
  | "message_expired"
  | "message_unauthorized"
  | "offer_failed"
  | "receive_error"
  | "recovery_timeout"
  | "recovery_unexpected"
  | "revalidate_expired"
  | "revalidate_unauthorized"
  | "revoked"
  | "too_large";

// A command the extension answered with a failure. An attach failure carries
// the extension's reason when it is one from the list.
class CommandFailedError extends Error {
  readonly attachReason?: BrowserAttachFailure;
  constructor(reason: unknown) {
    super("Browser command failed");
    if (BROWSER_ATTACH_FAILURES.some((known) => known === reason))
      this.attachReason = reason as BrowserAttachFailure;
  }
}

const LIVE: readonly GrantKind[] = [
  "creating",
  "offered",
  "attached",
  "recovering",
];

export class ExtensionConnection {
  readonly generation = crypto.randomUUID();
  // The version of the extension files on disk, from the last files report.
  files?: string;
  // The extension's package from its hello; null when it carried none.
  extensionPackage?: string | null;
  // Its hello said it is a store install.
  storeInstall = false;
  // When the connection opened, on the grant clock.
  readonly openedAt: number;
  // The offers that its close took, for the bridge to remember; set before
  // onClose runs.
  lostOffers: {
    handle: string;
    scope: BrowserGrantScope;
    expiresAt: number | null;
  }[] = [];
  // An offer ended for another reason than the connection loss.
  onOfferEnded?: (handle: string) => void;
  // The extension told its access setting: at the connect, and after each
  // change.
  onAccess?: () => void;
  // The extension told its access setting on this connection. Until then
  // browserAccess is only the default.
  accessKnown = false;
  // The setAccess frames that wait for their result, by id.
  private accessSets = new Map<
    string,
    (answer: "set" | "access_changed" | "timeout") => void
  >();
  private active = true;
  private sequence = 0;
  private pending = new Map<number, Pending>();
  // Screencast commands of draw leases not yet answered, to the grant id:
  // their answers reach no client, and a refused one is logged (lift).
  private kicks = new Map<number, string>();
  private assignments = new Map<string, Assignment>();
  private gateListeners = new Map<string, Set<() => void>>();
  private tooLargeListeners = new Map<string, Set<() => void>>();
  // leaveOffice waits, keyed by the page session they navigate.
  private leaves = new Set<Leave>();
  constructor(
    readonly memberId: string,
    private peer: BridgePeer,
    private authorize: (agentId: string) => boolean,
    private onClose: () => void,
    private memberDisplay?: () => BrowserDisplay,
    private agentDisplay?: (agent: string) => BrowserDisplay,
    private agents: () => string[] = () => [],
    private clock: GrantClock = grantClock,
    private ownerValid: () => boolean = () => true,
    readonly credentialHash = "",
    private agentTaken: (agentId: string) => boolean = (agentId) =>
      this.holdsAgent(agentId),
    readonly offices: OfficeOrigins = new OfficeOrigins(() => []),
    // Every agent the member can reach: the audience of an "office" offer.
    private reach: (agentId: string) => boolean = () => false,
    private managerOf: (agentId: string) => string | undefined = () =>
      undefined,
    private otherMemberDisplay?: (member: string) => BrowserDisplay,
    // The office takes shares: the agent's room, the member's room order, and
    // the delivery of the message as the member's.
    private shares?: PageShares,
  ) {
    this.openedAt = clock.now();
    // A new office origin can refuse a page that committed before it was known.
    this.stopLearning = offices.onLearn(() => {
      for (const a of this.assignments.values())
        for (const [key, page] of a.pages)
          if (page.url !== undefined && this.officeRefused(a, page.url))
            this.closeGate(a, key);
    });
  }
  private stopLearning: () => void;
  // Until the extension says, only the member's own agents use the browser.
  private browserAccess: BrowserAccess = {
    agents: "mine",
    members: [],
    openTabs: false,
  };

  // How agent may open a tab here, or undefined: "all" when the member
  // manages the agent, "office" when the access admits it otherwise. via
  // only names the tab's manager in the popup; the access decides.
  openVia(agent: string): AgentTabsScope | undefined {
    if (!this.active || !this.browserAccess.openTabs || !this.admits(agent))
      return;
    return this.authorize(agent) ? "all" : "office";
  }

  /** Opens an about:blank tab for agent in this browser. Resolves with its
   * target, or with why it was not opened; a failed open leaves no grant. */
  async openTab(
    agent: string,
    via: AgentTabsScope,
    managerName?: string,
  ): Promise<
    { target: string } | { code: "agent_tabs_off" | "action_failed" }
  > {
    const scope: BrowserGrantScope = { kind: "opened", agentId: agent, via };
    if (this.openVia(agent) !== via) return { code: "agent_tabs_off" };
    const a = newAssignment(
      this.credentialHash,
      this.clock,
      crypto.randomUUID(),
      scope,
      0,
    );
    this.assignments.set(a.id, a);
    const failure = await this.establish(a, "open", {
      agentId: agent,
      agentName: this.agentDisplay?.(agent).name ?? agent,
      scope,
      ...(via === "office" && managerName ? { managerName } : {}),
    });
    if (!failure) return { target: a.handle };
    return {
      code:
        failure instanceof CommandFailedError &&
        failure.attachReason === "agent_tabs_off"
          ? "agent_tabs_off"
          : "action_failed",
    };
  }

  // The member changed the access: tabs agents opened that it no longer
  // admits end, and so do the live clients of agents it no longer admits.
  private setAccess(access: BrowserAccess): void {
    this.browserAccess = access;
    for (const a of [...this.assignments.values()])
      if (a.scope.kind === "opened" && !this.authorized(a))
        this.release(a, "agent_tabs_changed");
      else this.cutActor(a, "access_changed");
    this.sendMetadata();
  }

  // An extension older than access sends only its agent tabs setting.
  private setAgentTabs(scope: AgentTabsScope | null): void {
    this.setAccess({
      agents:
        scope === null
          ? this.browserAccess.agents
          : scope === "office"
            ? "office"
            : "mine",
      members: this.browserAccess.members,
      openTabs: scope !== null,
    });
  }

  // A grant's live client whose agent may no longer use it is cut; the grant
  // stays for the agents that still may.
  private cutActor(a: Assignment, cause: string): void {
    if (
      a.state.kind === "attached" &&
      a.actor !== undefined &&
      !this.accessible(a, a.actor)
    )
      this.retireClient(a.id, cause);
  }

  /** The member's access setting, as the extension last said. */
  get access(): BrowserAccess {
    return this.browserAccess;
  }

  /** Whose agents may open tabs in this browser: "all" for the member's own
   * agents, "members" also the picked members', "office" every agent they
   * reach; null when agent tabs are off or the extension never said. */
  get agentTabs(): "all" | "members" | "office" | null {
    const { agents, openTabs } = this.browserAccess;
    if (!openTabs) return null;
    return agents === "mine" ? "all" : agents;
  }

  /** Asks the extension to set the member's access setting, which it does
   * only while its setting equals `from`. "timeout": no answer came in time or
   * the connection ended first, so the outcome is unknown. */
  requestAccess(
    from: BrowserAccess,
    access: BrowserAccess,
  ): Promise<"set" | "access_changed" | "timeout"> {
    if (!this.active) return Promise.resolve("timeout");
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const settle = (answer: "set" | "access_changed" | "timeout") => {
        clearTimeout(timer);
        this.accessSets.delete(id);
        resolve(answer);
      };
      const timer = setTimeout(() => settle("timeout"), SET_ACCESS_ANSWER_MS);
      this.accessSets.set(id, settle);
      const frame: BrowserSetAccessMessage = {
        kind: "setAccess",
        generation: this.generation,
        id,
        from,
        access,
      };
      this.peer.send({ ...frame });
    });
  }

  /** Asks the extension to reload, so Chrome loads the files on disk. */
  reload(): void {
    this.peer.send({ kind: "reload", generation: this.generation });
  }

  /** The origin of the page the member offered, pinned at the offer. */
  offerOrigin(grant: string): string | undefined {
    return this.assignments.get(grant)?.offerOrigin;
  }

  /** Commands the office gate refused on this grant so far. */
  officeRefusals(grant: string): number {
    return this.assignments.get(grant)?.officeRefusals ?? 0;
  }

  /** Commands on this grant whose answer was too large to relay so far. */
  answersTooLarge(grant: string): number {
    return this.assignments.get(grant)?.answersTooLarge ?? 0;
  }

  /** True while the gate of the grant's leaf page is closed. */
  officeGated(grant: string): boolean {
    const a = this.assignments.get(grant);
    return a ? (a.pages.get(leafOf(a))?.gated ?? false) : false;
  }

  /** True when the gate refused the current client's setup of the grant's
   * leaf page. */
  leafUnset(grant: string): boolean {
    const a = this.assignments.get(grant);
    return a ? a.unset.has(leafOf(a)) : false;
  }

  /** Calls listener after each gate close on the grant; returns the
   * unsubscribe. */
  onGateClose(grant: string, listener: () => void): () => void {
    return listen(this.gateListeners, grant, listener);
  }

  /** Calls listener when a command of the grant gets an answer too large to
   * relay; returns the unsubscribe. */
  onAnswerTooLarge(grant: string, listener: () => void): () => void {
    return listen(this.tooLargeListeners, grant, listener);
  }

  private officeRefused(a: Assignment, url: string): boolean {
    return officePageRefused(url, a.offerOrigin, this.offices.all());
  }

  // Closing stops the page load, also on a page already closed. A stop can
  // leave the tab on its last page with no new commit, so when the stop
  // answers, the gate reopens if the page the tab shows is not refused and
  // no refusal came after this stop. A failed read keeps it closed.
  private closeGate(a: Assignment, key: string): void {
    const page = a.pages.get(key);
    if (!page) return;
    const refusals = ++page.refusals;
    const opened = !page.gated;
    page.gated = true;
    const sessionId = key === a.session ? {} : { sessionId: key };
    const shown = () =>
      this.request(a, "cdp", {
        method: "Page.getNavigationHistory",
        params: {},
        ...sessionId,
      }).then((history) => {
        const entries = history.entries;
        const index = history.currentIndex;
        const entry: unknown =
          Array.isArray(entries) && typeof index === "number"
            ? entries[index]
            : undefined;
        const url =
          entry && typeof entry === "object"
            ? (entry as Fields).url
            : undefined;
        if (
          a.pages.get(key) !== page ||
          page.refusals !== refusals ||
          !page.gated ||
          typeof url !== "string" ||
          httpOrigin(url) === undefined ||
          this.officeRefused(a, url)
        )
          return;
        page.url = url;
        page.gated = false;
      });
    if (this.active && this.reachable(a))
      try {
        this.request(a, "cdp", {
          method: "Page.stopLoading",
          params: {},
          ...sessionId,
        })
          .then(shown)
          .catch(() => {});
      } catch {
        // check() failed: the grant has ended.
      }
    if (opened)
      for (const listener of [...(this.gateListeners.get(a.id) ?? [])])
        listener();
  }

  // A frame that waits for a client no client will resume stays blank, on the
  // member's screen as in every read. Outside the action fence, as a draw
  // lease's screencast.
  private resumeChild(a: Assignment, key: string): void {
    const child = a.children.get(key);
    if (!child?.waiting) return;
    child.waiting = false;
    this.unfenced(a, "Runtime.runIfWaitingForDebugger", key);
  }

  private unfenced(a: Assignment, method: string, key: string): void {
    if (!this.active || !this.reachable(a)) return;
    try {
      this.peer.send({
        kind: "command",
        generation: this.generation,
        id: ++this.sequence,
        assignment: a.id,
        method: "cdp",
        params: {
          method,
          params: {},
          ...(key === a.session ? {} : { sessionId: key }),
        },
      });
    } catch {
      // The socket is gone: its close ends the connection.
      this.sendFailed(a, method);
    }
  }

  // The client's first look: the tab under its main frame id, then its
  // popups. The frame tree is the bridge's own command, outside the office
  // gate; a failed one keeps the id known so far.
  private async announceTab(a: Assignment): Promise<void> {
    const peer = a.peer;
    try {
      const result = await this.request(a, "cdp", {
        method: "Page.getFrameTree",
        params: {},
      });
      const id = fields(fields(result.frameTree).frame).id;
      if (typeof id === "string") a.pageId = id;
    } catch {}
    const state = a.state;
    if (a.peer !== peer || state.kind !== "attached" || !a.target) return;
    state.announced = true;
    announcePage(a, a.session, a.target);
    for (const [sessionId, target] of a.popups)
      announcePage(a, sessionId, target);
  }

  // Events of a page session close or open its gate. An iframe session (key
  // undefined) never does: Chrome refuses to frame an office.
  private officeEvent(
    a: Assignment,
    method: string,
    params: Fields,
    key: string | undefined,
  ): void {
    if (method === "Network.responseReceived") {
      const response = params.response as Fields | undefined;
      const headers = response?.headers;
      if (
        typeof response?.url === "string" &&
        headers &&
        typeof headers === "object" &&
        Object.keys(headers).some(
          (name) => name.toLowerCase() === OFFICE_MARKER_HEADER,
        )
      )
        this.offices.learn(response.url);
    }
    if (key === undefined) return;
    const page = a.pages.get(key);
    if (!page) return;
    const targetId =
      key === a.session ? pageIdOf(a) : a.popups.get(key)?.targetId;
    const mainDocument =
      params.type === "Document" && params.frameId === targetId;
    if (method === "Network.requestWillBeSent" && mainDocument) {
      // An app's sign-in hop through an office passes; the page that hop
      // answers with closes the gate at its response.
      const url = (params.request as Fields | undefined)?.url;
      if (
        typeof url === "string" &&
        this.officeRefused(a, url) &&
        !officeAppSignIn(url, this.offices.all())
      )
        this.closeGate(a, key);
    } else if (method === "Network.responseReceived" && mainDocument) {
      const url = (params.response as Fields | undefined)?.url;
      if (typeof url === "string" && this.officeRefused(a, url))
        this.closeGate(a, key);
    } else if (method === "Page.frameNavigated") {
      const frame = params.frame as Fields | undefined;
      if (!frame || frame.parentId !== undefined) return;
      if (key === a.session && typeof frame.id === "string")
        a.pageId = frame.id;
      if (typeof frame.url !== "string") return;
      page.url = frame.url;
      if (this.officeRefused(a, frame.url)) this.closeGate(a, key);
      else page.gated = false;
      if (typeof frame.loaderId === "string")
        for (const leave of [...this.leaves])
          if (leave.a === a && leave.key === key)
            leave.commit(frame.loaderId, frame.url);
    }
  }

  // While a page's gate is closed, its commands and its iframes' are refused,
  // except a stop and a navigation away. A navigation to a refused page is
  // refused with the gate open too.
  private officeCommand(
    a: Assignment,
    method: string,
    params: Fields,
    sessionId: string,
  ): void {
    const key =
      sessionId === a.session || a.popups.has(sessionId)
        ? sessionId
        : (a.childPages.get(sessionId) ?? a.session);
    const url =
      method === "Page.navigate" && typeof params.url === "string"
        ? params.url
        : undefined;
    const toRefused = url === undefined || this.officeRefused(a, url);
    // Away from a gated page means another http(s) page: a javascript: or
    // data: URL would run in or replace the office document.
    const allowed = a.pages.get(key)?.gated
      ? method === "Page.stopLoading" ||
        (url !== undefined && httpOrigin(url) !== undefined && !toRefused)
      : method !== "Page.navigate" || !toRefused;
    if (allowed) return;
    if (
      sessionId === key &&
      (method === "Page.enable" || method === "Page.createIsolatedWorld")
    )
      a.unset.add(key);
    a.officeRefusals++;
    throw new Error("Office page refused");
  }

  holdsAgent(agentId: string): boolean {
    return [...this.assignments.values()].some(
      (a) => a.scope.kind === "agent" && a.scope.agentId === agentId,
    );
  }

  assign(
    agentId: string,
    peer: BridgePeer,
    retainGrant = false,
    target?: string,
  ): { receive(message: unknown): Promise<void>; close(): void } {
    const id = this.offered(agentId, target);
    const assignment = id ? this.assignments.get(id) : undefined;
    if (
      !this.active ||
      !assignment?.target ||
      !this.accessible(assignment, agentId) ||
      assignment.state.kind !== "offered" ||
      this.pendingCount(assignment.id)
    )
      throw new Error(
        "Offer a tab with Allow agent control in the Chrome extension popup",
      );
    this.check(assignment);
    this.enter(assignment, ["offered"], { kind: "attached", announced: false });
    assignment.peer = peer;
    assignment.actor = agentId;
    assignment.autoAttached = new Set();
    assignment.unset = new Set();
    assignment.world = { isolated: "none" };
    assignment.announced = new Map();
    return {
      receive: (message) =>
        assignment.peer === peer && assignment.state.kind === "attached"
          ? this.dispatch(assignment, message, agentId, peer)
          : Promise.resolve(),
      close: () => {
        if (assignment.peer !== peer) return;
        if (!retainGrant) {
          this.release(assignment, "client_closed");
          return;
        }
        this.enter(assignment, ["attached"], { kind: "offered" });
        for (const key of assignment.children.keys())
          this.resumeChild(assignment, key);
      },
    };
  }

  /** Retires the grant's CDP client and drops its pending commands; the
   * grant, its offer and its deadline stay. A late result of a dropped
   * command reaches nobody, but the command can still run in Chrome. */
  retireClient(grant: string, cause: string): void {
    const a = this.assignments.get(grant);
    if (!a || a.state.kind === "released") return;
    const dropped = [...this.pending].filter(([, p]) => p.assignment === grant);
    console.info(
      "[browser-extension] " +
        JSON.stringify({
          reason: "client_retired",
          generation: this.generation,
          assignment: grant,
          cause,
          pending: dropped.map(([, p]) => ({
            method: p.method,
            session: p.session,
          })),
          isolatedWorld: a.world.isolated,
          utilityContext: a.world.utility !== undefined,
          mainContext: a.world.main !== undefined,
          mainFrameMoved: pageIdOf(a) !== a.target?.targetId,
        }),
    );
    this.dropPending(
      dropped,
      "Browser client retired; pending outcomes may be unknown",
    );
    // The debugger stays attached, so the frames stay; the next client
    // resumes them (as at a retained close).
    const peer = a.peer;
    this.enter(a, ["attached"], { kind: "offered" });
    for (const key of a.children.keys()) this.resumeChild(a, key);
    peer.close();
  }

  /** The JavaScript dialogs open on the grant's pages and frames. Each one
   * blocks its page until the member or an action's client answers it. */
  openDialogs(grant: string): { type: string; message: string }[] {
    const a = this.assignments.get(grant);
    return a ? [...a.dialogs.values()].map((dialog) => ({ ...dialog })) : [];
  }

  // Ends a frame or popup session and the frames inside it, whose own
  // detach may never come: the extension forwards no event from a session
  // under an ended one. Chrome answers no command still in flight on an
  // ended session, so its pending commands go too; else they would refuse
  // every next action until the fence ceiling.
  private endSession(a: Assignment, key: string): void {
    const ended = new Set([key]);
    for (let grew = true; grew;) {
      grew = false;
      for (const [child, frame] of a.children)
        if (!ended.has(child) && ended.has(frame.parent)) {
          ended.add(child);
          grew = true;
        }
    }
    for (const session of ended) {
      a.children.delete(session);
      a.childPages.delete(session);
      a.dialogs.delete(session);
      forgetSession(a, session);
    }
    const dropped = [...this.pending].filter(
      ([, p]) =>
        p.assignment === a.id &&
        p.sessionId !== undefined &&
        ended.has(p.sessionId),
    );
    if (!dropped.length) return;
    console.info(
      "[browser-extension] " +
        JSON.stringify({
          reason: "session_detached",
          generation: this.generation,
          assignment: a.id,
          pending: dropped.map(([, p]) => ({
            method: p.method,
            session: p.session,
          })),
        }),
    );
    this.dropPending(
      dropped,
      "Browser session ended; pending outcomes may be unknown",
    );
  }

  // Rejects and forgets pending commands. A late answer to one reaches
  // nobody, and a timed-out one no longer retires the client at the ceiling.
  private dropPending(entries: [number, Pending][], message: string): void {
    for (const [id, pending] of entries) {
      clearTimeout(pending.timer);
      pending.settled();
      pending.reject(new Error(message));
      this.pending.delete(id);
    }
  }

  // Sends the client the session's live default contexts that it did not
  // get, after Chrome answered its Runtime.enable. Chrome sends no Runtime
  // event before the first enable on a debugger session, so its first client
  // already got every stored context live.
  private replayContexts(a: Assignment, key: string): void {
    for (const [id, params] of a.contexts.get(key) ?? []) {
      if (a.announced.get(key)?.has(id)) continue;
      if (key === a.session) {
        const aux = (params.context as Fields).auxData as Fields;
        if (aux.frameId === pageIdOf(a)) a.world.main = id;
      }
      this.deliver(a, {
        method: "Runtime.executionContextCreated",
        params,
        sessionId: key,
      });
    }
  }

  /** Fences the grant's attached client while a timed-out action's work
   * settles. The fence ends at lift(), at ceilingMs (then onCeiling runs),
   * or when the client leaves (close, retire, recovery, release). */
  fence(grant: string, ceilingMs: number, onCeiling: () => void): ActionFence {
    const a = this.assignments.get(grant);
    const state = a?.state;
    if (!a || state?.kind !== "attached")
      return { held: () => false, lift() {} };
    state.fence?.cancel();
    const fence = { cancel() {} };
    const held = () => a.state === state && state.fence === fence;
    fence.cancel = this.clock.schedule(() => {
      if (!held()) return;
      state.fence = undefined;
      try {
        onCeiling();
      } catch (error) {
        console.error(
          "[browser-extension] " +
            JSON.stringify({
              reason: "fence_ceiling_failed",
              generation: this.generation,
              assignment: grant,
              error: error instanceof Error ? error.name : typeof error,
            }),
        );
      }
    }, ceilingMs);
    state.fence = fence;
    return {
      held,
      lift() {
        if (!held()) return;
        fence.cancel();
        state.fence = undefined;
      },
    };
  }

  fenced(grant: string): boolean {
    const state = this.assignments.get(grant)?.state;
    return state?.kind === "attached" && state.fence !== undefined;
  }

  isRecovering(grant: string): boolean {
    return this.assignments.get(grant)?.state.kind === "recovering";
  }

  async waitForRecovery(grant: string, maxMs: number): Promise<boolean> {
    const a = this.assignments.get(grant);
    if (!a) return false;
    if (a.state.kind === "recovering") {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        a.state.done,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, maxMs);
        }),
      ]);
      clearTimeout(timer);
    }
    return this.reachable(a);
  }

  // Not released and not between debuggers.
  private reachable(a: Assignment): boolean {
    return a.state.kind !== "released" && a.state.kind !== "recovering";
  }

  // The only writer of a.state: it moves only from the kinds listed (the
  // table above GrantState) and says whether it moved.
  private enter(
    a: Assignment,
    from: readonly GrantKind[],
    next: GrantState,
  ): boolean {
    const prior = a.state;
    if (!from.includes(prior.kind)) return false;
    a.state = next;
    if (prior.kind === "attached") {
      prior.fence?.cancel();
      a.peer = noPeer();
    }
    if (prior.kind === "recovering") {
      clearTimeout(prior.timer);
      prior.finish();
    }
    return true;
  }

  private accessible(a: Assignment, agent: string): boolean {
    return (
      this.active &&
      this.ownerValid() &&
      (a.scope.kind === "office"
        ? this.reach(agent)
        : a.scope.kind === "shared"
          ? this.admits(agent)
          : a.scope.kind === "opened"
            ? a.scope.agentId === agent && this.authorized(a)
            : this.authorize(agent) &&
              (a.scope.kind === "all" || a.scope.agentId === agent))
    );
  }

  // The browser's access admits the agent: the member manages it, or reaches
  // it and the setting covers its manager.
  admits(agent: string): boolean {
    if (!this.ownerValid()) return false;
    if (this.authorize(agent)) return true;
    const { agents, members } = this.browserAccess;
    if (agents === "mine" || !this.reach(agent)) return false;
    if (agents === "office") return true;
    const manager = this.managerOf(agent);
    return manager !== undefined && members.includes(manager);
  }

  targets(agent: string): {
    target: string;
    scope: BrowserGrantScope;
    title: string;
    url: string;
    officePageRefused?: true;
  }[] {
    const result = [];
    for (const a of this.assignments.values()) {
      if (this.expired(a)) {
        this.release(a, "expired");
        continue;
      }
      if (!a.target || !this.accessible(a, agent)) continue;
      const key = leafOf(a);
      const info = (key === a.session ? a.target : a.popups.get(key)) ?? {};
      const page = a.pages.get(key);
      // Nothing read from a refused office page. Chrome's title belongs to
      // the URL it reported at the offer or the attach, so it goes once the
      // page commits elsewhere.
      if (page?.gated) {
        result.push({
          target: a.handle,
          scope: a.scope,
          title: "",
          url: "",
          officePageRefused: true as const,
        });
        continue;
      }
      const url =
        page?.url ?? (typeof info.url === "string" ? info.url : undefined);
      result.push({
        target: a.handle,
        scope: a.scope,
        title:
          typeof info.title === "string" && url === info.url ? info.title : "",
        url: url ?? "",
      });
    }
    return result;
  }

  offered(agentId: string, target?: string): string | undefined {
    const available = this.targets(agentId);
    const tier = routingTier(
      available,
      (a) => a.scope,
      () => true,
    );
    const chosen =
      target !== undefined
        ? available.find((a) => a.target === target)
        : tier.length === 1
          ? tier[0]
          : undefined;
    return chosen
      ? [...this.assignments.values()].find((a) => a.handle === chosen.target)
          ?.id
      : undefined;
  }

  ambiguous(agent: string): boolean {
    return (
      routingTier(
        this.targets(agent),
        (a) => a.scope,
        () => true,
      ).length > 1
    );
  }

  /** The state of the offer with this target: still attaching, offered,
   * or undefined when the connection holds none. */
  offerState(handle: string): "attaching" | "offered" | undefined {
    for (const a of this.assignments.values())
      if (a.handle === handle && a.state.kind !== "released")
        return a.state.kind === "creating" ? "attaching" : "offered";
    return undefined;
  }

  revoke(agentId: string, target?: string): void {
    const id = this.offered(agentId, target);
    const a = id ? this.assignments.get(id) : undefined;
    if (a) this.release(a, "revoked");
  }

  private authorized(a: Assignment): boolean {
    return this.scopeAuthorized(a.scope);
  }

  private scopeAuthorized(scope: BrowserGrantScope): boolean {
    if (!this.ownerValid()) return false;
    if (scope.kind === "agent") return this.authorize(scope.agentId);
    if (scope.kind !== "opened") return true;
    // An opened tab needs agent tabs on and the agent in the access.
    return this.browserAccess.openTabs && this.admits(scope.agentId);
  }

  // A resume with both fields, a pinned http(s) origin, and a deadline that
  // its duration allows from now; null for any other resume.
  private resumeOf(
    durationMinutes: BrowserGrantDuration,
    expiresAt: unknown,
    offerOrigin: unknown,
  ): Resume | null {
    if (
      typeof offerOrigin !== "string" ||
      httpOrigin(offerOrigin) !== offerOrigin ||
      !validGrantExpiry(durationMinutes, expiresAt)
    )
      return null;
    const now = this.clock.now();
    if (
      expiresAt !== null &&
      (expiresAt <= now || expiresAt > now + durationMinutes * 60_000)
    )
      return null;
    return { expiresAt, offerOrigin };
  }

  private async offer(
    id: string,
    scope: BrowserGrantScope,
    durationMinutes: BrowserGrantDuration,
    resume?: Resume | null,
  ): Promise<void> {
    if (
      resume === null ||
      !this.ownerValid() ||
      (scope.kind === "agent" && !this.authorize(scope.agentId)) ||
      // An opened tab comes back only as a resume (openedResume), and only
      // while the setting covers it.
      (scope.kind === "opened" && !this.scopeAuthorized(scope)) ||
      this.assignments.has(id) ||
      (scope.kind === "agent" && this.agentTaken(scope.agentId))
    ) {
      this.peer.send({
        kind: "offered",
        generation: this.generation,
        assignment: id,
        error: true,
      });
      return;
    }
    const a = newAssignment(
      this.credentialHash,
      this.clock,
      id,
      scope,
      durationMinutes,
    );
    this.assignments.set(id, a);
    await this.establish(a, "attach", {}, resume);
  }

  // Attaches a new grant through the extension's attach (a member's offer or
  // its resume) or open (a tab an agent opens), then answers offered. A
  // failure releases the grant and returns the error.
  private async establish(
    a: Assignment,
    method: "attach" | "open",
    params: Fields,
    resume?: Resume,
  ): Promise<CommandFailedError | Error | undefined> {
    const { id, scope, durationMinutes } = a;
    const opened = scope.kind === "opened";
    // Where the offer failed, for the log.
    let stage: "attach" | "target" | "start" = "attach";
    try {
      const result = await this.request(a, method, params);
      stage = "target";
      this.check(a);
      const target = fields(result.targetInfo);
      if (
        target.type !== "page" ||
        typeof target.targetId !== "string" ||
        typeof target.url !== "string" ||
        !(opened
          ? openedPageAllowed(target.url)
          : /^https?:\/\//.test(target.url)) ||
        this.knownTarget(target.targetId)
      )
        throw new Error("Invalid offered target");
      a.target = target;
      stage = "start";
      // A resumed offer keeps its first pin: a tab that moved onto an office
      // page while the office was away starts behind the gate. An opened tab
      // has no pin, so every office page is behind the gate.
      a.offerOrigin = opened
        ? undefined
        : resume
          ? resume.offerOrigin
          : httpOrigin(target.url);
      a.pages.set(a.session, {
        url: target.url,
        gated: this.officeRefused(a, target.url),
        refusals: 0,
      });
      this.enter(a, ["creating"], { kind: "offered" });
      a.expiresAt = resume
        ? resume.expiresAt
        : durationMinutes === 0
          ? null
          : this.clock.now() + durationMinutes * 60_000;
      this.check(a);
      if (a.expiresAt !== null)
        a.cancelExpiry = this.clock.schedule(() => {
          if (this.assignments.get(id) === a) this.release(a, "expired");
        }, a.expiresAt - this.clock.now());
      this.peer.send({
        kind: "offered",
        generation: this.generation,
        assignment: id,
        scope,
        durationMinutes,
        expiresAt: a.expiresAt,
        ...(a.offerOrigin === undefined ? {} : { offerOrigin: a.offerOrigin }),
      });
      console.info(
        "[browser-extension] " +
          JSON.stringify({
            reason: "grant_started",
            generation: this.generation,
            assignment: id,
            controlSession: a.session,
            resumed: resume !== undefined,
            ...(opened ? { opened: true } : {}),
          }),
      );
      this.sendMetadata();
      return undefined;
    } catch (error) {
      this.release(a, "offer_failed", {
        stage,
        ...(error instanceof CommandFailedError && error.attachReason
          ? { attachReason: error.attachReason }
          : {}),
      });
      if (this.active)
        this.peer.send({
          kind: "offered",
          generation: this.generation,
          assignment: id,
          error: true,
        });
      return error instanceof Error ? error : new Error("Open failed");
    }
  }

  revalidate(): void {
    for (const a of [...this.assignments.values()])
      if (!this.authorized(a)) this.release(a, "revalidate_unauthorized");
      else if (this.expired(a)) this.release(a, "revalidate_expired");
      else this.cutActor(a, "revalidate_unauthorized");
    this.sendMetadata();
  }

  sendMetadata(): void {
    if (!this.active || !this.memberDisplay || !this.agentDisplay) return;
    this.peer.send({
      kind: "metadata",
      generation: this.generation,
      member: this.memberDisplay(),
      agents: this.agents()
        .filter((agent) => this.authorize(agent))
        .map((agent) => this.agentDisplay!(agent)),
      members: this.pickable(),
      ...(this.shares ? { shareAgents: this.shareAgents() } : {}),
      assignments: [...this.assignments.values()]
        .filter((a) => a.target && this.authorized(a))
        .map((a) => ({
          id: a.id,
          scope: a.scope,
          ...(a.scope.kind === "agent" || a.scope.kind === "opened"
            ? { agent: this.agentDisplay!(a.scope.agentId) }
            : {}),
          durationMinutes: a.durationMinutes,
          expiresAt: a.expiresAt,
        })),
    });
  }

  // The agents the member can share a page with: every agent they reach, in
  // the member's room order, then by agent name.
  private shareAgents(): ShareAgent[] {
    const rank = new Map(this.shares!.roomOrder().map((id, i) => [id, i]));
    return this.agents()
      .filter((agent) => this.reach(agent))
      .map((agent) => {
        const room = this.shares!.room(agent);
        return {
          at: (room && rank.get(room.id)) ?? rank.size,
          agent: { ...this.agentDisplay!(agent), room: room?.name ?? "" },
        };
      })
      .sort((a, b) => a.at - b.at || a.agent.name.localeCompare(b.agent.name))
      .map(({ agent }) => agent);
  }

  // Delivers a shared page to an agent the member reaches, and answers the
  // extension. The agent gets the message only, never the tab.
  private async share(msg: Fields): Promise<void> {
    const id = msg.id as string;
    const error = await sharePage(
      msg,
      (agentId) => this.reach(agentId),
      this.shares!,
    );
    if (!this.active) return;
    try {
      this.peer.send({
        kind: "shareResult",
        generation: this.generation,
        id,
        ...(error === undefined ? {} : { error }),
      });
    } catch {
      // The connection ends on its own; the popup's deadline answers.
    }
  }

  // The members the member may pick: those who manage an agent the member
  // reaches, and every member already picked.
  private pickable(): BrowserDisplay[] {
    const ids = new Set<string>();
    for (const agent of this.agents()) {
      const manager = this.managerOf(agent);
      if (
        manager !== undefined &&
        manager !== this.memberId &&
        this.reach(agent)
      )
        ids.add(manager);
    }
    for (const member of this.browserAccess.members)
      if (member !== this.memberId) ids.add(member);
    const display =
      this.otherMemberDisplay ?? ((id: string) => ({ id, name: id }));
    return [...ids].map(display).sort((a, b) => a.name.localeCompare(b.name));
  }

  private expired(a: Assignment): boolean {
    return a.expiresAt !== null && this.clock.now() >= a.expiresAt;
  }

  // Why a grant cannot take a message from the extension.
  private refusal(a: Assignment): ReleaseCause {
    return this.authorized(a) ? "message_expired" : "message_unauthorized";
  }

  private check(a: Assignment): void {
    if (
      !this.active ||
      a.state.kind === "released" ||
      this.expired(a) ||
      this.assignments.get(a.id) !== a ||
      !this.authorized(a)
    ) {
      this.release(a, "check_failed");
      throw new Error("Browser control ended; pending outcomes may be unknown");
    }
  }

  // Mutes or unmutes every page of the grant; resolves to the state the
  // extension set.
  async mute(grant: string, muted: boolean): Promise<boolean> {
    const a = this.assignments.get(grant);
    if (!a) throw new Error("Browser control ended");
    const result = await this.request(a, "mute", { muted });
    return result.muted === true;
  }

  async stopLoading(grant: string): Promise<void> {
    const a = this.assignments.get(grant);
    if (!a) throw new Error("Browser control ended");
    this.check(a);
    const popup = [...a.popups].find(
      ([, target]) => target.targetId === a.leafTargetId,
    );
    await this.request(a, "cdp", {
      method: "Page.stopLoading",
      params: {},
      sessionId: popup?.[0],
    });
  }

  /** Navigates the grant's leaf away from a refused office page to url, an
   * open http(s) page. Resolves at the first main-frame commit of this
   * navigation to an open URL; rejects at a refused commit, a failed
   * navigation (a network error once its error page commits), the leaf's
   * end, or deadline (a performance.now() time). */
  async leaveOffice(
    grant: string,
    url: string,
    deadline: number,
  ): Promise<void> {
    const a = this.assignments.get(grant);
    if (!a) throw new Error("Browser control ended");
    this.check(a);
    // request() skips officeCommand: its rule for a gated page applies here.
    if (httpOrigin(url) === undefined || this.officeRefused(a, url))
      throw new Error("Office page refused");
    await leavePage(a, url, deadline, {
      leaves: this.leaves,
      refused: (committed) => this.officeRefused(a, committed),
      navigate: (params) => this.request(a, "cdp", params),
    });
  }

  // Rejects the leaveOffice waits on a page that went away (all its pages
  // when key is undefined).
  private endLeaves(a: Assignment, key?: string): void {
    for (const leave of [...this.leaves])
      if (leave.a === a && (key === undefined || leave.key === key))
        leave.end(new Error("The page closed"));
  }

  /** Chrome's target id of the grant's tab. A new offer of the tab keeps it. */
  tabTarget(grant: string): string | undefined {
    return this.assignments.get(grant)?.target?.targetId as string | undefined;
  }

  pendingCount(grant: string): number {
    return [...this.pending.values()].filter((p) => p.assignment === grant)
      .length;
  }

  pendingTimedOut(grant: string): boolean {
    return [...this.pending.values()].some(
      (p) => p.assignment === grant && p.timedOut,
    );
  }

  async drain(grant: string): Promise<void> {
    while (this.pendingCount(grant))
      await Promise.all(
        [...this.pending.values()]
          .filter((p) => p.assignment === grant)
          .map((p) => p.done),
      );
  }

  private request(
    a: Assignment,
    method: string,
    params: Fields,
    sent?: (id: number) => void,
  ): Promise<Fields> {
    this.check(a);
    if (a.state.kind === "recovering")
      return Promise.reject(new Error("Debugger recovery in progress"));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      let settled!: () => void;
      const done = new Promise<void>((r) => {
        settled = r;
      });
      const timer = setTimeout(() => {
        const pending = this.pending.get(id);
        if (!pending) return;
        if (method === "attach" || method === "open") {
          this.release(a, "attach_timeout");
          return;
        }
        // A timeout is not evidence of socket loss. Retain this entry until the
        // real response, ownership loss or the ceiling, so the next action
        // cannot overtake it. After the ceiling the client retires.
        pending.timedOut = true;
        console.info(
          "[browser-extension] " +
            JSON.stringify({
              reason: "command_timed_out",
              generation: this.generation,
              assignment: a.id,
              method: pending.method,
              session: pending.session,
              receivedBytes: a.receivedBytes,
            }),
        );
        this.clock.schedule(() => {
          if (this.pending.get(id) === pending)
            this.retireClient(a.id, "command_unanswered");
        }, FENCE_CEILING_MS);
        reject(new Error(COMMAND_TIMED_OUT));
      }, 30_000);
      const sessionId = method === "cdp" ? params.sessionId : undefined;
      this.pending.set(id, {
        assignment: a.id,
        resolve,
        reject,
        timer,
        done,
        settled,
        timedOut: false,
        method: this.pendingMethod(method, params),
        sessionId:
          typeof sessionId === "string" && sessionId !== a.session
            ? sessionId
            : undefined,
        session:
          typeof sessionId !== "string" || sessionId === a.session
            ? "main"
            : a.popups.has(sessionId)
              ? "popup"
              : "child",
      });
      sent?.(id);
      try {
        this.peer.send({
          kind: "command",
          generation: this.generation,
          id,
          assignment: a.id,
          method,
          params,
        });
      } catch {
        // Only this command fails. A socket that is gone ends the connection
        // through its close.
        this.pending.delete(id);
        clearTimeout(timer);
        settled();
        this.sendFailed(a, this.pendingMethod(method, params));
        reject(new Error("Browser command was not sent"));
      }
    });
  }

  private knownTarget(targetId: string): boolean {
    return [...this.assignments.values()].some(
      (a) =>
        a.target?.targetId === targetId ||
        [...a.popups.values()].some((t) => t.targetId === targetId) ||
        [...a.children.values()].some(
          (child) => child.targetInfo.targetId === targetId,
        ),
    );
  }

  /** A parsed extension message over EXTENSION_MAX_BYTES: fails only the
   * command it answers (task f63edd81). An event goes on trimmed, or ends
   * only its grant (task a42c729b). */
  receiveOversized(
    message: unknown,
    bytes: number,
    source?: "extension",
  ): void {
    if (!this.active) return;
    let msg: Fields;
    try {
      msg = fields(message);
    } catch {
      this.close("too_large", { bytes });
      return;
    }
    if (msg.generation !== this.generation) return;
    const event = msg.kind === "event" && typeof msg.assignment === "string";
    let trimmed: Fields | undefined;
    try {
      if (event) trimmed = trimOversizedEvent(msg);
    } catch {
      // A value too deep to walk ends only its grant, below.
    }
    console.info(
      "[browser-extension] " +
        JSON.stringify({
          reason: "too_large",
          generation: this.generation,
          ...envelope(msg),
          bytes,
          ...(source ? { source } : {}),
          ...(event ? { action: trimmed ? "trimmed" : "ended" } : {}),
        }),
    );
    if (msg.kind === "result" && typeof msg.id === "number") {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      pending.settled();
      const owner = this.assignments.get(pending.assignment);
      if (owner) {
        owner.answersTooLarge++;
        // An answer the extension reports as too large never came here.
        if (!source) countReceived(owner, "answers", bytes);
      }
      if (!pending.timedOut)
        pending.reject(new Error("Browser answer too large to relay"));
      // After the answer: a listener that throws cannot leave the command
      // unanswered, and it ends nothing.
      if (owner)
        for (const listener of [
          ...(this.tooLargeListeners.get(owner.id) ?? []),
        ])
          try {
            listener();
          } catch (error) {
            console.info(
              "[browser-extension] " +
                JSON.stringify({
                  reason: "listener_failed",
                  generation: this.generation,
                  assignment: owner.id,
                  errorName: error instanceof Error ? error.name : typeof error,
                }),
            );
          }
      return;
    }
    if (event) {
      if (trimmed) return this.receive(trimmed, bytes);
      const a = this.assignments.get(msg.assignment as string);
      if (a) {
        countReceived(a, eventMethod(msg.method), bytes);
        this.fault(a, "too_large");
      }
      return;
    }
    this.close("too_large", { bytes, ...envelope(msg) });
  }

  receive(message: unknown, bytes = 0): void {
    if (!this.active) return;
    // The grant the message belongs to, once known. A fault after that ends
    // only this grant; one before it ends the connection.
    let owned: Assignment | undefined;
    let msg: Fields | undefined;
    try {
      msg = fields(message);
      if (msg.generation !== this.generation) return;
      if (msg.kind === "offer") {
        if (
          typeof msg.assignment !== "string" ||
          !/^[a-f0-9-]{36}$/.test(msg.assignment) ||
          !validGrantScope(msg.scope) ||
          !validGrantDuration(msg.durationMinutes)
        )
          throw new Error("Invalid offer");
        // A refused resume is answered, never closed: a close would make the
        // extension reconnect and send the same resume again.
        const resume =
          msg.scope.kind === "opened"
            ? openedResume(msg.durationMinutes, msg)
            : "expiresAt" in msg || "offerOrigin" in msg
              ? this.resumeOf(
                  msg.durationMinutes,
                  msg.expiresAt,
                  msg.offerOrigin,
                )
              : undefined;
        void this.offer(msg.assignment, msg.scope, msg.durationMinutes, resume);
        return;
      }
      if (msg.kind === "agents") {
        this.revalidate();
        return;
      }
      if (msg.kind === "agentTabs") {
        if (!validAgentTabsScope(msg.scope))
          throw new Error("Invalid agent tabs setting");
        this.setAgentTabs(msg.scope);
        return;
      }
      if (msg.kind === "access") {
        if (!validBrowserAccess(msg.access))
          throw new Error("Invalid access setting");
        this.setAccess(msg.access);
        this.accessKnown = true;
        this.onAccess?.();
        return;
      }
      if (msg.kind === "setAccessResult") {
        // A result that came after its deadline has no wait left.
        if (typeof msg.id === "string")
          this.accessSets.get(msg.id)?.(
            msg.ok === true ? "set" : "access_changed",
          );
        return;
      }
      if (msg.kind === "share") {
        // A share with no id cannot be answered; the popup's deadline does.
        if (
          this.shares &&
          typeof msg.id === "string" &&
          /^[\w-]{1,64}$/.test(msg.id)
        )
          void this.share(msg);
        return;
      }
      if (msg.kind === "files") {
        if (!validExtensionPackage(msg.package))
          throw new Error("Invalid files package");
        this.files = msg.package;
        return;
      }
      if (msg.kind === "result" && typeof msg.id === "number") {
        const kick = this.kicks.get(msg.id);
        if (kick !== undefined) {
          this.kicks.delete(msg.id);
          // For example at a debugger reattach. The lease stays as it is.
          if (msg.error)
            console.info(
              "[browser-extension] " +
                JSON.stringify({
                  reason: "draw_kick_failed",
                  generation: this.generation,
                  assignment: kick,
                }),
            );
          return;
        }
        const pending = this.pending.get(msg.id);
        if (!pending) return;
        const owner = this.assignments.get(pending.assignment);
        if (owner) countReceived(owner, "answers", bytes);
        if (!owner) return;
        owned = owner;
        if (!this.authorized(owner) || this.expired(owner)) {
          this.release(owner, this.refusal(owner));
          return;
        }
        this.check(owner);
        // An answer the extension did not send because it was over the cap.
        if (
          msg.error &&
          Number.isSafeInteger(msg.tooLarge) &&
          (msg.tooLarge as number) > EXTENSION_MAX_BYTES
        ) {
          this.receiveOversized(msg, msg.tooLarge as number, "extension");
          return;
        }
        const result = msg.error ? undefined : fields(msg.result);
        this.pending.delete(msg.id);
        clearTimeout(pending.timer);
        pending.settled();
        if (pending.timedOut) return;
        if (msg.error) pending.reject(new CommandFailedError(msg.reason));
        else pending.resolve(result!);
        return;
      }
      if (msg.kind !== "event" || typeof msg.assignment !== "string")
        throw new Error("Invalid event");
      const a = this.assignments.get(msg.assignment);
      if (!a) return;
      countReceived(a, eventMethod(msg.method), bytes);
      owned = a;
      if (!this.authorized(a) || this.expired(a)) {
        this.release(a, this.refusal(a));
        return;
      }
      this.check(a);
      if (msg.method === "recovering") {
        if (a.state.kind === "recovering") {
          this.release(a, "recovery_unexpected");
          return;
        }
        let finish!: () => void;
        const done = new Promise<void>((resolve) => {
          finish = resolve;
        });
        a.reattaches++;
        // The extension's own timer ends a popup's recovery with recovered;
        // the office's bound for it outlasts that timer.
        const sessionId = fields(msg.params).sessionId;
        const popup = typeof sessionId === "string" && a.popups.has(sessionId);
        // Retire only this CDP client. Its close cannot revoke the retained
        // grant, and late results cannot enter the next client session.
        const peer = a.peer;
        this.enter(a, ["creating", "offered", "attached"], {
          kind: "recovering",
          done,
          finish,
          timer: setTimeout(
            () => this.release(a, "recovery_timeout"),
            popup ? 2 * BROWSER_REATTACH_MS : BROWSER_REATTACH_MS,
          ),
        });
        a.children.clear();
        a.childPages.clear();
        // The reattached debugger is a new session, which cannot answer a
        // dialog the old one saw, and reports its own script contexts.
        a.dialogs.clear();
        a.contexts.clear();
        a.announced.clear();
        this.dropPending(
          [...this.pending].filter(([, p]) => p.assignment === a.id),
          "Chrome debugger detached",
        );
        peer.close();
        return;
      }
      if (msg.method === "recovered") {
        if (!this.enter(a, ["recovering"], { kind: "offered" }))
          this.release(a, "recovery_unexpected");
        return;
      }
      if (msg.method === "detached") {
        this.release(a, "extension_detached", extensionCause(msg.params));
        return;
      }
      // A popup's bookkeeping goes on during a recovery, so that the office
      // and the extension agree on the leaf; every other event waits.
      if (!a.target || typeof msg.method !== "string") return;
      if (msg.method === "popup") {
        const params = fields(msg.params);
        const target = fields(params.targetInfo);
        const openerId = a.leafTargetId ?? a.target.targetId;
        if (
          target.type !== "page" ||
          typeof target.targetId !== "string" ||
          target.openerId !== openerId ||
          this.knownTarget(target.targetId) ||
          typeof params.sessionId !== "string" ||
          a.popups.size >= 8 ||
          [...this.assignments.values()].some(
            (owner) =>
              owner.popups.has(params.sessionId as string) ||
              owner.children.has(params.sessionId as string) ||
              owner.session === params.sessionId ||
              owner.browserSession === params.sessionId,
          )
        )
          throw new Error("Invalid popup");
        a.popups.set(params.sessionId, target);
        a.leafTargetId = target.targetId;
        a.pages.set(params.sessionId, {
          url: typeof target.url === "string" ? target.url : undefined,
          gated: false,
          refusals: 0,
        });
        if (typeof target.url === "string" && this.officeRefused(a, target.url))
          this.closeGate(a, params.sessionId);
        // Until the client knows the tab, the announce sends the popup after
        // it.
        if (a.state.kind === "attached" && a.state.announced)
          announcePage(a, params.sessionId, target);
        return;
      }
      if (msg.method === "popupDetached") {
        const params = fields(msg.params);
        if (typeof params.sessionId !== "string") return;
        const popup = a.popups.get(params.sessionId);
        if (!popup) return;
        a.popups.delete(params.sessionId);
        a.pages.delete(params.sessionId);
        a.unset.delete(params.sessionId);
        // Its screencast closed with it.
        a.draws.drop(params.sessionId);
        this.endSession(a, params.sessionId);
        this.endLeaves(a, params.sessionId);
        if (a.leafTargetId === popup.targetId)
          a.leafTargetId = popup.openerId as string;
        this.deliver(a, {
          method: "Target.detachedFromTarget",
          params: { sessionId: params.sessionId, targetId: popup.targetId },
        });
        return;
      }
      if (a.state.kind === "recovering") return;

      // Every screencast is a draw lease's, which no client asked for.
      if (
        msg.method === "Page.screencastFrame" ||
        msg.method === "Page.screencastVisibilityChanged"
      )
        return;
      const child =
        typeof msg.sessionId === "string" ? msg.sessionId : undefined;
      if (child && !a.children.has(child) && !a.popups.has(child)) return;
      const params = fields(msg.params);
      pageEvent(a, msg.method, params, child ?? a.session);
      // The page this session belongs to: the tab, a popup, or, for an
      // iframe session, the page that holds it.
      const page =
        child === undefined
          ? a.session
          : a.popups.has(child)
            ? child
            : (a.childPages.get(child) ?? a.session);
      this.officeEvent(
        a,
        msg.method,
        params,
        child === undefined || a.popups.has(child) ? page : undefined,
      );
      if (msg.method === "Target.attachedToTarget") {
        const info = fields(params.targetInfo);
        if (
          info.type !== "iframe" ||
          typeof info.targetId !== "string" ||
          typeof params.sessionId !== "string" ||
          this.knownTarget(info.targetId) ||
          [...this.assignments.values()].some(
            (owner) =>
              owner.children.has(params.sessionId as string) ||
              owner.popups.has(params.sessionId as string) ||
              owner.session === params.sessionId ||
              owner.browserSession === params.sessionId,
          )
        )
          throw new Error("Invalid child target");
        const parent = child ?? a.session;
        const frame: ChildFrame = {
          targetInfo: info,
          parent,
          waiting: params.waitingForDebugger === true,
        };
        a.children.set(params.sessionId, frame);
        a.childPages.set(params.sessionId, page);
        // Held until the client auto-attaches the parent; with no client,
        // nobody else resumes the frame.
        const attached = a.state.kind === "attached";
        if (!attached || !a.autoAttached.has(parent)) {
          if (!attached) this.resumeChild(a, params.sessionId);
          return;
        }
        frame.deliveredTo = a.peer;
      } else if (msg.method === "Target.detachedFromTarget") {
        if (typeof params.sessionId !== "string") return;
        const frame = a.children.get(params.sessionId);
        if (!frame) return;
        this.endSession(a, params.sessionId);
        if (frame.deliveredTo !== a.peer) return;
      } else if (msg.method.startsWith("Target.")) return;
      this.deliver(a, {
        method: msg.method,
        params,
        sessionId: child || a.session,
      });
    } catch (error) {
      const detail = {
        ...(msg ? envelope(msg) : {}),
        errorName: error instanceof Error ? error.name : typeof error,
      };
      if (!owned) this.close("receive_error", detail);
      else if (owned.state.kind !== "released")
        this.fault(owned, "receive_error", detail);
    }
  }

  // Hands an event to the grant's agent client. A client that throws on it
  // retires; the grant and the connection stay.
  private deliver(a: Assignment, message: Fields): void {
    if (
      a.state.kind === "attached" &&
      message.method === "Runtime.executionContextCreated" &&
      typeof message.sessionId === "string"
    ) {
      const id = (fields(message.params).context as Fields | undefined)?.id;
      if (typeof id === "number") {
        let got = a.announced.get(message.sessionId);
        if (!got) a.announced.set(message.sessionId, (got = new Set<number>()));
        got.add(id);
      }
    }
    try {
      a.peer.send(message);
    } catch {
      this.retireClient(a.id, "client_error");
    }
  }

  // Ends one grant after a fault in its own messages. If that fails too, the
  // connection ends.
  private fault(a: Assignment, cause: ReleaseCause, detail: Fields = {}): void {
    try {
      this.release(a, cause, detail);
    } catch {
      this.close(cause, detail);
    }
  }

  private sendFailed(a: Assignment, method: string): void {
    console.info(
      "[browser-extension] " +
        JSON.stringify({
          reason: "send_failed",
          generation: this.generation,
          assignment: a.id,
          method,
        }),
    );
  }

  private pendingMethod(method: string, params: Fields): string {
    return method === "cdp" && typeof params.method === "string"
      ? params.method
      : method;
  }

  private async dispatch(
    a: Assignment,
    message: unknown,
    actor: string,
    peer: BridgePeer,
  ): Promise<void> {
    let msg: Fields;
    try {
      msg = fields(message);
    } catch {
      this.release(a, "bad_client_message");
      return;
    }
    const { id, method, sessionId } = msg;
    if (!Number.isSafeInteger(id) || typeof method !== "string") {
      this.release(a, "bad_client_message");
      return;
    }
    try {
      this.check(a);
      if (!this.clientLive(a, { peer, actor }))
        throw new Error("Browser control ended");
      const enable =
        method === "Runtime.enable" && typeof sessionId === "string"
          ? sessionId
          : undefined;
      const result = await this.command(
        a,
        method,
        fields(msg.params ?? {}),
        sessionId,
        { peer, actor },
      );
      this.check(a);
      if (!this.accessible(a, actor)) throw new Error("Browser control ended");
      if (a.peer === peer) {
        peer.send({ id, sessionId, result });
        if (enable !== undefined) this.replayContexts(a, enable);
      }
    } catch {
      // A refusal can come before the first await, inside the client's own
      // send: its callback for this id exists only once that send returns.
      queueMicrotask(() => {
        if (this.active && a.state.kind !== "released" && a.peer === peer)
          try {
            peer.send({
              id,
              sessionId,
              error: {
                code: -32000,
                message: "Browser command refused or failed",
              },
            });
          } catch {}
      });
    }
  }

  // The client is still the grant's and its agent may still use the grant.
  // The peer is enough for "attached": only assign() sets it, and enter()
  // resets it when the grant leaves "attached".
  private clientLive(a: Assignment, client: Client): boolean {
    return a.peer === client.peer && this.accessible(a, client.actor);
  }

  private async command(
    a: Assignment,
    method: string,
    params: Fields,
    sessionId: unknown,
    client: Client,
  ): Promise<Fields> {
    // Every send for the client, also one after an await, goes through here.
    const cdp = (
      method: string,
      params: Fields,
      target: string | undefined,
      sent?: (id: number) => void,
    ) => {
      if (!this.clientLive(a, client)) throw new Error("Browser control ended");
      return this.request(
        a,
        "cdp",
        { method, params, sessionId: target },
        (id) => {
          this.lift(a, target, id);
          sent?.(id);
        },
      );
    };
    // A public newBrowserCDPSession remains a view of this assignment only.
    if (sessionId === a.browserSession) sessionId = undefined;
    if (sessionId === undefined) {
      switch (method) {
        case "Target.attachToBrowserTarget":
          return { sessionId: a.browserSession };
        case "Browser.getVersion":
          return {
            protocolVersion: "1.3",
            product: "Chrome/Extension",
            userAgent: "Chrome/Extension",
            revision: "",
          };
        case "Target.setAutoAttach":
          // Chrome answers after its attach events, so the result waits for
          // the announce.
          if (a.target && a.state.kind === "attached" && !a.state.announced)
            await (a.state.announcing ??= this.announceTab(a));
          return {};
        case "Target.getTargets":
          return {
            targetInfos: a.target
              ? [a.target, ...a.popups.values()].map((info) =>
                  clientTarget(a, info),
                )
              : [],
          };
        case "Target.getTargetInfo":
          if (params.targetId !== undefined && params.targetId !== pageIdOf(a))
            throw new Error("Unknown target");
          return a.target ? { targetInfo: clientTarget(a, a.target) } : {};
        default:
          throw new Error("Unsupported browser command");
      }
    }
    if (
      typeof sessionId !== "string" ||
      !a.target ||
      (sessionId !== a.session &&
        !a.children.has(sessionId) &&
        !a.popups.has(sessionId))
    )
      throw new Error("Unknown session");
    if (method === "Target.getTargetInfo") {
      const info = a.popups.get(sessionId) ?? a.target;
      if (
        params.targetId !== undefined &&
        params.targetId !== clientTarget(a, info).targetId
      )
        throw new Error("Unknown target");
      return { targetInfo: clientTarget(a, info) };
    }
    if (!pageCommandAllowed(method, params))
      throw new Error("Unsupported page command");
    this.officeCommand(a, method, params, sessionId);
    const target = sessionId === a.session ? undefined : sessionId;
    if (method === "Runtime.runIfWaitingForDebugger") {
      const child = a.children.get(sessionId);
      if (child) child.waiting = false;
    }
    if (
      method === "Page.createIsolatedWorld" &&
      sessionId === a.session &&
      params.frameId === pageIdOf(a)
    ) {
      const world = a.world;
      if (typeof params.worldName === "string") world.name = params.worldName;
      try {
        const result = await cdp(method, params, target);
        world.isolated = "ok";
        return result;
      } catch (error) {
        world.isolated = "error";
        throw error;
      }
    }
    // Chrome's Closed event and this result reach the bridge on separate
    // channels: an answered dialog leaves the list before the client goes on.
    // The page's next dialog can open before the result, and stays listed.
    if (method === "Page.handleJavaScriptDialog") {
      const answered = a.dialogs.get(sessionId);
      const result = await cdp(method, params, target);
      if (a.dialogs.get(sessionId) === answered) a.dialogs.delete(sessionId);
      return result;
    }
    if (method === "Target.setAutoAttach") {
      const result = await cdp(method, params, target);
      // In the same step as the result, so no attach falls in between.
      if (this.clientLive(a, client)) announceChildren(a, sessionId);
      return result;
    }
    if (method === "Page.getFrameTree" && !a.children.has(sessionId)) {
      // A new client's first look at a page that may have committed while no
      // client watched. The gate closes also when the client left: it is the
      // office's own protection, and the next client must find it closed.
      const result = await cdp(method, params, target);
      const tree = result.frameTree as Fields | undefined;
      const url = (tree?.frame as Fields | undefined)?.url;
      const page = a.pages.get(sessionId);
      if (page && typeof url === "string" && a.state.kind !== "released") {
        page.url = url;
        if (this.officeRefused(a, url)) this.closeGate(a, sessionId);
      }
      return result;
    }
    // No request bodies in Chrome's events: the office reads none, and Chrome
    // sends each one twice. Chrome reads 0 as its default of 64 KB.
    if (method === "Network.enable") params = { ...params, maxPostDataSize: 1 };
    if (method !== "Page.captureScreenshot") return cdp(method, params, target);
    if (params.clip !== undefined) {
      const metrics = await cdp("Page.getLayoutMetrics", {}, target);
      params = clipInDips(params, metrics);
    }
    let capture: number | undefined;
    const result = cdp(method, params, target, (id) => {
      capture = id;
    });
    // A page capture still unanswered after CAPTURE_KICK_MS is logged. A
    // release or a reattach drops it, and its answer ends the wait.
    const pending = capture !== undefined && this.pending.get(capture);
    if (pending && !a.children.has(sessionId)) {
      const line = JSON.stringify({
        reason: "capture_slow",
        generation: this.generation,
        assignment: a.id,
        session: target === undefined ? "main" : "popup",
        fullPage: params.captureBeyondViewport === true,
      });
      const log = () => console.info("[browser-extension] " + line);
      const cancel = this.clock.schedule(log, CAPTURE_KICK_MS);
      void pending.done.then(cancel);
    }
    return result;
  }

  // A client command holds its page's draw lease (PageDraws) until
  // LIFT_LINGER_MS after Chrome settles it (not at the client's timeout:
  // Chrome still runs it). A frame's command holds its page's: the extension
  // refuses a screencast on a frame. With its page drawn, a capture of a
  // hidden tab answers too (task c04479de).
  private lift(a: Assignment, target: string | undefined, id: number): void {
    if (extensionOutdated(this.extensionPackage, EXTENSION_KICK_PACKAGE))
      return;
    const pending = this.pending.get(id);
    if (!pending) return;
    const key =
      target === undefined
        ? a.session
        : a.popups.has(target)
          ? target
          : (a.childPages.get(target) ?? a.session);
    a.draws.hold(
      key,
      pending.done,
      () => a.reattaches,
      (method) => this.drawKick(a, method, key === a.session ? undefined : key),
    );
  }

  // A draw lease's screencast command, outside this.pending and the action
  // fence: one that gets no answer must not hold the next action. Says
  // whether it went out.
  private drawKick(
    a: Assignment,
    method: ScreencastMethod,
    sessionId: string | undefined,
  ): boolean {
    if (!this.active || !this.reachable(a)) return false;
    const id = ++this.sequence;
    const params =
      method === "Page.startScreencast" ? { ...SCREENCAST_KICK_PARAMS } : {};
    try {
      this.peer.send({
        kind: "command",
        generation: this.generation,
        id,
        assignment: a.id,
        method: "cdp",
        params: { method, params, sessionId },
      });
    } catch {
      this.sendFailed(a, method);
      return false;
    }
    this.kicks.set(id, a.id);
    return true;
  }

  private release(
    a: Assignment,
    cause: ReleaseCause,
    detail: Fields = {},
  ): void {
    if (a.state.kind === "released") return;
    if (cause !== "connection_closed") this.onOfferEnded?.(a.handle);
    console.info(
      "[browser-extension] " +
        JSON.stringify({
          ...detail,
          reason: "grant_released",
          generation: this.generation,
          assignment: a.id,
          controlSession: a.session,
          pending: this.pendingCount(a.id),
          receivedBytes: a.receivedBytes,
          receivedBy: largestReceived(a),
          cause,
        }),
    );
    const peer = a.peer;
    this.enter(a, LIVE, { kind: "released" });
    this.endLeaves(a);
    a.cancelExpiry?.();
    this.assignments.delete(a.id);
    for (const [id, owner] of this.kicks)
      if (owner === a.id) this.kicks.delete(id);
    a.draws.clear();
    this.dropPending(
      [...this.pending].filter(([, p]) => p.assignment === a.id),
      "Browser control ended; pending outcomes may be unknown",
    );
    if (this.active) {
      try {
        this.peer.send({
          kind: "command",
          generation: this.generation,
          id: ++this.sequence,
          assignment: a.id,
          method: "detach",
          // Only the agent's own close closes a tab it opened.
          params: { close: cause === "revoked" },
        });
      } catch {}
    }
    peer.close();
    this.sendMetadata();
  }

  /** Ends the connection and every grant on it. cause and detail go to the
   * log line; detail never carries page content. */
  close(cause = "closed", detail: Fields = {}): void {
    if (!this.active) return;
    this.active = false;
    console.info(
      "[browser-extension] " +
        JSON.stringify({
          ...detail,
          reason: "connection_ended",
          generation: this.generation,
          cause,
        }),
    );
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.settled();
      pending.reject(
        new Error("Browser disconnected; pending outcomes may be unknown"),
      );
    }
    this.pending.clear();
    for (const settle of [...this.accessSets.values()]) settle("timeout");
    // An offer still creating has no deadline yet. A lost resume keeps the
    // record of the loss before it.
    this.lostOffers = [...this.assignments.values()]
      .filter((a) => a.state.kind !== "creating")
      .map(({ handle, scope, expiresAt }) => ({ handle, scope, expiresAt }));
    for (const a of this.assignments.values())
      this.release(a, "connection_closed");
    this.stopLearning();
    this.onClose();
    this.peer.close();
  }
}
