// The two cards of company sign-in in the owners' Inbox. One lists the paused
// members and rings nobody: a person who leaves is ordinary. The other says
// that the office cannot check its members, and it rings: after 24 hours that
// closes the office for everybody who is connected. Only to owners who are not
// paused.

import type { CompanyCheckFailure } from "../../shared/contract-shapes.ts";
import { PAUSED_CARD_KEY, UNCHECKED_CARD_KEY } from "./card-keys.ts";
import type { FailingCheck } from "./check.ts";
import type { PausedMember } from "./paused.ts";
import type { Standing } from "./rules.ts";

// At most one new card about paused members in this time, so a group of
// pauses, or a dismiss in the middle of it, gives one card and not one each.
export const PAUSED_CARD_EVERY_MS = 15 * 60 * 1000;
// A failure that can pass by itself rings when the member's last good answer
// is this old, and not at the first failed answer since the start.
export const FAILING_CARD_AFTER_MS = 60 * 60 * 1000;

export interface OwnerCardPager {
  // False: the card could not be saved; the next settle tries again.
  raise(userId: string, key: string, title: string, body: string): boolean;
  close(userId: string, key: string): void;
}

export interface OwnerCardsDeps {
  // Every member of the office now.
  users(): readonly {
    id: string;
    role: "owner" | "member";
    standing: Standing;
  }[];
  paused(): readonly PausedMember[];
  failing(): readonly FailingCheck[];
  // `possible`: the switch is on and a member who is not refused has an
  // account. `good`: a provider answered well about one since the start.
  checks(): { possible: boolean; good: boolean };
  // CompanyPause.told of these refused members. Calls no standing change.
  noteTold(userIds: readonly string[]): void;
  pagers: Record<"paused" | "unchecked", OwnerCardPager>;
  now(): number;
}

export interface OwnerCards {
  // Opens and closes the cards as they are due now. At each turn of the check,
  // each change of a standing, a removal and a change of role. Never throws,
  // and a call from inside itself does nothing.
  settle(): void;
}

// The stored texts name nobody and quote nobody: the ask history keeps them for
// good, and agents read asks. The settings page has the provider's words.
const PAUSED_TEXT = [
  "Company sign-in paused some members",
  "They cannot come in, and their schedules and webhooks wait. The list is also in Settings > Office > Sign-in.",
] as const;
const UNCHECKED_TITLE = "Company sign-in cannot check your members";
const UNCHECKED_END =
  "Members whom the office cannot check for 24 hours are paused. See Settings > Office > Sign-in.";

// What concerns one member alone, or what the owner did: no reason to ring.
const QUIET: readonly CompanyCheckFailure[] = [
  "other_account",
  "too_many_groups",
  "earlier_client",
];
// How grave an outage is; 0 is none.
const GRAVITY = { error: 1, bad_client: 2, no_provider: 3 } as const;
type Gravity = 0 | 1 | 2 | 3;
const UNCHECKED_BODY: Record<Exclude<Gravity, 0>, string> = {
  1: "The provider does not answer, or it answers with an error.",
  2: "The client ID or the client secret is wrong, or the secret expired.",
  3: "The client secret or the Public URL is missing.",
};

export function createOwnerCards(deps: OwnerCardsDeps): OwnerCards {
  const { pagers } = deps;
  let settling = false;
  let owners = "";
  // Whether a card can be open: after a start one can be from before it.
  const maybeOpen = { paused: true, unchecked: true };
  let pausedAt = -Infinity;
  // The members on hold whom a card listed.
  const heldTold = new Set<string>();
  // The gravest reason that this outage raised.
  let raised: Gravity = 0;

  const close = (card: "paused" | "unchecked", userIds: readonly string[]) => {
    for (const userId of userIds) pagers[card].close(userId, KEYS[card]);
  };
  // To each open owner. True when one of them has it.
  function raise(
    card: "paused" | "unchecked",
    [title, body]: readonly [string, string],
  ): boolean {
    const got = deps
      .users()
      .filter((u) => u.role === "owner" && u.standing === "open")
      .map((u) => pagers[card].raise(u.id, KEYS[card], title, body));
    maybeOpen[card] ||= got.includes(true);
    return got.includes(true);
  }

  function settlePaused(): void {
    const paused = deps.paused();
    for (const id of heldTold)
      if (!paused.some((m) => m.userId === id && m.standing === "hold"))
        heldTold.delete(id);
    if (paused.length === 0) {
      if (maybeOpen.paused) close("paused", deps.users().map(idOf));
      maybeOpen.paused = false;
      return;
    }
    const failing = new Set(deps.failing().map((f) => f.userId));
    const news = paused.filter((m) =>
      m.standing === "refused"
        ? !m.told
        : failing.has(m.userId) && !heldTold.has(m.userId),
    );
    const now = deps.now();
    // Also when the clock went back since.
    const early = now >= pausedAt && now < pausedAt + PAUSED_CARD_EVERY_MS;
    if (news.length === 0 || early || !raise("paused", PAUSED_TEXT)) return;
    pausedAt = now;
    for (const m of news) if (m.standing === "hold") heldTold.add(m.userId);
    const refused = news.filter((m) => m.standing === "refused");
    if (refused.length > 0) deps.noteTold(refused.map((m) => m.userId));
  }

  function settleUnchecked(): void {
    const failing = deps.failing().filter((f) => !QUIET.includes(f.reason));
    if (failing.length === 0) {
      const { possible, good } = deps.checks();
      // After a start nobody knows yet whether the checks work.
      if (possible && !good) return;
      if (maybeOpen.unchecked) close("unchecked", deps.users().map(idOf));
      maybeOpen.unchecked = false;
      raised = 0;
      return;
    }
    const now = deps.now();
    const gravest = Math.max(
      ...failing.map((f) => {
        if (f.reason === "bad_client" || f.reason === "no_provider")
          return GRAVITY[f.reason];
        const lasts = now - f.lastGoodAt > FAILING_CARD_AFTER_MS;
        return lasts && f.answers >= 2 ? GRAVITY.error : 0;
      }),
    ) as Gravity;
    // The same outage raises again only with a graver text.
    if (gravest === 0 || gravest <= raised) return;
    const text = `${UNCHECKED_BODY[gravest]}\n\n${UNCHECKED_END}`;
    if (raise("unchecked", [UNCHECKED_TITLE, text])) raised = gravest;
  }

  // A person who is no owner any more keeps no card.
  function settleRoles(): void {
    const users = deps.users();
    const now = users.filter((u) => u.role === "owner").map(idOf);
    if (now.join() === owners) return;
    owners = now.join();
    const others = users.filter((u) => u.role !== "owner").map(idOf);
    for (const card of ["paused", "unchecked"] as const) close(card, others);
  }

  return {
    settle() {
      if (settling) return;
      settling = true;
      try {
        settleRoles();
        settlePaused();
        settleUnchecked();
      } catch (err) {
        console.error("[company-sign-in] the owners' cards failed:", err);
      } finally {
        settling = false;
      }
    },
  };
}
const idOf = (user: { id: string }) => user.id;
const KEYS = {
  paused: PAUSED_CARD_KEY,
  unchecked: UNCHECKED_CARD_KEY,
} as const;
