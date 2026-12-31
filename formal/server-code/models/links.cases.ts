import type { Cases } from "../cases.ts";

export default {
  uses: ["signin"],
  byHand: ["server/office-users-routes.ts"],
  clean: {
    links: { DELETE: false, REVOKE: true },
    delete: { MAX_STEPS: 6, MAX_LINKS: 1 },
    expire: { MAX_STEPS: 6, BROWSERS: 1, DELETE: false, EXPIRE: true },
  },
  bugs: {
    acceptKeepsRow: {
      in: "links",
      breaks: "linkSingleUse",
      edits: {
        "server/auth/accept.ts": [
          [
            `  invite.consumed = true;
  invite.consumedAt = now;
  try {
    persistInvites();`,
            `  invite.consumedAt = now;
  try {
    persistInvites();`,
          ],
        ],
      },
    },
    mintKeepsOlder: {
      in: "links",
      breaks: "replacedLinkDead",
      edits: {
        "server/auth/invites.ts": [
          [
            `      if (inviteBelongsTo(v, user)) prior.push(k);
    }
    const { raw, hash, prefix } = randomToken();
    const invite: StoredInvite = {
      tokenHash: hash,
      tokenPrefix: prefix,
      kind: opts.kind,`,
            `      if (inviteBelongsTo(v, user) && opts.ttlMs === 0) prior.push(k);
    }
    const { raw, hash, prefix } = randomToken();
    const invite: StoredInvite = {
      tokenHash: hash,
      tokenPrefix: prefix,
      kind: opts.kind,`,
          ],
        ],
      },
    },
    evictKeepsSessions: {
      in: "delete",
      breaks: "deletedSessionsDead",
      edits: {
        "server/auth/sessions.ts": [
          [
            `  for (const hash of hashes) sessions!.delete(hash);
`,
            "",
          ],
        ],
      },
    },
    evictKeepsLinks: {
      in: "delete",
      breaks: "deletedLinksDead",
      edits: {
        "server/auth/invites.ts": [
          [
            "    if (goes) removed.push([k, v]);",
            '    if (goes && v.kind !== "owner") removed.push([k, v]);',
          ],
        ],
      },
    },
    noConflictCheck: {
      in: "links",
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
  },
  reached: {
    acceptNew: {
      in: "links",
      when: "spent.length > 0 && browsers.length === 2 && sessions.length === 2",
    },
    acceptSame: {
      in: "links",
      when: "browsers.some((browser) => browser.own.length === 2)",
    },
    replacedLink: {
      in: "links",
      when: "!(replaced.length < 1 || links.length < 2)",
    },
    restoredAfterLink: {
      in: "delete",
      when: 'dead.length > 1 && getUserById(idOf("member"))',
    },
    extended: { in: "expire", when: "expired && spent.length > 0" },
  },
} satisfies Cases;
