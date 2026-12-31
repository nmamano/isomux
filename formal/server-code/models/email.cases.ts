import type { Cases } from "../cases.ts";

export default {
  uses: ["email"],
  byHand: ["server/auth-middleware.ts"],
  clean: {
    mail: { MAX_STEPS: 5, ADDRESSES: "a1", RESTART: true },
    change: { MAX_STEPS: 6, MAX_BROWSERS: 1, MAX_SESSIONS: 1 },
    owner: {
      MAX_STEPS: 4,
      MAX_SESSIONS: 3,
      ADDRESSES: "a1",
      OWNER_LINKS: true,
    },
    ownerOneLink: {
      MAX_STEPS: 5,
      MAX_LINKS: 1,
      ADDRESSES: "a1",
      OWNER_LINKS: true,
    },
    confirm: {
      MAX_STEPS: 4,
      MAX_LINKS: 3,
      MAX_SESSIONS: 3,
      OLGA_HAS_EMAIL: true,
    },
  },
  bugs: {
    acceptKeepsRow: {
      in: "owner",
      breaks: "linkSingleUse",
      edits: {
        "server/auth/accept.ts": [
          [
            `  invite.consumed = true;
  invite.consumedAt = now;
  try {
    persistInvites();`,
            `  invite.consumed = invite.kind === "email";
  invite.consumedAt = now;
  try {
    persistInvites();`,
          ],
        ],
      },
    },
    changeKeepsRows: {
      in: "change",
      breaks: "addressChangeKillsLinks",
      edits: {
        "server/auth/invites.ts": [
          [
            "v.userId === userId && v.addressHash) keys.push(k);",
            'v.userId === userId && v.addressHash === "") keys.push(k);',
          ],
        ],
      },
    },
    setEmailKeepsConfirmed: {
      in: "confirm",
      breaks: "emailLinkMatchable",
      edits: {
        "server/mail/member-emails.ts": [
          [
            "{ email, confirmedAt: null, setAt: Date.now() }",
            "{ email, confirmedAt: previous?.confirmedAt ?? null, setAt: Date.now() }",
          ],
        ],
        model: [
          ["const MAX_STEPS: number = 4;", "const MAX_STEPS: number = 7;"],
          [
            "const MAX_BROWSERS: number = 2;",
            "const MAX_BROWSERS: number = 1;",
          ],
          [
            "const MAX_SESSIONS: number = 3;",
            "const MAX_SESSIONS: number = 2;",
          ],
          ['(who === "max" || OLGA_HAS_EMAIL)', 'who === "olga"'],
        ],
      },
    },
    noConflictCheck: {
      in: "owner",
      breaks: "noSessionSwap",
      edits: {
        "server/auth-middleware.ts": [
          [
            `  if (!session) return null;
  if (invite.newUser)`,
            `  if (!session || session.userId) return null;
  if (invite.newUser)`,
          ],
        ],
      },
    },
    confirmMakesSession: {
      in: "confirm",
      breaks: "confirmOnlyInSignedIn",
      edits: {
        model: [
          [
            'if (!("error" in peek) && peek.confirm && was !== "") {',
            'if (!("error" in peek) && peek.confirm && steps < 0 && was !== "") {',
          ],
        ],
      },
    },
    codeIgnoresPending: {
      in: "mail",
      breaks: "codeInAskingBrowser",
      edits: {
        "server/auth/accept.ts": [
          [
            "      if (safeHashEq(b.pendingHash, pendingHash)) {",
            "      if (pendingHash && safeHashEq(b.codeHash, codeHash)) {",
          ],
        ],
      },
    },
  },
  reached: {
    codeFirst: { in: "mail", when: '!(seen.code !== "first")' },
    restarted: { in: "mail", when: "boots === 1 && links.length === 1" },
    acceptNew: {
      in: "owner",
      when: 'accepted.length > 0 && browsers.length === 2 && browsers[1].of === "max"',
    },
    confirmOnly: { in: "confirm", when: "seen.confirmOnly" },
    confirmSignedOut: { in: "confirm", when: "seen.confirmBrowser" },
    revoked: {
      in: "confirm",
      when: "sessions.some((session) => !isLive(session.raw))",
    },
  },
} satisfies Cases;
