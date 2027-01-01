// The check of company sign-in (check.ts) in the office that runs, and what
// follows when a member's standing changes.

import { endApiTokenConnections } from "../api-token-connections.ts";
import { recheckOpenAppConnections } from "../app-lifecycle.ts";
import { closeUnusableSockets } from "../auth.ts";
import {
  agentManager,
  askRings,
  askStore,
  computerService,
  cronjobManager,
  discordSupervisor,
  extensionService,
  messagesChanged,
  officePager,
  pagerDelivery,
  scheduledMessageManager,
  gmailSupervisor,
  telegramSupervisor,
  whatsappSupervisor,
} from "../office-managers.ts";
import { cancelOfficeMoveOf } from "../office-move-wiring.ts";
import { runAtServerStop } from "../server-stop.ts";
import { getUser, listUsers } from "../users.ts";
import { webhookRegistry } from "../webhooks/registry.ts";
import type { CompanyPausedMemberWire } from "../../shared/contract-shapes.ts";
import type { AskEntry, SessionContext } from "../../shared/types.ts";
import type { CompanySignInDeps } from "../routes/handlers/company-sign-in.ts";
import { recordAudit } from "../audit-store.ts";
import {
  companyAccountsUnreadable,
  companyStanding,
  notePausesTold,
  onStandingsMayChange,
} from "./accounts.ts";
import { COMPANY_SIGN_IN_ACTOR, COMPANY_SIGN_IN_OFFICE } from "./card-keys.ts";
import { companyCardLines, createCardLinesSender } from "./card-lines.ts";
import {
  checksNow,
  failingChecks,
  startCompanyChecks,
  stopCompanyChecks,
} from "./check.ts";
import { keptOwner } from "./group-roles.ts";
import { companyNoticeFor } from "./notices.ts";
import { createOwnerCards } from "./owner-cards.ts";
import { pausedMembers, pauseOf } from "./paused.ts";
import type { Standing } from "./rules.ts";
import { seatRefusal } from "./seats.ts";
import { noteSecretTold, secretEnd } from "./settings.ts";
import { noteWaitingTold, waitingNow } from "./waiting.ts";

runAtServerStop(stopCompanyChecks);

export type StandingJob = (
  userId: string,
  now: Standing,
) => void | Promise<void>;

// Each way in asks at its use whether the member is paused. These end what is
// open already, and start again after the pause what runs by itself. They run
// for a change, and for each member who is not open at the first good read of
// the records.
const STANDING_JOBS: Readonly<Record<string, StandingJob>> = {
  sockets: (userId, now) => {
    if (now !== "open") closeUnusableSockets(userId);
  },
  apps: (_userId, now) => {
    if (now !== "open") recheckOpenAppConnections();
  },
  "API tokens": (userId, now) => {
    if (now !== "open") endApiTokenConnections(userId);
  },
  browsers: (userId, now) => {
    if (now === "refused") extensionService?.store.dropCode(userId);
    if (now !== "open") extensionService?.pause(userId);
  },
  computers: (userId, now) => {
    if (now === "refused") computerService?.store.dropCode(userId);
    if (now !== "open") computerService?.pause(userId);
  },
  move: (userId, now) => {
    if (now === "refused") cancelOfficeMoveOf(userId, COMPANY_SIGN_IN_ACTOR);
  },
  WhatsApp: (userId, now) => followPause(whatsappSupervisor, userId, now),
  Discord: (userId, now) => followPause(discordSupervisor, userId, now),
  Telegram: (userId, now) => followPause(telegramSupervisor, userId, now),
  Gmail: (userId, now) => followPause(gmailSupervisor, userId, now),
  // After the four apps: the Messages page says that they are paused.
  messages: (userId) => messagesChanged.changed(userId),
  pages: (userId, now) => {
    if (now !== "open") return;
    pagerDelivery.rescheduleMember(userId);
    askRings.refresh([userId]);
  },
};

interface Bridges {
  pause(userId: string): void;
  resume(userId: string): void;
}
function followPause(bridges: Bridges, userId: string, now: Standing): void {
  if (now === "open") bridges.resume(userId);
  else bridges.pause(userId);
}

// Every job runs, whatever another one does: a throw or a rejection of one is
// logged with its name.
export function runStandingJobs(
  jobs: Readonly<Record<string, StandingJob>>,
  userId: string,
  now: Standing,
): void {
  for (const [name, job] of Object.entries(jobs)) {
    const failed = (err: unknown) =>
      console.error(`[company-sign-in] the pause of ${name} failed:`, err);
    try {
      void Promise.resolve(job(userId, now)).catch(failed);
    } catch (err) {
      failed(err);
    }
  }
}

