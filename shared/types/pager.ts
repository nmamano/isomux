// Pager: pages, their deliveries and transitions.
// Imported through shared/types.ts.

// The pager (internal-docs/pager-design.md). User-facing copy calls one record
// a "page"; code says PagerEntry because the UI already uses `page` for its
// views.
export type PagerState = "open" | "acked" | "resolved";

// Who raised the page. The room is a snapshot taken at the first raise: it
// decides who can see the page, and stays put if the agent moves later. An
// app's room is its creator agent's room at the first raise, or null when that
// agent or its room is gone; the app owner and office owners always see an app
// page, and a null room leaves it to them alone.
export type PagerSource =
  | {
      kind: "agent";
      agentId: string;
      name: string; // display snapshot; the agent may be renamed or gone
      roomId: string;
    }
  | {
      kind: "app";
      appName: string;
      // The app's registration generation. A deleted app's name can be
      // registered again; the new registration never shares its pages.
      registrationGen: number;
      name: string; // the app name, for display
      roomId: string | null;
    }
  // The office itself, about one of the member's own features (WhatsApp, task
  // d03a61d8; Discord, task 7fd44c30). No room: only the target member sees
  // it.
  | {
      kind: "office";
      feature: "whatsapp" | "discord" | "telegram" | "gmail";
      name: string; // the feature name, for display
      roomId: null;
    };

// The send to the member's own channel. Never holds the destination URL or a
// raw response body.
//   not_delivered - no send has succeeded yet (includes no_webhook)
//   delivered     - the last attempt succeeded
//   failed        - a send succeeded earlier, and the last attempt failed
export type PagerDeliveryState = "not_delivered" | "delivered" | "failed";

// Why the last attempt failed. no_webhook means nothing was sent.
export type PagerDeliveryFailure =
  "no_webhook" | "http_4xx" | "http_5xx" | "rate_limited" | "network";

export interface PagerDelivery {
  state: PagerDeliveryState;
  sends: number; // successful sends
  lastAttemptAt?: number;
  lastFailure?: PagerDeliveryFailure;
  // The one "resolved" message: pending from the resolve until its attempt
  // ends (sent, refused, or no webhook). A pending notice is retried after a
  // restart, so a crash between the send and this record can send it twice.
  resolvedNotice?: "pending" | "done";
}

export interface PagerTransition {
  by: string; // display name of the actor (member or agent)
  at: number;
}

export interface PagerEntry {
  id: string; // 16-char hex (8-char on pages raised before 2026-10)
  createdAt: number;
  lastRaisedAt: number;
  raiseCount: number;
  source: PagerSource;
  // The member who receives the page: the source's manager.
  targetUserId: string;
  title: string;
  body?: string;
  // Dedupe key chosen by the source.
  key?: string;
  state: PagerState;
  acked?: PagerTransition;
  resolved?: PagerTransition;
  delivery: PagerDelivery;
  // The paged ask the page is (task 74e8fc07): set on every page the compat
  // routes build from an ask.
  askId?: string;
}

// Resolve order, oldest first: when the page was resolved, then its id. The
// server archives resolved pages in this order and lists them newest first,
// and the client's "Load more" cursor is its oldest held page in it, so both
// sides must use this one comparison.
export function comparePagerResolve(a: PagerEntry, b: PagerEntry): number {
  return (
    (a.resolved?.at ?? 0) - (b.resolved?.at ?? 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

// Resolved pages per list read: the server's default, and the view's slice.
export const PAGER_RESOLVED_SLICE = 50;
