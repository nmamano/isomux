// Member sign-in email and mail settings handlers (task 3be8a01f): opIds
// memberEmail.{get,set,remove,sendSignInLink}, mailSettings.{get,set,remove,
// test}, emailSignIn.{get,set} and unknownEmailCards.get.
// Human-only (invite:manage), checked by the route table: no agent, app or
// API token reaches them.
//
// An email set for a member who signed in before is confirmed by a link
// mailed to it. Opened in a signed-out browser, the link also signs in as the
// member. A member who never signed in gets no mail: part 3's sign-in wall
// matches the address.

import { fail, noContent, ok, type RouteHandler } from "../executor.ts";
import type {
  EmailSignInWire,
  MailSettingsReq,
  MailTestRes,
  MemberEmailRes,
  MemberEmailSetRes,
  MemberSignInLinkRes,
  UnknownEmailCardRes,
} from "../../../shared/contract-shapes.ts";
import type { UserRecord } from "../../../shared/types.ts";
import { normalizeEmail } from "../../../shared/member-email.ts";
import {
  buildPublicOrigin,
  callerLive,
  INVITE_TTL_MS,
  mintInvite,
  revokeAddressBoundInvites,
  revokeInviteByPrefix,
} from "../../auth.ts";
import { getUserById } from "../../users.ts";
import {
  addressHash,
  findMemberByEmail,
  getMemberEmail,
  removeMemberEmail,
  setMemberEmail,
  type MemberEmail,
} from "../../mail/member-emails.ts";
import {
  clearMailSettings,
  loadMailSettings,
  saveMailSettings,
  toMailSettingsWire,
} from "../../mail/mail-settings.ts";
import { mailLastError, sendMail } from "../../mail/mail-send.ts";
import { unknownEmailCardAddress } from "../../mail/unknown-email.ts";
import {
  emailSignInBlockers,
  emailSignInLive,
  loadEmailSignIn,
  saveEmailSignIn,
  type EmailSignInBlocker,
} from "../../mail/email-sign-in-settings.ts";

export interface MemberEmailDeps {
  userIdForUsername(username: string): string | null;
  officeName(): string | null;
  // The owners' invites lists changed (a confirm link minted or revoked).
  invitesChanged(): void;
  // Part 4: the card key of the open unknown-email card `askId` when it is
  // for `userId`, else null.
  unknownEmailCardKeyFor(askId: string, userId: string): string | null;
  // Part 6: this is a Hosted office, which may use the mail relay.
  hosted(): boolean;
}

type Ctx = Parameters<RouteHandler>[0];

const FALLBACK_OFFICE_NAME = "Isomux";

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

const BLOCKER_MESSAGES: Record<EmailSignInBlocker, string> = {
  mail_not_set_up: "Set up mail first.",
  public_url_needed: "Turn on external access with a Public URL first.",
  own_email_unconfirmed: "Confirm your own sign-in email first.",
};

function emailSignInWire(userId: string | null): EmailSignInWire {
  const stored = loadEmailSignIn();
  return {
    enabled: stored.enabled,
    notifyUnknown: stored.notifyUnknown,
    live: emailSignInLive(),
    blockers: userId ? emailSignInBlockers(userId) : ["own_email_unconfirmed"],
  };
}

function emailRes(e: MemberEmail | null): MemberEmailRes {
  return { email: e?.email ?? null, confirmed: !!e && e.confirmedAt !== null };
}

