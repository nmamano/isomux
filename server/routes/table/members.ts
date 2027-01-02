// Members: their records, invites, sessions, API tokens and personal settings.

import { INBOX_PLAIN_TEXT_PARAMS } from "../../../shared/plain-text-form.ts";
import type {
  MemberSessionWire,
  MemberSignInLinkWire,
  PinnedReq,
  PinnedRes,
  PreferencesReq,
  ApiTokenCreateReq,
  ApiTokenCreateRes,
  ApiTokenListRes,
  ApiTokenInboxDrainReq,
  ApiTokenInboxDrainRes,
  ApiTokenInboxListRes,
  ApiTokenInboxSendReq,
  ApiTokenInboxSendRes,
  RecoveryMintReq,
  UserCreateReq,
  UserUpdateReq,
  SetAccessReq,
  PagerSettingsReq,
  MemberVoiceReq,
  MemberVoiceRes,
  OfficeVoiceReq,
  OfficeVoiceRes,
  MemberRecordingWordsRes,
  PagerSettingsRes,
  PagerTestRes,
  CompanyAccountConfirmReq,
  CompanyAccountRes,
  CompanySignInStartRes,
  MemberEmailRes,
  MemberEmailReq,
  MemberEmailSetRes,
  MemberSignInLinkRes,
  UnknownEmailCardRes,
  PushDevice,
  PushDeviceReq,
  PushPhoneReq,
  PushDevicesRes,
  PushTestRes,
  InviteMintReq,
  InstructionsReq,
  InstructionsRes,
  UserSelfWire,
  UserProfileWire,
  MemberOsUserRunReq,
  MemberOsUserRunRes,
  MemberOsUserWire,
  UserAdminWire,
  RemovedMemberListRes,
  SignOutReq,
  MemberRestoreReq,
  MemberRestoreRes,
} from "../../../shared/contract-shapes.ts";
import { resourceTargets, createdResource, selectedTargets } from "../audit.ts";
import type { SessionWire, InviteWire } from "../../../shared/types.ts";
import type {
  VoiceSpeakReq,
  VoiceStatusRes,
  VoiceTranscribeRes,
} from "../../../shared/voice.ts";
import {
  type RouteDef,
  defineRoute,
  cap,
  authn,
  member,
  type NoContent,
} from "../route-def.ts";

type VoiceTranscribeForm = {
  audio: File;
  provider?: string;
  language?: string;
  keywords?: string;
};

