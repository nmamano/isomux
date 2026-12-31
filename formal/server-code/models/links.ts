// Sign-in links and sessions: the real server/auth.ts on the real member records, and the real check of the accept page that a signed-in
// browser takes no other member's link. The TLA+ original is formal/sign-in/SignInCore.tla, SignInLinks.
import {
  acceptInvite,
  ADMIN_CLI_CREATED_BY,
  evictSessionsForUserId,
  extendInvite,
  INVITE_TTL_MS,
  isSessionHashLive,
  mintInvite,
  peekInvite,
  revokeInvitesForUser,
  revokeSessionByPrefix,
  sessionPrefixOfHash,
} from "../../../server/auth.ts";
import { inviteIdentityConflict } from "../../../server/auth-middleware.ts";
import { credentialHash } from "../../../server/device-pairing.ts";
import {
  claimUser,
  deleteUserById,
  getUserById,
  restoreUserRecord,
} from "../../../server/users.ts";
import { modelClock } from "../stand-ins/clock.ts";

// The configuration.
const MAX_STEPS: number = 5;
const MAX_LINKS: number = 2;
const MAX_SESSIONS: number = 4;
const DELETE: boolean = true;
const REVOKE: boolean = false;
const EXPIRE: boolean = false;
const BROWSERS: number = 2;

type Member = "owner" | "member";
type Kind = "owner" | "self";
type Slot = 0 | 1 | 2;
const records = {
  owner: claimUser("Olga", { role: "owner" }),
  member: claimUser("Max", { role: "member" }),
};
const idOf = (who: Member) => records[who].id;

let steps = 0;
let links: { raw: string; of: Member; kind: Kind }[] = [];
let sessions: { raw: string; of: Member }[] = [];
// Each browser's session cookie, and the sessions that it signed in with and nobody ended.
let browsers: { cookie: string; own: string[] }[] = [];
let expired = false;
// The links and sessions of a member at their delete, while the record is gone and the rest is not ended yet.
let atDelete: Record<Member, string[] | null> = { owner: null, member: null };
// What happened to each link and session.
let spent: string[] = [];
let replaced: string[] = [];
let dead: string[] = [];
let faults = { twice: false, replaced: false, deleted: false, swap: false };

const isLive = (session: { raw: string } | undefined) =>
  session !== undefined && isSessionHashLive(credentialHash(session.raw));
const madeFor = (who: Member) =>
  [...links, ...sessions]
    .filter((item) => item.of === who)
    .map((item) => item.raw);
const forget = (gone: (raw: string) => boolean) => {
  browsers = browsers.map((browser) => ({
    ...browser,
    own: browser.own.filter((raw) => !gone(raw)),
  }));
};
const step = async (allowed: boolean, make: () => Promise<boolean | void>) => {
  if (steps === MAX_STEPS || !allowed) return;
  const before = modelClock.now;
  if ((await make()) !== false) steps = steps + 1;
  else modelClock.now = before; // a refused step leaves nothing behind
};

const mint = async (
  who: Member,
  kind: Kind,
  createdBy: string,
  caller: string | null,
) => {
  modelClock.now = modelClock.now + 1;
  const made = await mintInvite({
    userId: idOf(who),
    kind,
    createdBy,
    ttlMs: INVITE_TTL_MS,
    callerSessionIdHash: caller,
  });
  if (!made.ok) return null;
  replaced = [
    ...replaced,
    ...links
      .filter(
        (link) =>
          link.of === who && link.kind === kind && !replaced.includes(link.raw),
      )
      .map((link) => link.raw),
  ];
  links = [...links, { raw: made.rawToken, of: who, kind }];
  return made.rawToken;
};
const signInWith = async (
  raw: string,
  of: Member,
  browser: number | "none" | "new",
) => {
  const result = await acceptInvite(raw, { userAgent: null });
  if (!result.ok) return false;
  sessions = [...sessions, { raw: result.rawSessionId, of }];
  if (browser === "new")
    browsers = [
      ...browsers,
      { cookie: result.rawSessionId, own: [result.rawSessionId] },
    ];
  else if (browser !== "none")
    browsers = browsers.map((old, index) =>
      index === browser
        ? {
            cookie: result.rawSessionId,
            own: [...old.own, result.rawSessionId],
          }
        : old,
    );
  return true;
};

// The first sign-in of a member, by a link of the office's own command line.
export const firstSignIn = (who: Member) =>
  step(
    !sessions.some((session) => session.of === who) &&
      browsers.length < BROWSERS,
    async () => {
      const raw = await mint(who, "owner", ADMIN_CLI_CREATED_BY, null);
      if (raw === null) return false;
      links = links.slice(0, -1); // used at once: no link that anyone else sees
      return signInWith(raw, who, "new");
    },
  );