export function memberEmailHandlers(
  deps: MemberEmailDeps,
): Record<string, RouteHandler> {
  const officeName = () => deps.officeName() || FALLBACK_OFFICE_NAME;

  function subject(ctx: Ctx): UserRecord | null {
    const userId = deps.userIdForUsername(ctx.params.username ?? "");
    return userId ? (getUserById(userId) ?? null) : null;
  }

  function callerName(ctx: Ctx): string | null {
    return ctx.identity.userId
      ? (getUserById(ctx.identity.userId)?.name ?? null)
      : null;
  }

  // The caller's cookie session, for a mint that checks it is still live.
  const callerSession = (ctx: Ctx): string | null =>
    ctx.callerSessionIdHash ?? null;
  // A mint refused because the caller's session ended while the request ran
  // (an admin revoke, a member delete): the answer of a request with no
  // session.
  const signedOut = () => fail(401, "unauthenticated", "unauthenticated");

  // A confirm link to the member's current address, mailed. The mint
  // replaces the member's earlier confirm link. Nothing is minted or mailed
  // (mailed: false) when `email` is no longer the member's address: a later
  // save moved it, and a mint now would replace the confirm link of the
  // current address.
  async function mailConfirm(
    member: UserRecord,
    email: string,
    createdBy: string | null,
    callerSessionIdHash: string | null,
  ): Promise<
    | { ok: true; mailed: boolean }
    | { ok: false; error: string; signedOut?: true }
  > {
    if (getMemberEmail(member.id)?.email !== email)
      return { ok: true, mailed: false };
    const minted = await mintInvite({
      userId: member.id,
      kind: "confirm",
      createdBy,
      ttlMs: INVITE_TTL_MS,
      addressHash: addressHash(email),
      callerSessionIdHash,
    });
    if (!minted.ok)
      return minted.code === "CALLER_SIGNED_OUT"
        ? { ok: false, error: minted.error, signedOut: true }
        : { ok: false, error: minted.error };
    deps.invitesChanged();
    const sent = await sendMail("confirm", email, {
      memberName: member.name,
      officeName: officeName(),
      address: email,
      token: minted.rawToken,
      language: member.language,
    });
    return sent.ok ? { ok: true, mailed: true } : sent;
  }

  // Best effort: the change already happened, so a failed notice is only
  // recorded as the last mail error.
  async function mailNotice(
    member: UserRecord,
    previous: MemberEmail | null,
  ): Promise<void> {
    if (!previous || previous.confirmedAt === null || !loadMailSettings())
      return;
    await sendMail("notice", previous.email, {
      memberName: member.name,
      officeName: officeName(),
      language: member.language,
    });
  }

  // Why a confirm link cannot go out now, or null.
  function confirmRefusal(): ReturnType<typeof fail> | null {
    if (!loadMailSettings())
      return fail(409, "mail_not_set_up", "Set up mail first.");
    if (buildPublicOrigin().source !== "config")
      return fail(
        409,
        "public_url_needed",
        "Turn on external access with a Public URL first.",
      );
    return null;
  }

  return {
    "memberEmail.get": (ctx) => {
      const member = subject(ctx);
      if (!member) return fail(404, "not_found");
      return ok(emailRes(getMemberEmail(member.id)));
    },

    "memberEmail.set": async (ctx) => {
      const member = subject(ctx);
      if (!member) return fail(404, "not_found");
      const raw = isObject(ctx.body) ? ctx.body.email : undefined;
      const email = typeof raw === "string" ? normalizeEmail(raw) : null;
      if (!email) return fail(422, "invalid_email", "Enter one email address.");
      const current = getMemberEmail(member.id);
      if (current?.email === email && current.confirmedAt !== null)
        return ok({
          ...emailRes(current),
          mailed: "none",
        } satisfies MemberEmailSetRes);
      const holder = findMemberByEmail(email);
      if (holder !== null && holder !== member.id)
        return fail(409, "email_taken", "Another member has this email.");
      const signedInBefore = !member.pendingSignIn;
      if (signedInBefore) {
        const refusal = confirmRefusal();
        if (refusal) return refusal;
      }
      // The caller's session can end while the request runs (an admin
      // revoke): its address must not land after the revoke removed one. No
      // await between this check and the write.
      if (!callerLive(ctx.identity.userId, callerSession(ctx)))
        return signedOut();
      const saved = setMemberEmail(member.id, email);
      if (!saved.ok)
        return fail(409, "email_taken", "Another member has this email.");
      if (saved.changed) {
        if ((await revokeAddressBoundInvites(member.id)) > 0)
          deps.invitesChanged();
        await mailNotice(member, saved.previous);
      }
      if (!signedInBefore)
        return ok({
          ...emailRes(saved.current),
          mailed: "none",
        } satisfies MemberEmailSetRes);
      const sent = await mailConfirm(
        member,
        email,
        callerName(ctx),
        callerSession(ctx),
      );
      if (!sent.ok)
        return sent.signedOut
          ? signedOut()
          : fail(502, "mail_failed", sent.error);
      // A later save moved the address: answer with what is saved now.
      if (!sent.mailed)
        return ok({
          ...emailRes(getMemberEmail(member.id)),
          mailed: "none",
        } satisfies MemberEmailSetRes);
      return ok({
        ...emailRes(saved.current),
        mailed: "confirm",
      } satisfies MemberEmailSetRes);
    },

    // Part 4: an owner mails a member who never signed in a sign-in link
    // (kind owner, 3 days) to the member's address; the row carries the
    // address hash, so it confirms the address on the first accept and dies
    // on an address change. Refused (409) when the member has no email or
    // signed in before, or when mail or the Public URL is missing; 502 when
    // the send fails.
    "memberEmail.sendSignInLink": async (ctx) => {
      const member = subject(ctx);
      if (!member) return fail(404, "not_found");
      if (!member.pendingSignIn)
        return fail(
          409,
          "already_signed_in",
          "This member has signed in before.",
        );
      const mine = getMemberEmail(member.id);
      if (!mine) return fail(409, "no_email", "Set the member's email first.");
      const refusal = confirmRefusal();
      if (refusal) return refusal;
      const minted = await mintInvite({
        userId: member.id,
        kind: "owner",
        createdBy: callerName(ctx),
        ttlMs: INVITE_TTL_MS,
        addressHash: addressHash(mine.email),
        callerSessionIdHash: callerSession(ctx),
      });
      if (!minted.ok)
        return minted.code === "CALLER_SIGNED_OUT"
          ? signedOut()
          : fail(409, minted.error);
      deps.invitesChanged();
      const sent = await sendMail("invite", mine.email, {
        memberName: member.name,
        officeName: officeName(),
        token: minted.rawToken,
        language: member.language,
      });
      if (!sent.ok) {
        // Nobody got the link: take it back, so the member's "Create sign-in
        // link" button shows again (it hides while an owner link is out).
        if ((await revokeInviteByPrefix(minted.invite.tokenPrefix)) === "ok")
          deps.invitesChanged();
        return fail(502, "mail_failed", sent.error);
      }
      return ok({ sentTo: mine.email } satisfies MemberSignInLinkRes);
    },

    // Part 4: an unknown-email card's address, for an owner it is for; 404
    // for any other ask or caller, and once the card closed.
    "unknownEmailCards.get": (ctx) => {
      const userId = ctx.identity.userId;
      const cardKey = userId
        ? deps.unknownEmailCardKeyFor(ctx.params.askId ?? "", userId)
        : null;
      const address = cardKey ? unknownEmailCardAddress(cardKey) : null;
      if (!address) return fail(404, "not_found");
      return ok({ address } satisfies UnknownEmailCardRes);
    },

    "memberEmail.remove": async (ctx) => {
      const member = subject(ctx);
      if (!member) return fail(404, "not_found");
      const previous = removeMemberEmail(member.id);
      if ((await revokeAddressBoundInvites(member.id)) > 0)
        deps.invitesChanged();
      await mailNotice(member, previous);
      return noContent();
    },

    "mailSettings.get": () =>
      ok(
        toMailSettingsWire(loadMailSettings(), mailLastError(), deps.hosted()),
      ),

    "mailSettings.set": (ctx) => {
      if (!isObject(ctx.body)) return fail(422, "invalid_request");
      const hosted = deps.hosted();
      const saved = saveMailSettings(ctx.body as unknown as MailSettingsReq, {
        hosted,
      });
      if (!saved.ok) return fail(422, saved.code, saved.message);
      return ok(toMailSettingsWire(saved.settings, mailLastError(), hosted));
    },

    "mailSettings.remove": () => {
      clearMailSettings();
      return noContent();
    },

    // The office switch (part 3). A turn-on is refused, and nothing saved,
    // while one of its preconditions is missing; a turn-off always works.
    "emailSignIn.get": (ctx) => ok(emailSignInWire(ctx.identity.userId)),

    // Each field is optional; a field left out keeps its stored value.
    // Owners hear about unknown emails (notifyUnknown, part 4) needs no
    // precondition.
    "emailSignIn.set": (ctx) => {
      const body = isObject(ctx.body) ? ctx.body : {};
      const { enabled, notifyUnknown } = body;
      if (
        (enabled !== undefined && typeof enabled !== "boolean") ||
        (notifyUnknown !== undefined && typeof notifyUnknown !== "boolean") ||
        (enabled === undefined && notifyUnknown === undefined)
      )
        return fail(422, "invalid_request");
      if (enabled === true) {
        const blocker = ctx.identity.userId
          ? emailSignInBlockers(ctx.identity.userId)[0]
          : "own_email_unconfirmed";
        if (blocker) return fail(409, blocker, BLOCKER_MESSAGES[blocker]);
      }
      saveEmailSignIn({
        ...(enabled !== undefined ? { enabled } : {}),
        ...(notifyUnknown !== undefined ? { notifyUnknown } : {}),
      });
      return ok(emailSignInWire(ctx.identity.userId));
    },

    "mailSettings.test": async (ctx) => {
      const me = ctx.identity.userId
        ? (getUserById(ctx.identity.userId) ?? null)
        : null;
      if (!me) return fail(404, "not_found");
      const mine = getMemberEmail(me.id);
      if (!mine) return fail(409, "no_email", "Set your own email first.");
      if (!loadMailSettings())
        return fail(409, "mail_not_set_up", "Set up mail first.");
      if (mine.confirmedAt === null) {
        const refusal = confirmRefusal();
        if (refusal) return refusal;
        const sent = await mailConfirm(
          me,
          mine.email,
          me.name,
          callerSession(ctx),
        );
        if (!sent.ok)
          return sent.signedOut
            ? signedOut()
            : fail(502, "mail_failed", sent.error);
        if (!sent.mailed)
          return fail(409, "email_changed", "Your email changed. Try again.");
        return ok({ sentTo: mine.email, confirm: true } satisfies MailTestRes);
      }
      const sent = await sendMail("test", mine.email, {
        memberName: me.name,
        officeName: officeName(),
        language: me.language,
      });
      if (!sent.ok) return fail(502, "mail_failed", sent.error);
      return ok({ sentTo: mine.email, confirm: false } satisfies MailTestRes);
    },
  };
}
