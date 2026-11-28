// Member sign-in email and mail settings handlers (task 3be8a01f): opIds
// memberEmail.{get,set,remove}, mailSettings.{get,set,remove,test} and
// emailSignIn.{get,set}.
// Human-only (invite:manage), checked by the route table: no agent, app or
// API token reaches them.
//
// An email set for a member who signed in before is confirmed by a link
// mailed to it, opened in a browser signed in as the member. A member who
// never signed in gets no mail: part 3's sign-in wall matches the address.

import { fail, noContent, ok, type RouteHandler } from "../executor.ts";
import type {
  EmailSignInWire,
  MailSettingsReq,
  MailTestRes,
  MemberEmailRes,
  MemberEmailSetRes,
} from "../../../shared/contract-shapes.ts";
import type { UserRecord } from "../../../shared/types.ts";
import { normalizeEmail } from "../../../shared/member-email.ts";
import {
  buildPublicOrigin,
  INVITE_TTL_MS,
  mintInvite,
  revokeInvitesOfKinds,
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
  return {
    enabled: loadEmailSignIn().enabled,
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

  // A confirm link to the member's current address, mailed. The mint
  // replaces the member's earlier confirm link. Nothing is minted or mailed
  // (mailed: false) when `email` is no longer the member's address: a later
  // save moved it, and a mint now would replace the confirm link of the
  // current address.
  async function mailConfirm(
    member: UserRecord,
    email: string,
    createdBy: string | null,
  ): Promise<{ ok: true; mailed: boolean } | { ok: false; error: string }> {
    if (getMemberEmail(member.id)?.email !== email)
      return { ok: true, mailed: false };
    const minted = await mintInvite({
      userId: member.id,
      kind: "confirm",
      createdBy,
      ttlMs: INVITE_TTL_MS,
      addressHash: addressHash(email),
    });
    if (!minted.ok) return { ok: false, error: minted.error };
    deps.invitesChanged();
    const sent = await sendMail("confirm", email, {
      memberName: member.name,
      officeName: officeName(),
      address: email,
      link: `${buildPublicOrigin().origin}/i/${minted.rawToken}`,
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
      const saved = setMemberEmail(member.id, email);
      if (!saved.ok)
        return fail(409, "email_taken", "Another member has this email.");
      if (saved.changed) {
        if ((await revokeInvitesOfKinds(member.id, ["confirm", "email"])) > 0)
          deps.invitesChanged();
        await mailNotice(member, saved.previous);
      }
      if (!signedInBefore)
        return ok({
          ...emailRes(saved.current),
          mailed: "none",
        } satisfies MemberEmailSetRes);
      const sent = await mailConfirm(member, email, callerName(ctx));
      if (!sent.ok) return fail(502, "mail_failed", sent.error);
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

    "memberEmail.remove": async (ctx) => {
      const member = subject(ctx);
      if (!member) return fail(404, "not_found");
      const previous = removeMemberEmail(member.id);
      if ((await revokeInvitesOfKinds(member.id, ["confirm", "email"])) > 0)
        deps.invitesChanged();
      await mailNotice(member, previous);
      return noContent();
    },

    "mailSettings.get": () =>
      ok(toMailSettingsWire(loadMailSettings(), mailLastError())),

    "mailSettings.set": (ctx) => {
      if (!isObject(ctx.body)) return fail(422, "invalid_request");
      const saved = saveMailSettings(ctx.body as unknown as MailSettingsReq);
      if (!saved.ok) return fail(422, saved.code, saved.message);
      return ok(toMailSettingsWire(saved.settings, mailLastError()));
    },

    "mailSettings.remove": () => {
      clearMailSettings();
      return noContent();
    },

    // The office switch (part 3). A turn-on is refused, and nothing saved,
    // while one of its preconditions is missing; a turn-off always works.
    "emailSignIn.get": (ctx) => ok(emailSignInWire(ctx.identity.userId)),

    "emailSignIn.set": (ctx) => {
      const enabled = isObject(ctx.body) ? ctx.body.enabled : undefined;
      if (typeof enabled !== "boolean") return fail(422, "invalid_request");
      if (enabled) {
        const blocker = ctx.identity.userId
          ? emailSignInBlockers(ctx.identity.userId)[0]
          : "own_email_unconfirmed";
        if (blocker) return fail(409, blocker, BLOCKER_MESSAGES[blocker]);
      }
      saveEmailSignIn(enabled);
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
        const sent = await mailConfirm(me, mine.email, me.name);
        if (!sent.ok) return fail(502, "mail_failed", sent.error);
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