export const mintLink = (by: Slot, who: Member, kind: Kind) =>
  step(links.length < MAX_LINKS, async () => {
    const session = sessions[by];
    if (!session || !isLive(session)) return false;
    // server/routes/table: an owner makes a member's link, and each member their own second-device link.
    if (kind === "owner" ? session.of !== "owner" : session.of !== who)
      return false;
    return (
      (await mint(
        who,
        kind,
        records[session.of].name,
        credentialHash(session.raw),
      )) !== null
    );
  });
export const linksExpire = () =>
  step(EXPIRE && !expired && links.length > 0, async () => {
    expired = true;
    modelClock.now = modelClock.now + INVITE_TTL_MS + 1;
  });
export const extend = (which: Slot) =>
  step(
    expired &&
      links[which] !== undefined &&
      sessions.some((session) => session.of === "owner" && isLive(session)),
    async () => (await extendInvite(links[which].raw.slice(0, 8))).ok,
  );

// The search gives a step only values of one kind, so the browsers have names here.
const browserAt = (at: "none" | "new" | "b0" | "b1") =>
  at === "b0" ? 0 : at === "b1" ? 1 : at;
export const accept = (which: Slot, at: "none" | "new" | "b0" | "b1") => {
  const where = browserAt(at);
  return step(
    sessions.length < MAX_SESSIONS &&
      (where !== "new" || browsers.length < BROWSERS),
    async () => {
      const link = links[which];
      if (!link || (typeof where === "number" && !browsers[where]))
        return false;
      const peek = peekInvite(link.raw);
      if (!peek || "error" in peek) return false;
      if (typeof where === "number") {
        const cookie = browsers[where].cookie;
        if (
          inviteIdentityConflict(
            { cookie } as never,
            peek as never,
            null,
            false,
          )
        )
          return false;
      }
      const others =
        typeof where === "number" &&
        browsers[where].own.some((raw) =>
          sessions.some((s) => s.raw === raw && s.of !== link.of),
        );
      if (!(await signInWith(link.raw, link.of, where))) return false;
      faults = {
        twice: faults.twice || spent.includes(link.raw),
        replaced: faults.replaced || replaced.includes(link.raw),
        deleted: faults.deleted || dead.includes(link.raw),
        swap: faults.swap || others,
      };
      spent = [...spent, link.raw];
    },
  );
};

// A member's delete (server/office-users-routes.ts): the record first, then the sessions and the links.
export const deleteMember = (who: Member) =>
  step(
    DELETE &&
      getUserById(idOf(who)) !== undefined &&
      getUserById(idOf(who)) !== null,
    async () => {
      atDelete = { ...atDelete, [who]: madeFor(who) };
      deleteUserById(idOf(who));
      forget((raw) =>
        sessions.some((session) => session.raw === raw && session.of === who),
      );
    },
  );
export const deleteEnds = (who: Member) =>
  step(atDelete[who] !== null, async () => {
    await evictSessionsForUserId(idOf(who));
    await revokeInvitesForUser(records[who]);
    dead = [...dead, ...atDelete[who]!.filter((raw) => !dead.includes(raw))];
    atDelete = { ...atDelete, [who]: null };
  });
export const restoreMember = (who: Member) =>
  step(
    DELETE && atDelete[who] === null && !getUserById(idOf(who)),
    async () => restoreUserRecord(records[who]).ok,
  );

export const revokeMember = (who: Member) =>
  step(REVOKE && madeFor(who).length > 0, async () => {
    await evictSessionsForUserId(idOf(who));
    await revokeInvitesForUser(records[who]);
    forget((raw) =>
      sessions.some((session) => session.raw === raw && session.of === who),
    );
  });
export const revokeSession = (which: Slot) =>
  step(REVOKE && isLive(sessions[which]), async () => {
    await revokeSessionByPrefix(
      sessionPrefixOfHash(credentialHash(sessions[which].raw))!,
    );
    forget((raw) => raw === sessions[which].raw);
  });

export const linkSingleUse = (): boolean => !faults.twice;
export const replacedLinkDead = (): boolean => !faults.replaced;
export const deletedLinksDead = (): boolean => !faults.deleted;
export const noSessionSwap = (): boolean => !faults.swap;
export const deletedSessionsDead = (): boolean =>
  sessions.every((session) => !dead.includes(session.raw) || !isLive(session));
