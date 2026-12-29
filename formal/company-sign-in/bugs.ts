// Planted bugs: one check of rules.ts (or of a step) is taken out, and the
// named rule must break in the named configuration. The control of each is the
// same search without the bug, which breaks nothing (models.ts runs both).
import type { Edit } from "./search.ts";

export interface Bug {
  config: string;
  // The rule that must break.
  breaks: string;
  rules?: Edit[];
  model?: Edit[];
}

const cut = (text: string): Edit[] => [[text, ""]];

const FORGETS: Edit[] = [
  [
    `refused: record?.refused ?? false,\n    lastGoodAt: now,`,
    `refused: false,\n    lastGoodAt: now,`,
  ],
];

export const BUGS: Record<string, Bug> = {
  // ---- callback ----
  stateIgnored: {
    config: "links",
    breaks: "ownBrowser",
    rules: cut(
      `  if (input.state !== pending.state) return { ok: false, reason: "state" };\n`,
    ),
  },
  neverExpires: {
    config: "restart",
    breaks: "inTime",
    rules: cut(
      `  if (input.now >= pending.expiresAt) return { ok: false, reason: "expired" };\n`,
    ),
  },
  asksOldProvider: {
    config: "restart",
    breaks: "noCallAfterChange",
    rules: cut(`  if (input.providerHash !== pending.providerHash)
    return { ok: false, reason: "provider_changed" };\n`),
  },
  answerOfOldProvider: {
    config: "restart",
    breaks: "sameSettings",
    rules: cut(`  if (input.providerHash !== input.usedProviderHash)
    return { do: "provider_changed" };\n`),
  },
  connectsOldProvider: {
    config: "connectChanges",
    breaks: "sameSettings",
    rules: cut(`  if (input.providerHash !== input.usedProviderHash)
    return { ok: false, reason: "provider_changed" };\n`),
  },
  otherSession: {
    config: "shared",
    breaks: "sameSession",
    rules: [["    pending.purpose.session !== input.session\n", "    false\n"]],
  },
  noConflict: {
    config: "shared",
    breaks: "noSwap",
    rules: cut(
      `  if (sessionMember && sessionMember !== who.id) return { do: "conflict" };\n`,
    ),
  },
  newcomerTakesSession: {
    config: "newcomer",
    breaks: "noSwap",
    rules: [[`sessionMember ? "conflict" : "newcomer"`, `"newcomer"`]],
  },
  anyAccountOpens: {
    config: "links",
    breaks: "holderOnly",
    rules: [
      [
        `    if (record.account !== input.account) continue;`,
        `    if (!record.account) continue;`,
      ],
    ],
  },
  takesAnAccount: {
    config: "connectChanges",
    breaks: "oneHolder",
    rules:
      cut(`  if (who.kind === "member" && who.by === "account" && who.id !== sessionMember)
    return { ok: false, reason: "account_taken" };\n`),
    // Anna used the provider in Mallory's browser, too.
    model: [
      [`v: "acc-anna", a: "acc-mallory" };`, `v: "acc-anna", a: "acc-anna" };`],
    ],
  },
  replacesInSilence: {
    config: "second",
    breaks: "neverReplaced",
    rules: cut(`    return { ok: false, reason: "member_has_account" };\n`).map(
      ([from]) => [from, `    return { ok: true };\n`],
    ),
  },

  // ---- people ----
  emailMakesOwner: {
    config: "address",
    breaks: "emailNeverOwner",
    rules: cut(`byEmail.role !== "owner" && `),
  },
  emailReplacesAccount: {
    config: "address",
    breaks: "emailNeverReplaces",
    rules: cut(`!connected && `),
  },
  emailReplacesMark: {
    config: "address",
    breaks: "emailNeverReplaces",
    rules: cut(` && !record?.exempt`),
  },
  emailOfRefused: {
    config: "address",
    breaks: "emailNeverRefused",
    rules: cut(` && !record?.refused`),
  },
  addressTwice: {
    config: "address",
    breaks: "oneAddress",
    rules: cut(`    return { kind: "same-email", id: byEmail.id };\n`),
  },
  cardConnectsOwner: {
    config: "address",
    breaks: "cardConnectsOnly",
    rules: [
      [`    member?.role === "member" &&`, `    member !== undefined &&`],
    ],
  },
  cardReplacesAccount: {
    config: "address",
    breaks: "cardConnectsOnly",
    rules: [
      [
        `(!record?.account || record.refused || record.issuer !== input.issuer)`,
        `(!record?.account || record.issuer !== null)`,
      ],
    ],
  },
  cardConnectsRemoved: {
    config: "removals",
    breaks: "cardConnectsOnly",
    rules: [
      [`    member?.role === "member" &&`, `    member?.role !== "owner" &&`],
    ],
  },
  cardEndsPause: {
    config: "address",
    breaks: "refusedStaysOut",
    rules: [[`refused: input.record?.refused ?? false`, `refused: false`]],
  },
  unverifiedAddress: {
    config: "address",
    breaks: "emailOnlyTheirs",
    rules: [[`    input.verifiedEmailKey === null\n`, `    false\n`]],
  },
  forgetsRemoved: {
    config: "removals",
    breaks: "removedStaysOut",
    rules: [[`      : { kind: "removed", id };`, `      : { kind: "new" };`]],
  },
  forgetsPurged: {
    config: "removals",
    breaks: "removedStaysOut",
    rules: cut(`  if (input.removedAccounts.includes(input.account))
    return { kind: "removed", id: null, alike: (byEmail ?? byName)?.id ?? null };\n`),
  },
  connectOpensPurged: {
    config: "addedAgain",
    breaks: "purgedIsNobodys",
    rules: cut(
      `  if (who.kind === "removed") return { ok: false, reason: "account_removed" };\n`,
    ),
  },
  cardKeepsPurged: {
    config: "addedAgain",
    breaks: "purgedIsNobodys",
    model: [
      [
        `  purged = without(purged, account);
  card = null;
};
export const cardRestores`,
        `  card = null;
};
export const cardRestores`,
      ],
    ],
  },
  purgeTakesHeldAccount: {
    config: "removals",
    breaks: "purgedIsNobodys",
    rules: [
      [
        `    (account) => !others.some((other) => other.account === account),`,
        `    () => true || others,`,
      ],
    ],
  },
  cardConnectsAlikeOwner: {
    config: "addedAgain",
    breaks: "cardConnectsOnly",
    rules: [
      [`    member?.role === "member" &&`, `    member !== undefined &&`],
    ],
  },
  // Disconnected, or marked, and then removed.
  forgetsDisconnected: {
    config: "removedNames",
    breaks: "removedStaysOut",
    rules: cut(`  for (const [id, record] of Object.entries(records))
    if (!inOffice(id) && record.formerAccounts.includes(input.account))
      return { kind: "removed", id };\n`),
  },
  disconnectForgets: {
    config: "removals",
    breaks: "removedStaysOut",
    rules: [
      [
        `    formerAccounts: formerOf(record, null),\n  };`,
        `    formerAccounts: [],\n  };`,
      ],
    ],
  },
  markForgets: {
    config: "removals",
    breaks: "removedStaysOut",
    rules: [
      [
        `    formerAccounts: formerOf(record, null),\n    refused`,
        `    formerAccounts: [],\n    refused`,
      ],
    ],
  },
  purgeForgetsDisconnected: {
    config: "removals",
    breaks: "removedStaysOut",
    rules: [[`    : [...record.formerAccounts];`, `    : [];`]],
  },
  removedKeepsAccount: {
    config: "removals",
    breaks: "recordsAreRight",
    rules: [
      [
        `    account: mine ? null : record.account,`,
        `    account: record.account,`,
      ],
    ],
  },
  forgetsRemovedName: {
    config: "removedNames",
    breaks: "namesakeAsks",
    rules: cut(
      ` ?? input.removed.find((member) => member.nameKey === input.nameKey)`,
    ),
  },
  secondAnna: {
    config: "address",
    breaks: "namesakeAsks",
    rules: cut(
      `  if (sameName) return { kind: "same-name", id: sameName.id };\n`,
    ),
  },
  alwaysMakes: {
    config: "seats",
    breaks: "autoOnly",
    rules: cut(` && input.rules.autoMembers`),
  },
  seatDecidedOnce: {
    config: "address",
    breaks: "oneHolder",
    model: [
      [
        `  const result = settle(seat);
  if (result.do === "sign-in") signInAs(result.member, seat, "email");`,
        `  const result = { do: "newcomer" };`,
      ],
      [
        `  if (decideNewcomer({ who: who(seat), rules: rules() }) !== "make")
    card = seat;`,
        `  if (decideNewcomer({ who: { kind: "new" }, rules: rules() }) !== "make")
    card = seat;`,
      ],
    ],
  },
  seatOfEarlierProvider: {
    config: "issuer",
    breaks: "presentProvider",
    model: [
      [`    usedProviderHash: seat.issuer,`, `    usedProviderHash: issuer,`],
    ],
  },
  cardRestoresNamesake: {
    config: "removedNames",
    breaks: "cardRestoresOnly",
    rules: [
      [
        `    who.kind === "removed" && input.removed.some(({ id }) => id === who.id)`,
        `    who.kind !== "new" && input.removed.some(({ id }) => id === who.id)`,
      ],
    ],
  },
  restoreForgetsAccount: {
    config: "removals",
    breaks: "recordsAreRight",
    model: cut(`  if (records[id].account !== account) {
    setRecord(id, afterOwnerConnects({ record: records[id], account, issuer }));
    uncover(id);
  }
`),
  },
  disconnectEndsPause: {
    config: "address",
    breaks: "refusedStaysOut",
    model: [
      [
        `  if (!records[id]?.account || !memberOf(id) || !step(true)) return;
  setRecord(id, afterDisconnect(records[id]));`,
        `  if (!records[id]?.account || !memberOf(id) || !step(true)) return;
  setRecord(id, undefined);`,
      ],
    ],
  },
  opensWithoutToken: {
    config: "removals",
    breaks: "holdUntilSignIn",
    rules: cut(
      `  if (input.stored?.account !== record.account) return "hold";\n`,
    ),
  },
  signInKeepsOldAccount: {
    config: "issuer",
    breaks: "recordsAreRight",
    model: [
      [
        `  setRecord(id, afterSignIn({ record`,
        `  if (!records[id]?.account)
    setRecord(id, afterSignIn({ record`,
      ],
    ],
  },

  // ---- check ----
  readsDamageAsEmpty: {
    config: "damage",
    breaks: "damageCloses",
    rules: cut(`  if (input.unreadable) return "hold";\n`),
  },
  refusedIgnored: {
    config: "writes",
    breaks: "refusedIsOut",
    rules: cut(`  if (record?.refused) return "refused";\n`),
  },
  offEndsRefusal: {
    config: "switch",
    breaks: "refusedIsOut",
    rules: [
      [
        `  if (record?.refused) return "refused"`,
        `  if (rules.on && record?.refused) return "refused"`,
      ],
    ],
  },
  neverHolds: {
    config: "check",
    breaks: "goneInADay",
    rules: [
      [
        `input.now - record.lastGoodAt >= HOLD_AFTER_MS ? "hold" : "open"`,
        `"open"`,
      ],
    ],
  },
  backupOpens: {
    config: "damage",
    breaks: "heldAfterADay",
    rules: cut(
      `  if (input.stored?.account !== record.account) return "hold";\n`,
    ),
  },
  offKeepsHold: {
    config: "switch",
    breaks: "openWhenGood",
    rules: [
      [
        `  if (!rules.on || !record?.account) return "open";`,
        `  if (!record?.account) return "open";`,
      ],
    ],
  },
  adminOpensRefused: {
    config: "writes",
    breaks: "refusedIsOut",
    rules: cut(` && input.standing === "hold"`),
  },
  adminLinkShut: {
    config: "owners",
    breaks: "adminLinkWorks",
    rules: cut(
      `  if (input.fromAdminSocket && way === "sign-in-link") return true;\n`,
    ),
  },
  startKeepsSessions: {
    config: "ownerWrites",
    breaks: "endedStaysEnded",
    model: [
      [
        `  mem = refused ? { ...disk, sessions: [], link: false } : disk;`,
        `  mem = disk;`,
      ],
    ],
  },
  linksBesideAccount: {
    config: "check",
    breaks: "linksWithoutAccount",
    rules: cut(`  if (record?.account) return false;\n`),
  },
  secondSwitchIgnored: {
    config: "onlyCompany",
    breaks: "linksWithoutAccount",
    rules: [
      [`return !rules.onlyCompany || record?.exempt === true;`, `return true;`],
    ],
  },
  guestsShutOut: {
    config: "onlyCompany",
    breaks: "linksWithoutAccount",
    rules: cut(` || record?.exempt === true`),
  },
  // An owner who takes back a mark that they gave by mistake.
  markForgetsRefusal: {
    config: "onlyCompany",
    breaks: "refusedIsOut",
    rules: FORGETS,
  },
  markForgetsRefusalOfMember: {
    config: "marks",
    breaks: "refusedStaysOut",
    rules: FORGETS,
  },
  markDoesNotCover: {
    config: "onlyCompany",
    breaks: "openWhenGood",
    rules: cut(`  if (record?.exempt) return "open";\n`),
  },
  secondSwitchWaitsForNobody: {
    config: "onlyCompany",
    breaks: "secondSwitchWaits",
    rules: [
      [
        `standing === "open" && !(record?.account || record?.exempt)`,
        `(false as boolean)`,
      ],
    ],
  },
  secondSwitchAsksGuests: {
    config: "onlyCompany",
    breaks: "secondSwitchWaits",
    rules: [[`(record?.account || record?.exempt)`, `record?.account`]],
  },
  signInIgnoresGroups: {
    config: "check",
    breaks: "signInNeedsGroup",
    rules: [
      [
        `  if (!entry.ok)\n    return holder`,
        `  if (false as boolean)\n    return holder`,
      ],
      [
        `&& entry.reason === "not_in_group"\n      ? { do: "refuse", member: who.id }`,
        `\n      ? { do: "refuse", member: who.id }`,
      ],
    ],
  },
  signInRefusesNobody: {
    config: "check",
    breaks: "refusedIsOut",
    rules: [
      [`    return holder && entry.reason`, `    return false && entry.reason`],
    ],
  },
  lateRefusal: {
    config: "check",
    breaks: "openWhenGood",
    rules: cut(`stored.token !== sent.token || `),
  },
  refusalOfOldClient: {
    config: "switch",
    breaks: "openWhenGood",
    rules: cut(
      `  if (sent.clientKey !== rules.clientKey) return { do: "nothing" };\n`,
    ),
  },
  checksWhenOff: {
    config: "switch",
    breaks: "openWhenGood",
    rules: [
      [
        `  if (!rules.on || !record?.account || !stored) return`,
        `  if (!record?.account || !stored) return`,
      ],
    ],
  },
  refusalIgnored: {
    config: "check",
    breaks: "refusedIsOut",
    rules: cut(
      `  if (answer.kind === "refused") return { do: "refuse", dropToken: true };\n`,
    ).map(([from]) => [
      from,
      `  if (answer.kind === "refused") return { do: "cannot-tell" };\n`,
    ]),
  },
  groupsNeverRefuse: {
    config: "check",
    breaks: "refusedIsOut",
    rules: [
      [
        `    : { do: "refuse", dropToken: false };`,
        `    : { do: "cannot-tell" };`,
      ],
    ],
  },
  judgesUnreadGroups: {
    config: "groupRules",
    breaks: "openWhenGood",
    rules: cut(
      `  if (needed && answer.groupsKey !== rules.groupsKey) return { do: "ask-again" };\n`,
    ),
  },
  asksOnlyWhetherRead: {
    config: "groupRules",
    breaks: "openWhenGood",
    rules: [
      [
        `if (needed && answer.groupsKey !== rules.groupsKey)`,
        `if (needed && answer.groupsKey === null)`,
      ],
    ],
  },
  noAnswerRefuses: {
    config: "check",
    breaks: "openWhenGood",
    rules: [
      [
        `"unknown") return { do: "cannot-tell" };`,
        `"unknown") return { do: "refuse", dropToken: false };`,
      ],
    ],
  },
  newTokenLost: {
    config: "check",
    breaks: "refusedForAReason",
    rules: [
      [
        `    stored?.token === sent.token &&`,
        `    stored?.token !== sent.token &&`,
      ],
    ],
  },
  refusedTokenStays: {
    config: "writes",
    breaks: "refusalStays",
    rules: [[`dropToken: true };`, `dropToken: false };`]],
  },
  goodAnswerNotNoted: {
    config: "check",
    breaks: "openWhenGood",
    rules: [[`  return { ...record, lastGoodAt: now };`, `  return record;`]],
  },
  writesWithoutAsking: {
    config: "requests",
    breaks: "nothingMadeWhileClosed",
    model: [
      [
        `  if (mem.sessions.length === 0 || !opens("session")) return;\n`,
        `  if (mem.sessions.length === 0) return;\n`,
      ],
    ],
  },
  sessionsNotEnded: {
    config: "owners",
    breaks: "endedStaysEnded",
    model: [
      [
        `record: afterRefusal(mem.record!), sessions: [], link`,
        `record: afterRefusal(mem.record!), link`,
      ],
    ],
  },

  // ---- groups ----
  ownersGroupLetsIn: {
    config: "groups",
    breaks: "groupsDecide",
    rules: [
      [
        `!allowed.some((group) => groups.includes(group))`,
        `groups.length === 0`,
      ],
    ],
  },
  tooManyIsNone: {
    config: "groups",
    breaks: "groupsDecide",
    rules: [
      [
        `return { ok: false, reason: "too_many_groups" };`,
        `return { ok: false, reason: "not_in_group" };`,
      ],
    ],
  },
  tooManyAlwaysCounts: {
    config: "groups",
    breaks: "groupsDecide",
    rules: [[`if (rules.allowedGroups || rules.ownersGroup)`, `if (rules.on)`]],
  },
  lastOwnerDemoted: {
    config: "lastOwner",
    breaks: "ownersGroupDecides",
    rules: [
      [
        `  if (role === "owner" && !input.otherOpenOwner)`,
        `  if (false as boolean)`,
      ],
    ],
  },
  pausedOwnerCounts: {
    config: "groups",
    breaks: "ownersGroupDecides",
    model: [
      [
        `otherOpenOwner: mayComeIn(other)`,
        `otherOpenOwner: roles[other] === "owner"`,
      ],
    ],
  },
  // Open, but with no session, no account and no mark.
  shutOutOwnerCounts: {
    config: "lastOwner",
    breaks: "ownersGroupDecides",
    rules: [
      [
        `  return !!record?.account && record.issuer === rules.issuer;\n}\n\n// Whether the owners`,
        `  return true;\n}\n\n// Whether the owners`,
      ],
    ],
  },
  signedOutOwnerIsGone: {
    config: "groups",
    breaks: "ownersGroupDecides",
    rules: [
      [
        `  return !!record?.account && record.issuer === rules.issuer;\n}\n\n// Whether the owners`,
        `  return false;\n}\n\n// Whether the owners`,
      ],
    ],
  },
  nobodyIsTold: {
    config: "lastOwner",
    breaks: "keptOwnerIsTold",
    rules: [
      [
        `return { role: "owner", tellOwners: true };`,
        `return { role: "owner", tellOwners: false };`,
      ],
    ],
  },
  claimChangesRole: {
    config: "groups",
    breaks: "noClaimWithoutGroup",
    rules: cut(
      `  if (rules.ownersGroup === null) return { role, tellOwners: false };\n`,
    ),
  },
};