// `before` is null where nobody knows what was: the log has that pause already,
// or the office was off when it began.
function auditStanding(
  userId: string,
  now: Standing,
  before: Standing | null,
): void {
  if (before === null) return;
  const row = { actor: COMPANY_SIGN_IN_ACTOR, targets: [userId], fields: [] };
  if (now === "open") {
    recordAudit({ ...row, operation: "companyAccount.resume" });
    return;
  }
  const pause = companyAccountsUnreadable() ? null : pauseOf(userId);
  recordAudit({
    ...row,
    operation: "companyAccount.pause",
    companyPause: {
      cause: pause?.cause ?? "records_unreadable",
      detail: pause?.detail ?? null,
    },
  });
}

function officeOwnerCards() {
  const pager = (ring: boolean) =>
    officePager(askStore!, COMPANY_SIGN_IN_OFFICE, { ring });
  const cards = createOwnerCards({
    users: () =>
      listUsers().map(({ id, role }) => ({
        id,
        role,
        standing: companyStanding(id),
      })),
    paused: pausedMembers,
    failing: failingChecks,
    checks: checksNow,
    keptOwner,
    seatRefusal,
    waiting: waitingNow,
    noteWaitingTold,
    secretEnd,
    noteSecretTold,
    noteTold: notePausesTold,
    pagers: {
      paused: pager(false),
      unchecked: pager(true),
      keptOwner: pager(false),
      seats: pager(false),
      waiting: pager(false),
      secret: pager(false),
    },
    now: Date.now,
  });
  return {
    // While the records cannot be read, nobody knows who is paused: the cards
    // stay as they are.
    settle() {
      if (!companyAccountsUnreadable()) cards.settle();
    },
  };
}

export function startOfficeCompanyChecks(): void {
  const cards = officeOwnerCards();
  const lines = createCardLinesSender({
    lines: companyCardLines,
    openAsks: () => askStore?.listAll() ?? [],
    send: (entry) => sendCard(entry),
  });
  startCompanyChecks({
    standingChanged: (userId, now, before) => {
      auditStanding(userId, now, before);
      runStandingJobs(STANDING_JOBS, userId, now);
    },
    settled: () => {
      cards.settle();
      lines.settle();
      tellPages();
    },
  });
}

// ---- The open pages ----

interface OpenPage {
  data: { session: { userId: string; role: "owner" | "member" } };
}
// The notice that each open page has.
const shown = new WeakMap<OpenPage, string>();
let tellPages: () => void = () => {};
let sendCard: (entry: AskEntry) => void = () => {};

// For the session context that the office sends to this page now.
export function companyNoticeOn(page: OpenPage): Partial<SessionContext> {
  const companyNotice = companyNoticeFor(page.data.session);
  shown.set(page, JSON.stringify(companyNotice));
  return companyNotice ? { companyNotice } : {};
}

// What the handlers of company sign-in need from the office. `send`: the
// session context of an open page, again. `sendAsk`: an ask as it is, again to
// the pages that show it. `stepsChanged`: a change may do a step ask.
export function companySignInDeps<P extends OpenPage>(
  pages: ReadonlySet<P>,
  send: (page: P) => void,
  sendAsk: (entry: AskEntry) => void,
  stepsChanged: () => void,
): CompanySignInDeps {
  sendCard = sendAsk;
  onStandingsMayChange(stepsChanged);
  // Only to a page whose notice is another one by now.
  tellPages = () => {
    for (const page of pages) {
      const now = JSON.stringify(companyNoticeFor(page.data.session));
      if (shown.get(page) !== now) send(page);
    }
  };
  return {
    ...officeReads,
    switched: () => {
      pages.forEach(send);
      stepsChanged();
    },
    draftChanged: stepsChanged,
  };
}
const officeReads = {
  userIdForUsername: (username: string) => getUser(username)?.id ?? null,
  rooms: () => agentManager.getOrdinaryRooms().map((room) => room.id),
  // What is on and waits while the member is paused.
  waits: (userId: string): CompanyPausedMemberWire["waits"] => ({
    schedules: cronjobManager
      .listCronjobs()
      .filter((job) => job.userId === userId && job.enabled).length,
    webhooks: webhookRegistry
      .list()
      .filter((hook) => hook.userId === userId && hook.enabled).length,
    scheduledMessages: scheduledMessageManager.countForMember(userId),
  }),
};