export const MEMBER_ROUTES: readonly RouteDef[] = [
  // Settings that follow a member across devices (reply language, voice).
  // Sibling of the view.* surface rather than a field on users.update,
  // because users.update is selfOrOwner and the language is deliberately NOT
  // something an owner sets for a member (see routes/handlers/users.ts); the
  // voice part also has memberVoice.update, which an owner reaches. user:self
  // keeps agents out: no agent arm of server/policy/rules/capability.cedar
  // holds it.
  defineRoute<PreferencesReq, NoContent>({
    opId: "prefs.update",
    tokenArea: "always",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "PATCH",
    path: "/api/me/preferences",
    auth: member(cap("user:self", "authenticated")),
    // SCOPED events only, like users.setAccess: neither preference appears in
    // UserPublicWire, so a public user_updated / users_list would carry no
    // observable change and would only broadcast the TIMING of a private edit.
    // Owners get the full record on the admin channel, the subject on its own.
    emits: ["user_admin_updated", "user_self_updated"],
  }),

  // Voice input and read aloud through OpenAI (task 4481e64b). Each call
  // spends the caller's user's voice key (server/voice-key.ts): a member's
  // own, an agent's manager's. The status names only where the key comes
  // from, never a value.
  defineRoute<void, VoiceStatusRes>({
    opId: "voice.status",
    method: "GET",
    path: "/api/voice",
    auth: cap("voice:use", "operationalAuthenticated"),
    tokenArea: { area: "voice", level: "read" },
    emits: [],
  }),
  defineRoute<VoiceTranscribeForm, VoiceTranscribeRes>({
    opId: "voice.transcribe",
    audit: {
      owner: "none",
      reason: "Turns audio into text without changing state.",
    },
    method: "POST",
    path: "/api/voice/transcribe",
    auth: cap("voice:use", "operationalAuthenticated"),
    tokenArea: { area: "voice", level: "write" },
    emits: [],
  }),
  defineRoute<VoiceSpeakReq, unknown>({
    opId: "voice.speak",
    audit: {
      owner: "none",
      reason: "Turns text into audio without changing state.",
    },
    method: "POST",
    path: "/api/voice/speak",
    auth: cap("voice:use", "operationalAuthenticated"),
    tokenArea: { area: "voice", level: "write" },
    emits: [],
  }),

  // A member's voice choices on their path (task 7a3b4114): the secrets gate,
  // so the member or an office owner (their API token, their privileged
  // agent) reads and sets them. The key line is the SUBJECT's, never a value.
  defineRoute<void, MemberVoiceRes>({
    opId: "memberVoice.get",
    method: "GET",
    path: "/api/users/:username/voice",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "voice", level: "read" },
    emits: [],
  }),
  // A member's recording mode word list (task 6e08239a), for the OCR check
  // of a demo video: the same gate as memberVoice.get.
  defineRoute<void, MemberRecordingWordsRes>({
    opId: "memberRecordingWords.get",
    method: "GET",
    path: "/api/users/:username/recording-words",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  defineRoute<MemberVoiceReq, NoContent>({
    opId: "memberVoice.update",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/users/:username/voice",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "voice", level: "write" },
    // The same scoped pair as prefs.update: the subject's tabs get their
    // record, owners the admin copy.
    emits: ["user_admin_updated", "user_self_updated"],
  }),
  // The office's voice default (task d1333d7b), for the members who have not
  // picked for themselves. Members read it, as the office variables' names;
  // an owner, their API token or privileged agent changes it. The executor's
  // audit row names the office. No events: the seam sends session_context
  // again, as after an office variable.
  defineRoute<void, OfficeVoiceRes>({
    opId: "officeVoice.get",
    method: "GET",
    path: "/api/office/voice",
    auth: cap("integration:manage", "integrationOfficeReader"),
    tokenArea: { area: "voice", level: "read" },
    emits: [],
  }),
  defineRoute<OfficeVoiceReq, NoContent>({
    opId: "officeVoice.update",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "PATCH",
    path: "/api/office/voice",
    auth: cap("integration:manage", "integrationOfficeOwner"),
    tokenArea: { area: "voice", level: "write" },
    emits: [],
  }),
  // Where the member's pages go (a Discord webhook). The secrets gate (task
  // 7a3b4114): the member or an office owner, by cookie, API token or
  // privileged agent. The URL is a credential: the responses carry only its
  // masked form, as the secrets routes carry no value.
  defineRoute<void, PagerSettingsRes>({
    opId: "pagerSettings.get",
    method: "GET",
    path: "/api/users/:username/pager-settings",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "pager", level: "read" },
    emits: [],
  }),
  defineRoute<PagerSettingsReq, PagerSettingsRes>({
    opId: "pagerSettings.update",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/users/:username/pager-settings",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    // A save re-arms the member's open pages. A paged ask's delivery records
    // reach no client, so nothing emits.
    // What rings is the member's own phone, as pushDevices below. The Discord
    // fields send office content to another service, so they need write.
    tokenArea: {
      area: "pager",
      level: "write",
      sessionLevel: "read",
      sessionFields: [
        "pagesRing",
        "repeatMinutes",
        "askRings",
        "messageRings",
        "answerRings",
      ] satisfies (keyof PagerSettingsReq)[],
    },
    emits: [],
  }),
  defineRoute<void, PagerTestRes>({
    opId: "pagerSettings.test",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/pager-settings/test",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "pager", level: "write" },
    emits: [],
  }),

  // A member's sign-in email (task 3be8a01f). invite:manage, as minting a
  // sign-in link: browser sessions only, so no agent, app or API token can
  // point a member's sign-in at an address it reads. The member reads their
  // own; only an office owner sets or removes one.
  defineRoute<void, MemberEmailRes>({
    opId: "memberEmail.get",
    method: "GET",
    path: "/api/users/:username/email",
    auth: cap("invite:manage", "selfOrOwner"),
    // A member with a pack still reads their own address.
    tokenArea: "always",
    emits: [],
  }),
  defineRoute<MemberEmailReq, MemberEmailSetRes>({
    opId: "memberEmail.set",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/users/:username/email",
    auth: cap("invite:manage", "officeOwner"),
    emits: ["invites_list"],
  }),
  // Part 4: mail a member who never signed in the office address, where they
  // sign in with their email and a code (Email sign-in steps on the member's
  // Sign-in part, tasks 64653ac7, c87cb819). invite:manage, as minting a
  // sign-in link.
  defineRoute<void, MemberSignInLinkRes>({
    opId: "memberEmail.sendSignInLink",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/email/sign-in-link",
    auth: cap("invite:manage", "officeOwner"),
    emits: ["invites_list"],
  }),
  // Part 4: the address of an unknown-email card, for an owner the card is
  // for. invite:manage: no agent, app or API token reads it, and no ask wire
  // carries it.
  defineRoute<void, UnknownEmailCardRes>({
    opId: "unknownEmailCards.get",
    method: "GET",
    path: "/api/unknown-email-cards/:askId",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  // A member's company account (task ab6183d8). Only the member connects
  // one, in their own browser; an office owner disconnects any.
  defineRoute<void, CompanyAccountRes>({
    opId: "companyAccount.get",
    method: "GET",
    path: "/api/users/:username/company-account",
    auth: cap("invite:manage", "selfOrOwner"),
    tokenArea: "always",
    emits: [],
  }),
  defineRoute<void, CompanySignInStartRes>({
    opId: "companyAccount.connect",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/company-account/connect",
    auth: cap("invite:manage", "selfOrOwner"),
    tokenArea: "always",
    emits: [],
  }),
  // The click on "Connect this account", also after a passed test.
  defineRoute<CompanyAccountConfirmReq, NoContent>({
    opId: "companyAccount.confirm",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/company-account/confirm",
    auth: cap("invite:manage", "selfOrOwner"),
    tokenArea: "always",
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "companyAccount.remove",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/users/:username/company-account",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  // The mark "Signs in without a company account", given and taken away.
  defineRoute<void, NoContent>({
    opId: "companyAccount.mark",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/users/:username/company-account/mark",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "companyAccount.unmark",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/users/:username/company-account/mark",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "memberEmail.remove",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/users/:username/email",
    auth: cap("invite:manage", "officeOwner"),
    emits: ["invites_list"],
  }),

  // The devices where the member turned on notifications for their pages
  // (Web Push). Same self-only gate as pagerSettings: an endpoint is where
  // the server sends, so no agent scope reaches these routes.
  // sessionLevel: a permission pack says what a member may do in the office, and
  // their own phone is not part of it.
  defineRoute<void, PushDevicesRes>({
    opId: "pushDevices.list",
    method: "GET",
    path: "/api/users/:username/push-devices",
    auth: member(cap("user:env", "selfUserOrApi")),
    tokenArea: { area: "pager", level: "read" },
    emits: [],
  }),
  defineRoute<PushDeviceReq, PushDevice>({
    opId: "pushDevices.add",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/push-devices",
    auth: member(cap("user:env", "selfUserOrApi")),
    tokenArea: { area: "pager", level: "write", sessionLevel: "read" },
    emits: [],
  }),
  defineRoute<void, void>({
    opId: "pushDevices.remove",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/users/:username/push-devices/:id",
    auth: member(cap("user:env", "selfUserOrApi")),
    tokenArea: { area: "pager", level: "write", sessionLevel: "read" },
    emits: [],
  }),
  defineRoute<void, PushTestRes>({
    opId: "pushDevices.test",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/push-devices/:id/test",
    auth: member(cap("user:env", "selfUserOrApi")),
    tokenArea: { area: "pager", level: "write", sessionLevel: "read" },
    emits: [],
  }),

  // This iPhone, for the session that asks. A cookie session only.
  defineRoute<PushPhoneReq, PushDevice>({
    opId: "pushPhones.add",
    tokenArea: "always",
    audit: { owner: "executor", targets: createdResource("pushDevice", "id") },
    method: "POST",
    path: "/api/me/push-phone",
    auth: member(cap("user:self", "userScope")),
    emits: [],
  }),

  // Personal durable API credentials. Management is cookie USER-only: an API
  // token can never mint, list, or revoke API tokens, including itself.
  defineRoute<void, ApiTokenListRes>({
    opId: "apiTokens.list",
    tokenArea: "always",
    method: "GET",
    path: "/api/me/api-tokens",
    auth: member(cap("user:self", "userScope")),
    emits: [],
  }),
  defineRoute<ApiTokenCreateReq, ApiTokenCreateRes>({
    opId: "apiTokens.mint",
    tokenArea: "always",
    audit: { owner: "executor", targets: createdResource("apiToken", "id") },
    method: "POST",
    path: "/api/me/api-tokens",
    auth: member(cap("user:self", "userScope")),
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "apiTokens.revoke",
    tokenArea: "always",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/me/api-tokens/:id",
    auth: member(cap("user:self", "userScope")),
    emits: [],
  }),
  defineRoute<ApiTokenInboxSendReq, ApiTokenInboxSendRes>({
    opId: "apiTokenInbox.send",
    audit: {
      owner: "executor",
      targets: selectedTargets({ result: ["messageId"] }),
    },
    method: "POST",
    path: "/api/api-token-inboxes/:tokenId/messages",
    auth: cap("agent:send-to-api-token", "agentTokenSender"),
    plainText: { params: INBOX_PLAIN_TEXT_PARAMS },
    tokenArea: { area: "agents", level: "write" },
    emits: ["log_entry"],
    preconditions: ["apiTokenInboxTargetAvailable"],
  }),
  // The tokens that an agent below Standard may write to, by name.
  defineRoute<void, ApiTokenInboxListRes>({
    opId: "apiTokenInbox.list",
    method: "GET",
    path: "/api/api-token-inboxes",
    auth: cap("agent:send-to-api-token", "agentTokenSender"),
    tokenArea: { area: "agents", level: "read" },
    emits: [],
  }),
  defineRoute<ApiTokenInboxDrainReq, ApiTokenInboxDrainRes>({
    opId: "apiTokenInbox.drain",
    audit: {
      owner: "none",
      reason: "Polling read advances only the inbox cursor.",
    },
    method: "POST",
    path: "/api/me/api-token-inbox/drain",
    auth: cap("api:drain-inbox", "apiTokenInboxSelf"),
    tokenArea: "always",
    emits: [],
  }),

  // An owner creates a member up front; sign-in links (invites.mint) only
  // target existing members. The record starts with pendingSignIn. An owner's
  // privileged agent or API token may create a member (no owner role; room
  // grants allowed); it still cannot mint the sign-in link.
  defineRoute<UserCreateReq, { user: UserAdminWire }>({
    opId: "users.create",
    audit: { owner: "executor", targets: createdResource("user", "id") },
    method: "POST",
    path: "/api/users",
    auth: cap(
      ["user:admin", "user:create"],
      "or(officeOwner,ownerProxyMemberCreate)",
    ),
    tokenArea: { area: "office", level: "write" },
    emits: ["users_list"],
  }),
  // The member's instructions. Anyone who shares a room with the member reads
  // them, as their memory (memberSharesRoom); that covers the member, their
  // agents and tokens, and an owner's reach. The PUT writes only the text, so
  // a proxy agent needs no body-key check.
  defineRoute<void, InstructionsRes>({
    opId: "users.readInstructions",
    method: "GET",
    path: "/api/users/:username/instructions",
    auth: authn("memberSharesRoom(username)"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  // A member's profile: what an agent needs to write to them. The same reach
  // as their instructions, so an unknown member answers as one who shares no
  // room (403).
  defineRoute<void, { user: UserProfileWire }>({
    opId: "users.read",
    method: "GET",
    path: "/api/users/:username",
    auth: authn("memberSharesRoom(username)"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  // A member's own OS user for the owner's Members page
  // (server/member-os-user-view.ts): the state, the last run of the root
  // command and the command to run. Read only.
  defineRoute<void, MemberOsUserWire>({
    opId: "users.osUser.get",
    method: "GET",
    path: "/api/users/:username/os-user",
    auth: cap("office:read", "memberOsUserOwner"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  // The owner's Run of that command (server/member-os-user-run.ts): the
  // server runs it as root with the box account's password. user:admin
  // admits browser sessions only, as sudoRequests.run. Audit rows name the
  // body's fields, never the password. The page reads the end through the GET.
  defineRoute<MemberOsUserRunReq, MemberOsUserRunRes>({
    opId: "users.osUser.run",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/os-user/run",
    auth: cap("user:admin", "officeOwner"),
    tokenArea: { area: "office", level: "write" },
    emits: [],
  }),
  defineRoute<InstructionsReq, InstructionsRes>({
    opId: "users.setInstructions",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/users/:username/instructions",
    auth: cap(
      ["user:self", "user:admin", "user:prompt"],
      "or(selfOrOwner,proxyMemberPrompt)",
    ),
    tokenArea: { area: "office", level: "write" },
    emits: ["user_updated", "users_list"],
  }),
  // Any member's sidebar Pinned list (task 35596be5): an office owner's
  // reach sets up a member's sidebar, also before they sign in. The PUT
  // takes view.setPinned's body and store rules for the target member, and
  // sends the private record events as that route does.
  defineRoute<void, PinnedRes>({
    opId: "users.readPinned",
    method: "GET",
    path: "/api/users/:username/pinned",
    auth: cap("user:pins", "memberPinsOwner"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  defineRoute<PinnedReq, NoContent>({
    opId: "users.setPinned",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/users/:username/pinned",
    auth: cap("user:pins", "memberPinsOwner"),
    tokenArea: { area: "office", level: "write" },
    emits: ["user_admin_updated", "user_self_updated"],
  }),
  // { user: UserSelfWire | UserAdminWire } (same UserRecord shape). A human
  // edits the record; a privileged agent sends only the name (the handler
  // refuses any other field from a caller that is not a human). Agents and API
  // tokens write a member's instructions through users.setInstructions.
  // "always" lets a member with a pack edit their own record. A user:rename
  // holder is a Privileged agent, which carries no limits.
  defineRoute<UserUpdateReq, { user: UserSelfWire }>({
    opId: "users.update",
    tokenArea: "always",
    audit: { owner: "executor", targets: createdResource("user", "id") },
    method: "PATCH",
    path: "/api/users/:username",
    auth: cap(
      ["user:self", "user:admin", "user:rename"],
      "or(selfOrOwner,proxyMemberRename)",
    ),
    // Record fields (name/role/avatar), and for an owner caller a member's
    // pack and room grants in the same write as the role (task 2c57281c).
    // emitUserUpdated + emitUsersList on a public change, the private record
    // events otherwise; a role, room or pack change also re-projects the
    // subject's rooms (full_state) through the users.ts access hook, and a
    // rename re-sends the invites list (its rows carry the member's current
    // name). View prefs are not editable here.
    emits: [
      "user_updated",
      "users_list",
      "user_admin_updated",
      "user_self_updated",
      "full_state",
      "invites_list",
    ],
  }),
  defineRoute<SetAccessReq, { user: UserAdminWire }>({
    opId: "users.setAccess",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/users/:username/access",
    auth: cap("user:admin", "officeOwner"),
    // allowedRooms + the atomic notif/default prune-clamp - a PRIVATE-only change,
    // so SCOPED events only (no public user_updated/users_list): owners see the
    // new grants via user_admin_updated, the target re-projects via full_state +
    // its own user_self_updated.
    emits: ["user_admin_updated", "user_self_updated", "full_state"],
  }),
  defineRoute<void, NoContent>({
    opId: "users.delete",
    tokenArea: "always",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/users/:username",
    auth: cap(["user:self", "user:admin"], "selfOrOwner"),
    // The delete also revokes the member's outstanding sign-in links.
    emits: ["users_list", "session_expired", "invites_list"],
    preconditions: ["userDeleteNotSelfOwner", "userDeleteNotLastOwner"],
  }),
  // Removed members (task 321e7b8e): a removal keeps the member for 30 days,
  // and an office owner restores them or deletes them at once. USER-only, as
  // users.delete.
  defineRoute<void, RemovedMemberListRes>({
    opId: "users.removedList",
    method: "GET",
    path: "/api/removed-members",
    auth: cap("user:admin", "officeOwner"),
    emits: [],
  }),
  defineRoute<MemberRestoreReq, MemberRestoreRes>({
    opId: "users.restore",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/removed-members/:id/restore",
    auth: cap("user:admin", "officeOwner"),
    emits: ["users_list", "removed_members"],
  }),
  defineRoute<void, NoContent>({
    opId: "users.purge",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/removed-members/:id",
    auth: cap("user:admin", "officeOwner"),
    emits: ["removed_members"],
  }),
  // An office owner lists and revokes one member's personal API tokens.
  // officeOwner is cookie USER-only, so no API token or agent reaches these.
  defineRoute<void, ApiTokenListRes>({
    opId: "apiTokens.adminList",
    method: "GET",
    path: "/api/users/:username/api-tokens",
    auth: cap("user:admin", "officeOwner"),
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "apiTokens.adminRevoke",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/users/:username/api-tokens/:id",
    auth: cap("user:admin", "officeOwner"),
    emits: [],
  }),

  // A sign-in link for an EXISTING member, by stable userId. Invites never
  // create members (users.create does). Ungated on current sessions: the same
  // link signs in a new member for the first time or a member locked out of
  // every device.
  defineRoute<InviteMintReq, { url: string; invite: InviteWire }>({
    opId: "invites.mint",
    audit: {
      owner: "executor",
      targets: createdResource("invite", "tokenPrefix"),
    },
    method: "POST",
    path: "/api/invites",
    auth: cap("invite:manage", "officeOwner"),
    emits: ["invites_list"],
  }),
  defineRoute<void, { url: string; invite: InviteWire }>({
    opId: "invites.mintSelf",
    tokenArea: "always",
    audit: {
      owner: "executor",
      targets: createdResource("invite", "tokenPrefix"),
    },
    method: "POST",
    path: "/api/invites/self",
    auth: cap("invite:manage", "authenticated"),
    emits: ["invites_list"],
  }),
  // Permanent alias of invites.mint (same handler). deploy/install.sh and the
  // control plane call it on offices of every version.
  defineRoute<RecoveryMintReq, { url: string; invite: InviteWire }>({
    opId: "invites.mintRecovery",
    audit: {
      owner: "executor",
      targets: createdResource("invite", "tokenPrefix"),
    },
    method: "POST",
    path: "/api/invites/recovery",
    auth: cap("invite:manage", "officeOwner"),
    emits: ["invites_list"],
  }),
  defineRoute<void, { invites: InviteWire[] }>({
    opId: "invites.list",
    tokenArea: "always",
    method: "GET",
    path: "/api/invites",
    auth: cap("invite:manage", "authenticated"),
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "invites.revoke",
    tokenArea: "always",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/invites/:tokenPrefix",
    // owner unrestricted; member own-only is a typed precondition
    // (invite-owner lookup, not in GuardDeps).
    auth: cap("invite:manage", "authenticated"),
    emits: ["invite_revoked", "invites_list"],
    preconditions: ["inviteOwnerOrSelf"],
  }),
  // Another 3 days for an owner-made sign-in link, live or expired (task
  // 1492af52). The same link: its URL does not change.
  defineRoute<void, { invite: InviteWire }>({
    opId: "invites.extend",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/invites/:tokenPrefix/extend",
    auth: cap("invite:manage", "officeOwner"),
    emits: ["invites_list"],
  }),
  // An agent reads a member's sign-in links, to see a link's expiry and
  // name it in a sign-in-link-extend ask (task 8852553c). The same reach as
  // sessions.listForMember.
  defineRoute<void, { links: MemberSignInLinkWire[] }>({
    opId: "invites.listForMember",
    method: "GET",
    path: "/api/users/:username/sign-in-links",
    auth: authn("memberSessionsReader(username)"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  defineRoute<void, { sessions: SessionWire[] }>({
    opId: "sessions.list",
    tokenArea: "always",
    method: "GET",
    path: "/api/sessions",
    auth: cap("session:manage", "authenticated"),
    emits: [],
  }),
  // An agent reads a member's live sessions, to name one in a session-revoke
  // ask (task 43b67f3a). No capability: agents hold no session:manage, and
  // the guard admits agents only.
  defineRoute<void, { sessions: MemberSessionWire[] }>({
    opId: "sessions.listForMember",
    method: "GET",
    path: "/api/users/:username/sessions",
    auth: authn("memberSessionsReader(username)"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "sessions.revoke",
    tokenArea: "always",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/sessions/:sessionPrefix",
    // Owner global / member self: typed precondition. The not-last-owner
    // lockout runs inside the auth mutex (server/auth.ts), not here.
    auth: cap("session:manage", "authenticated"),
    emits: ["session_revoked", "sessions_active_list", "session_expired"],
    preconditions: ["sessionOwnerOrSelf"],
  }),
  defineRoute<SignOutReq | void, NoContent>({
    opId: "sessions.logout",
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "DELETE",
    path: "/api/sessions/current",
    // Cap is `authenticated` in the spec: any identity with a current session,
    // no specific capability. The not-last-owner lockout runs inside the auth
    // mutex (server/auth.ts).
    auth: authn("authenticated"),
    // No permission pack keeps a member signed in.
    tokenArea: "always",
    emits: ["session_expired"],
  }),
];
