// A member's mailbox as the office runs it: the Gmail supervisor and the real
// routes module, on the stand-in for Google (gmail-fake-api.ts) and a clock
// that only the test moves. What went to an agent, and what the log was told,
// are lists.

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gmailAllows } from "../../shared/gmail.ts";
import type {
  GmailKeyType,
  GmailMatch,
  GmailRoute,
} from "../../shared/gmail.ts";
import type { GapReason, RefusedReason } from "../../shared/message-log.ts";
import { createGoogleApi } from "../gmail/google.ts";
import { createGmailRoutes, type GmailRoutes } from "../gmail/routes.ts";
import { gmailMemberDir } from "../gmail/store.ts";
import {
  createGmailSupervisor,
  GMAIL_CHECK_MS,
  type GmailSignInResult,
  type GmailSupervisor,
} from "../gmail/supervisor.ts";
import type { MessageNote } from "../messaging/message-log.ts";
import { FakeGoogle, type GoogleClient } from "./gmail-fake-api.ts";

export const SAM = "u-sam";
// Tuesday 2027-01-05, noon in California.
export const START = Date.UTC(2027, 0, 5, 20);
export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const PRIMARY: GmailMatch = { kind: "tab", tab: "primary" };

interface Timer {
  at: number;
  run: () => void;
}

export interface Delivery {
  agentId: string;
  routeId: string;
  text: string;
  // The ids of the emails in it.
  ids: string[];
  notes: MessageNote[];
}

const open: GmailBench[] = [];

// Ends every bench of a test and deletes its files.
export async function endGmailBenches(): Promise<void> {
  for (const bench of open.splice(0)) await bench.end();
}

export class GmailBench {
  now = START;
  // Google's clock less the office's.
  googleAhead = 0;
  readonly stateRoot = mkdtempSync(join(tmpdir(), "isomux-gmail-"));
  readonly google = new FakeGoogle(() => this.now + this.googleAhead);
  readonly delivered: Delivery[] = [];
  readonly refused: { id: string; routeId: string; reason: RefusedReason }[] =
    [];
  readonly missed: { routeId: string; reason: GapReason }[] = [];
  // The routes whose gap row is open: a next loss would go into that row.
  readonly openGaps = new Set<string>();
  readonly pages: { key: string; title: string; body: string }[] = [];
  readonly errors: unknown[] = [];
  // The members that forget was called for.
  readonly forgotten: string[] = [];
  readonly paused = new Set<string>();
  // The agents whose queue refuses a delivery.
  readonly full = new Set<string>();
  readonly gone = new Set<string>();
  // The agents that another member manages now.
  readonly theirs = new Set<string>();
  // A member who is being removed.
  closed = false;
  origin: string | null = "https://office.example.com";
  // Run when a status is told, and when the log rows go.
  onStatus: (() => void) | null = null;
  onForget: (() => void) | null = null;
  // Runs when a delivery is handed over.
  onDeliver: (() => void) | null = null;
  // Takes the deliveries in place of the list `delivered`.
  hand:
    | ((route: GmailRoute, text: string, notes: MessageNote[]) => boolean)
    | null = null;
  supervisor: GmailSupervisor;
  readonly routes: GmailRoutes;

  private timers: Timer[] = [];
  private tokens = 0;

  constructor() {
    let routeIds = 0;
    this.routes = createGmailRoutes({
      stateRoot: this.stateRoot,
      now: () => this.now,
      newId: () => `g_${++routeIds}`,
      agent: (agentId) =>
        this.gone.has(agentId)
          ? null
          : {
              userId: this.theirs.has(agentId) ? "u-ned" : SAM,
              access: "office",
              name: agentId,
            },
      isOfficeOwner: () => false,
      memberReachesAgentRoom: () => true,
      allows: (userId, mode) => {
        const status = this.supervisor.status(userId);
        return status !== null && gmailAllows(status, mode);
      },
      onChange: () => {},
    });
    this.supervisor = this.build();
    open.push(this);
  }

