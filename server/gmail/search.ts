// What a check asks Gmail for, and which route takes an email. Pure.

import type { GmailRoute, GmailTab } from "../../shared/gmail.ts";
import type { GmailHit, GmailThread } from "./google.ts";

// Whether Gmail shows the emails of a tab in Primary, because the member
// turned the tab off.
export type TabsInPrimary = Partial<Record<GmailTab, boolean>>;

const TAB_LABELS: Readonly<Record<string, GmailTab>> = {
  CATEGORY_PERSONAL: "primary",
  CATEGORY_UPDATES: "updates",
  CATEGORY_PROMOTIONS: "promotions",
  CATEGORY_SOCIAL: "social",
  CATEGORY_FORUMS: "forums",
};
const NEVER = ["SENT", "DRAFT", "SPAM", "TRASH"];

const seconds = (ms: number) => Math.floor(ms / 1000);

// The search of a check: the inbox and each label that has a route, from
// `since` on (epoch ms). Live and dead routes count the same.
export function checkQuery(
  since: number,
  routes: readonly GmailRoute[],
): string {
  // A label's name holds no quote (server/gmail/routes.ts).
  const places = [
    "in:inbox",
    ...routes.flatMap(({ match }) =>
      match.kind === "label" ? [`label:"${match.name}"`] : [],
    ),
  ];
  const where = places.length > 1 ? `(${places.join(" OR ")})` : places[0];
  return `${where} after:${seconds(since)}`;
}

// Whether Gmail shows this email in Primary: the query, and the answer.
export function primaryProbe(hit: GmailHit): {
  query: string;
  answer(threads: readonly GmailThread[]): boolean;
} {
  const at = seconds(hit.receivedAt);
  return {
    query: `category:primary after:${at - 1} before:${at + 2}`,
    answer: (threads) => threads.some((t) => t.id === hit.threadId),
  };
}

// The new emails among the hits, oldest first: received at or after `since`,
// with an unknown id, in the inbox or under the label of a route, and not sent
// by the member, a draft, spam or trash.
export function newHits(
  hits: readonly GmailHit[],
  since: number,
  known: ReadonlySet<string>,
  routes: readonly GmailRoute[],
): GmailHit[] {
  const places = new Set(["INBOX"]);
  for (const { match } of routes)
    if (match.kind === "label") places.add(match.labelId);
  return hits
    .filter(
      (hit) =>
        hit.receivedAt >= since &&
        !known.has(hit.id) &&
        hit.labelIds.some((l) => places.has(l)) &&
        !hit.labelIds.some((l) => NEVER.includes(l)),
    )
    .toSorted((a, b) => a.receivedAt - b.receivedAt);
}

// The tab whose label the email has; Primary without one.
function tabOf(hit: GmailHit): GmailTab {
  for (const label of hit.labelIds)
    if (Object.hasOwn(TAB_LABELS, label)) return TAB_LABELS[label];
  return "primary";
}

const tabRoute = (routes: readonly GmailRoute[], tab: GmailTab) =>
  routes.find((r) => r.match.kind === "tab" && r.match.tab === tab) ?? null;

// The route of the sender or of a label. An address goes before a domain, and
// a longer domain before a shorter one.
function namedRoute(
  hit: GmailHit,
  routes: readonly GmailRoute[],
): GmailRoute | null {
  const domain = hit.from.slice(hit.from.lastIndexOf("@") + 1);
  let best: { route: GmailRoute; weight: number } | null = null;
  for (const route of routes) {
    if (route.match.kind !== "sender") continue;
    const { value } = route.match;
    const weight = value.includes("@")
      ? hit.from === value
        ? Infinity
        : 0
      : domain === value || domain.endsWith(`.${value}`)
        ? value.length
        : 0;
    if (weight > (best?.weight ?? 0)) best = { route, weight };
  }
  return (
    best?.route ??
    routes.find(
      (r) => r.match.kind === "label" && hit.labelIds.includes(r.match.labelId),
    ) ??
    null
  );
}

// The tab whose label the email has, when a probe must say if Gmail shows that
// tab in Primary: there is a Primary route, no other route takes the email,
// and `tabs` has no answer. Null: routeFor can decide.
export function tabToProbe(
  hit: GmailHit,
  routes: readonly GmailRoute[],
  tabs: TabsInPrimary,
): GmailTab | null {
  const tab = tabOf(hit);
  return tab === "primary" ||
    tabs[tab] !== undefined ||
    !tabRoute(routes, "primary") ||
    tabRoute(routes, tab) ||
    namedRoute(hit, routes)
    ? null
    : tab;
}

// The route that takes the email, also a dead one: sender, then label, then
// tab. Null: no agent gets it.
export function routeFor(
  hit: GmailHit,
  routes: readonly GmailRoute[],
  tabs: TabsInPrimary,
): GmailRoute | null {
  const tab = tabOf(hit);
  return (
    namedRoute(hit, routes) ??
    tabRoute(routes, tab) ??
    (tabs[tab] === true ? tabRoute(routes, "primary") : null)
  );
}