  private build(): GmailSupervisor {
    return createGmailSupervisor({
      stateRoot: this.stateRoot,
      clock: {
        now: () => this.now,
        setTimeout: (run, ms) => {
          const timer = { at: this.now + ms, run };
          this.timers.push(timer);
          return timer;
        },
        clearTimeout: (handle) => {
          this.timers = this.timers.filter((t) => t !== handle);
        },
      },
      google: createGoogleApi({
        fetch: this.google.fetch,
        now: () => this.now,
      }),
      publicOrigin: () => this.origin,
      randomToken: () => `token-${++this.tokens}-${"r".repeat(43)}`,
      routes: {
        rows: (userId) => this.routes.rows(userId),
        check: (userId, route) => this.routes.check(userId, route),
        labelsNow: (userId, labels) => this.routes.labelsNow(userId, labels),
        allowReplies: (...a) => this.routes.allowReplies(...a),
      },
      log: () => ({
        waiting: () => {},
        skipped: () => {},
        forget: () => {},
        refused: (route, notes, reason) => {
          for (const note of notes)
            this.refused.push({
              id: note.messageId,
              routeId: route.id,
              reason,
            });
        },
        missed: (route, _place, reason) => {
          this.missed.push({ routeId: route.id, reason });
          this.openGaps.add(route.id);
        },
        missedClosed: (route) => this.openGaps.delete(route.id),
      }),
      deliver: (_userId, route, text, notes) => {
        this.onDeliver?.();
        if (this.hand) return this.hand(route, text, notes);
        if (this.full.has(route.agentId)) return false;
        this.delivered.push({
          agentId: route.agentId,
          routeId: route.id,
          text,
          ids: notes.map((n) => n.messageId),
          notes,
        });
        return true;
      },
      forget: (userId) => {
        this.forgotten.push(userId);
        this.onForget?.();
      },
      emitStatus: () => this.onStatus?.(),
      paused: (userId) => this.paused.has(userId),
      assertMemberOpen: () => {
        if (this.closed) throw new Error("the member is being removed");
      },
      onError: (_userId, error) => this.errors.push(error),
      pager: {
        raise: (_userId, key, title, body) =>
          this.pages.push({ key, title, body }),
      },
    });
  }

  // Until no call waits for the stand-in and nothing more happens. A call that
  // a test holds does not count.
  held = 0;
  async settle(): Promise<void> {
    let quiet = 0;
    for (let turn = 0; quiet < 8; turn++) {
      if (turn > 50_000)
        throw new Error("the supervisor does not come to rest");
      const before = this.google.calls.length;
      await new Promise((resolve) => setImmediate(resolve));
      quiet =
        this.google.open <= this.held && this.google.calls.length === before
          ? quiet + 1
          : 0;
    }
  }

  // Moves the clock, and runs each timer at its own time.
  async pass(ms: number): Promise<void> {
    const end = this.now + ms;
    await this.settle();
    for (let runs = 0; ; runs++) {
      if (runs > 5_000) throw new Error("the timers never end");
      const next = this.timers
        .filter((t) => t.at <= end)
        .toSorted((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.timers = this.timers.filter((t) => t !== next);
      this.now = Math.max(this.now, next.at);
      next.run();
      await this.settle();
    }
    this.now = end;
  }

  // Long enough for the next check.
  check(): Promise<void> {
    return this.pass(GMAIL_CHECK_MS + SECOND);
  }

  // A whole sign-in with this key, or with the stored one.
  async signIn(
    client?: GoogleClient,
    keyType: GmailKeyType = "web",
  ): Promise<GmailSignInResult> {
    const started = this.supervisor.signIn(
      SAM,
      client
        ? { clientId: client.id, clientSecret: client.secret, keyType }
        : {},
    );
    if (!started.ok) throw new Error(`no sign-in: ${started.error}`);
    const result = this.supervisor.finish(
      SAM,
      this.google.consent(started.res.url),
    );
    // The caller sees a rejection after the wait below.
    result.catch(() => {});
    await this.settle();
    return result;
  }

  // Connected, with one route on Primary to agent "mail", after the first
  // check. The clock stands a second after the connection's check.
  async connect(match: GmailMatch | null = PRIMARY): Promise<GoogleClient> {
    const client = this.google.client();
    const result = await this.signIn(client);
    if (!result.ok) throw new Error(`not connected: ${result.error}`);
    if (match) this.route(match, "mail");
    await this.check();
    return client;
  }

  route(match: GmailMatch, agentId: string): string {
    const made = this.routes.create(SAM, {
      name: `${match.kind} ${agentId}`,
      agentId,
      match,
    });
    if (!made.ok) throw new Error(`no route: ${made.error}`);
    return made.route.id;
  }

  // Each write of this file fails until the returned function runs: a folder is
  // where the write goes first.
  failWrites(file: "account.json" | "position.json"): () => void {
    const path = join(
      gmailMemberDir(this.stateRoot, SAM),
      `${file}.${process.pid}.tmp`,
    );
    mkdirSync(path);
    return () => rmSync(path, { recursive: true });
  }

  // The office stops and starts again on the same files.
  async restart(offFor = 0): Promise<void> {
    await this.supervisor.shutdown();
    this.timers = [];
    this.now += offFor;
    this.supervisor = this.build();
    this.supervisor.boot();
    await this.settle();
  }

  // What reached the agents: "<agent>: <ids>", in order.
  got(): string[] {
    return this.delivered.map((d) => `${d.agentId}: ${d.ids.join(" ")}`);
  }

  state() {
    return this.supervisor.status(SAM)?.status;
  }

  async end(): Promise<void> {
    this.google.intercept = null;
    await this.supervisor.shutdown();
    rmSync(this.stateRoot, { recursive: true, force: true });
  }
}
