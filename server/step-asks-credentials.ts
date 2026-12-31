// Action steps on credentials: sign-in links, sessions, API tokens, secrets,
// Claude and Codex accounts, and devices with push. One family of
// server/step-asks.ts (STEP_FAMILY in server/step-asks-common.ts).

import type { ActionStepRequest, AskStep } from "../shared/types.ts";
import { msg, type LogMessage } from "../shared/i18n/log-message.ts";
import { parseApiTokenCreate } from "./routes/handlers/api-tokens.ts";
import { normalizeEmail } from "../shared/member-email.ts";
import { checkSecretName } from "../shared/secret-hosts.ts";
import { pushDeviceMatches } from "../shared/web-push.ts";
import { SecretStoreUnreadableError } from "./secret-store.ts";
import type {
  StepAskDeps,
  StepFailure,
  StepRoute,
  StepRun,
  StepRunDeps,
} from "./step-asks.ts";
import {
  firstRoute,
  invalid,
  isObject,
  nameRefusal,
  notAllowed,
  stepScope,
  unknownMember,
  unknownSecret,
  unknownSession,
  unknownToken,
  type CompleteInput,
  type FamilyStep,
  type StepFamily,
} from "./step-asks-common.ts";

type S = FamilyStep<"credentials">;
type SecretStep = Extract<S, { kind: "secret-delete" }>;

// The secret a step names now, or the answer when there is none or the file
// cannot be read (secrets_unreadable, as the secrets routes answer).
function secretNow(
  runs: StepRunDeps,
  step: Pick<SecretStep, "name" | "scope" | "ownerUserId">,
): { ok: true; createdAt: number } | StepFailure {
  const scope = stepScope(step);
  try {
    const secret = scope && runs.secret(scope, step.name);
    return secret ? { ok: true, createdAt: secret.createdAt } : unknownSecret();
  } catch (error) {
    if (!(error instanceof SecretStoreUnreadableError)) throw error;
    return {
      ok: false,
      status: 500,
      code: "secrets_unreadable",
      message: error.message,
    };
  }
}

// The Integrations page's delete of the secret: by the owner's name now, so a
// rename after the create is safe. Null when that member is gone.
function secretRoute(
  runs: StepRunDeps,
  step: Pick<SecretStep, "name" | "scope" | "ownerUserId">,
): StepRoute | null {
  const name = encodeURIComponent(step.name);
  if (step.scope === "office")
    return { method: "DELETE", path: `/api/office/secrets/${name}` };
  const owner = step.ownerUserId ? runs.member(step.ownerUserId) : null;
  return owner
    ? {
        method: "DELETE",
        path: `/api/users/${encodeURIComponent(owner.name)}/secrets/${name}`,
      }
    : null;
}

const PROVIDER_LABELS = { claude: "Claude", codex: "Codex" } as const;
const PROVIDER_REMOVED = {
  "sign-in": {
    personal: "systemEntries.stepAsk.providerSignedOut",
    office: "systemEntries.stepAsk.providerSignedOutOffice",
  },
  "api-key": {
    personal: "systemEntries.stepAsk.providerKeyRemoved",
    office: "systemEntries.stepAsk.providerKeyRemovedOffice",
  },
  cloud: {
    personal: "systemEntries.stepAsk.providerCloudRemoved",
    office: "systemEntries.stepAsk.providerCloudRemovedOffice",
  },
} as const;
// The Model providers page's own requests.
const PROVIDER_REMOVE_PATH = {
  "sign-in": "disconnect",
  "api-key": "api-key/remove",
  cloud: "cloud/remove",
} as const;

// What the agent reads when the step is done. `target` names the agent or
// member an action step changes.
function doneLine(step: S, target: string): LogMessage {
  switch (step.kind) {
    case "sign-in-link-extend":
      return msg("systemEntries.stepAsk.signInLinkExtended", {
        member: target,
      });
    case "sign-in-link":
      return msg("systemEntries.stepAsk.signInLinkMade", { member: target });
    case "member-sessions":
      return msg("systemEntries.stepAsk.memberSignedOut", { member: target });
    case "sign-in-links-revoke":
      return msg("systemEntries.stepAsk.signInLinksRevoked", {
        member: target,
      });
    case "api-token":
      return msg("systemEntries.stepAsk.apiTokenMade", { name: step.name });
    case "api-token-revoke":
      return msg("systemEntries.stepAsk.apiTokenRevoked");
    case "session-revoke":
      return msg("systemEntries.stepAsk.sessionRevoked", { member: target });
    case "member-email":
      return step.email === null
        ? msg("systemEntries.stepAsk.memberEmailRemoved", { member: target })
        : msg("systemEntries.stepAsk.memberEmailSet", { member: target });
    case "secret-delete":
      return msg("systemEntries.stepAsk.secretDeleted", { name: step.name });
    case "provider-remove":
      return msg(
        PROVIDER_REMOVED[step.credential][
          step.scope === "office" ? "office" : "personal"
        ],
        { provider: PROVIDER_LABELS[step.provider] },
      );
    // No name: the member picked the device, and the agent did not read it.
    case "push-device-off":
      return msg("systemEntries.stepAsk.pushDeviceOff");
  }
}

const pushDeviceRoute = (memberName: string, deviceId: string): StepRoute => ({
  method: "DELETE",
  path: `/api/users/${encodeURIComponent(memberName)}/push-devices/${encodeURIComponent(deviceId)}`,
});

export function createCredentialSteps(deps: StepAskDeps): StepFamily<S> {
  // Whether the step is done now, for the member the ask is for (isDone in
  // server/step-asks.ts).
  async function isDone(
    step: S,
    memberUserId: string,
    since: number | null,
  ): Promise<boolean> {
    switch (step.kind) {
      // The link's expiry passed the one stored at the create, by the card or
      // by hand. A link used, replaced or taken back is not extended: the ask
      // stays open, and Apply answers the route's refusal.
      case "sign-in-link-extend":
        return !!deps.runs
          ?.memberInvites(step.userId)
          .some(
            (i) =>
              i.prefix === step.tokenPrefix && i.expiresAt > step.expiresAt,
          );
      // A link or token made since the ask opened, by the card or by hand.
      case "sign-in-link":
        return (
          since !== null &&
          !!deps.runs
            ?.memberInvites(step.userId)
            .some((i) => i.createdAt >= since)
        );
      case "api-token":
        return (
          since !== null &&
          !!deps.runs
            ?.memberApiTokens(memberUserId)
            .some((t) => t.name === step.name && t.createdAt >= since)
        );
      // None of the sessions or links live when the ask opened is left.
      case "member-sessions": {
        const runs = deps.runs;
        return (
          !!runs &&
          !runs
            .memberSessions(step.userId)
            .some((v) => since === null || v.createdAt < since)
        );
      }
      case "sign-in-links-revoke": {
        const runs = deps.runs;
        return (
          !!runs &&
          !runs
            .memberInvites(step.userId)
            .some((i) => since === null || i.createdAt < since)
        );
      }
      case "api-token-revoke":
        return !!deps.runs && deps.runs.apiToken(step.tokenId) === null;
      // Part 5: the member's stored address is the step's (null: none), by
      // the card or by hand. An unconfirmed address counts: the step sets
      // it, and the confirm mail is the route's.
      case "member-email":
        return !!deps.runs && deps.runs.memberEmail(step.userId) === step.email;
      // That one session of the member is gone, by the card, by hand or by a
      // sign-out on every device.
      case "session-revoke":
        return (
          !!deps.runs &&
          !deps.runs
            .memberSessions(step.userId)
            .some((v) => v.prefix === step.sessionPrefix)
        );
      // That secret is gone, also when one was made again under its name. A
      // file that cannot be read throws, so the ask stays open.
      case "secret-delete": {
        const scope = stepScope(step);
        return (
          !!deps.runs &&
          !!scope &&
          deps.runs.secret(scope, step.name)?.createdAt !== step.secretCreatedAt
        );
      }
      // A sign-in that cannot be told is not gone.
      case "provider-remove":
        return (
          (await deps.runs?.providerCredential(
            memberUserId,
            step.provider,
            step.scope,
            step.credential,
          )) === "no"
        );
      // The member turned off a device that matches since the ask opened, or
      // has none left. One that the push service dropped does not count.
      case "push-device-off": {
        const runs = deps.runs;
        if (!runs) return false;
        return (
          runs.pushDevices(memberUserId).length === 0 ||
          (since !== null &&
            runs
              .pushRemovals(memberUserId)
              .some(
                (r) => r.at >= since && pushDeviceMatches(r.label, step.device),
              ))
        );
      }
    }
  }

  // The step as the agent sent it, completed, or why it is refused. The
  // core checked its kind, its keys and its scope.
  function complete(
    body: Record<string, unknown>,
    kind: S["kind"],
    input: CompleteInput,
  ): { ok: true; step: AskStep } | StepFailure {
    const { memberUserId } = input;
    const isOfficeOwner = () => deps.isOfficeOwner(memberUserId);
    switch (kind) {
      // The member's one link an owner can extend, stored with its expiry
      // now. Only an office owner applies it: that refusal comes before any
      // answer about the member's links.
      case "sign-in-link-extend": {
        if (typeof body.username !== "string" || body.username === "")
          return invalid("step.username is a member's username");
        if (!deps.runs) return invalid("this office runs no action steps");
        const userId = deps.runs.memberIdByName(body.username);
        if (!userId) return unknownMember();
        const refused = nameRefusal({ kind, memberUserId, isOfficeOwner }, () =>
          notAllowed("only an office owner can extend a sign-in link"),
        );
        if (refused) return refused;
        const link = deps.runs.memberInvites(userId).find((i) => i.extendable);
        if (!link)
          return {
            ok: false,
            status: 409,
            code: "no_extendable_link",
            message:
              "this member has no sign-in link to extend; a sign-in-link step makes a new one",
          };
        return {
          ok: true,
          step: {
            kind,
            userId,
            tokenPrefix: link.prefix,
            expiresAt: link.expiresAt,
          },
        };
      }
      case "sign-in-link":
      case "member-sessions":
      case "sign-in-links-revoke": {
        if (typeof body.username !== "string" || body.username === "")
          return invalid("step.username is a member's username");
        if (!deps.runs) return invalid("this office runs no action steps");
        const userId = deps.runs.memberIdByName(body.username);
        if (!userId) return unknownMember();
        return { ok: true, step: { kind, userId } };
      }
      // The token as POST /api/me/api-tokens takes it, for the member the ask
      // is for: through the route's own parser.
      case "api-token": {
        if (!deps.runs) return invalid("this office runs no action steps");
        const runs = deps.runs;
        const parsed = parseApiTokenCreate(body, () =>
          runs.tokenLimitableRoomIds(memberUserId),
        );
        if (!parsed.ok) return invalid(`step: ${parsed.message}`);
        return { ok: true, step: { kind, ...parsed.req } };
      }
      // A live session of that member: a prefix of another member's session,
      // or of one that is gone, answers as one that never was.
      case "session-revoke": {
        if (typeof body.username !== "string" || body.username === "")
          return invalid("step.username is a member's username");
        if (typeof body.sessionPrefix !== "string" || body.sessionPrefix === "")
          return invalid("step.sessionPrefix is a session's prefix");
        if (!deps.runs) return invalid("this office runs no action steps");
        const userId = deps.runs.memberIdByName(body.username);
        if (!userId) return unknownMember();
        const prefix = body.sessionPrefix;
        if (!deps.runs.memberSessions(userId).some((v) => v.prefix === prefix))
          return unknownSession();
        return { ok: true, step: { kind, userId, sessionPrefix: prefix } };
      }
      // Part 5: one address normalized (or null to remove). Only an office
      // owner applies it, refused before any answer about the email;
      // no_change when the member already has that state. No create-time
      // check of other members' addresses (an agent could test any address
      // with no person involved): the route refuses email_taken at Apply.
      case "member-email": {
        if (typeof body.username !== "string" || body.username === "")
          return invalid("step.username is a member's username");
        if (!deps.runs) return invalid("this office runs no action steps");
        const userId = deps.runs.memberIdByName(body.username);
        if (!userId) return unknownMember();
        const refused = nameRefusal({ kind, memberUserId, isOfficeOwner }, () =>
          notAllowed("only an office owner can set a member's sign-in email"),
        );
        if (refused) return refused;
        let email: string | null = null;
        if (body.email !== null) {
          email =
            typeof body.email === "string" ? normalizeEmail(body.email) : null;
          if (!email)
            return invalid("step.email is one email address, or null");
        }
        if (deps.runs.memberEmail(userId) === email)
          return {
            ok: false,
            status: 409,
            code: "no_change",
            message:
              email === null
                ? "this member has no sign-in email"
                : "this member already has this sign-in email",
          };
        return { ok: true, step: { kind, userId, email } };
      }
      // The token's owner is stored with it. A token that is gone answers as
      // one the member may not revoke (actionRefusal).
      case "api-token-revoke": {
        if (typeof body.tokenId !== "string" || body.tokenId === "")
          return invalid("step.tokenId is an API token id");
        if (!deps.runs) return invalid("this office runs no action steps");
        const token = deps.runs.apiToken(body.tokenId);
        if (!token) return unknownToken();
        return {
          ok: true,
          step: { kind, tokenId: body.tokenId, userId: token.userId },
        };
      }
      // Every refusal of the member comes before the lookup, so a create never
      // tells the agent of one who may not delete a secret whether it exists.
      // No answer repeats the name: it can be a value in the wrong field.
      case "secret-delete": {
        if (checkSecretName(body.name) !== null)
          return invalid("step.name is a secret's name");
        if (!deps.runs) return invalid("this office runs no action steps");
        const personal = input.scope === "personal";
        if (personal && !input.managerUserId)
          return {
            ok: false,
            status: 409,
            code: "no_manager",
            message: "this agent has no manager, so it has no personal secrets",
          };
        const deny = () =>
          notAllowed(
            personal
              ? "only the manager or an office owner can delete the manager's secret"
              : "only an office owner can delete an office secret",
          );
        // Who may sign in to an MCP server of the scope is who may delete a
        // secret of it: the same facts and the same rule of step.name.
        const refused = nameRefusal(
          {
            kind: "mcp-sign-in",
            scope: personal ? "personal" : "office",
            memberUserId,
            managerUserId: input.managerUserId,
            isOfficeOwner,
          },
          deny,
        );
        if (refused) return refused;
        const secret = {
          name: body.name as string,
          scope: personal ? ("personal" as const) : ("office" as const),
          ...(personal ? { ownerUserId: input.managerUserId! } : {}),
        };
        const route = secretRoute(deps.runs, secret);
        if (!route) return unknownMember();
        if (deps.runs.authorizeAs(memberUserId, route)) return deny();
        const now = secretNow(deps.runs, secret);
        if (!now.ok) return now;
        return {
          ok: true,
          step: { kind, ...secret, secretCreatedAt: now.createdAt },
        };
      }
      case "provider-remove": {
        const { provider, credential } = body;
        if (provider !== "claude" && provider !== "codex")
          return invalid("step.provider is claude or codex");
        if (
          credential !== "sign-in" &&
          credential !== "api-key" &&
          credential !== "cloud"
        )
          return invalid("step.credential is sign-in, api-key or cloud");
        if (credential === "cloud" && provider !== "claude")
          return invalid("only claude has a cloud entry");
        const scope = input.scope === "office" ? "office" : "personal";
        // Who may be asked to sign in may be asked to sign out.
        const refused = nameRefusal(
          {
            kind: "provider-sign-in",
            scope,
            memberUserId,
            managerUserId: input.managerUserId,
            isOfficeOwner,
          },
          () =>
            scope === "personal"
              ? invalid(
                  "a personal account is the manager's own: ask your manager",
                )
              : notAllowed(
                  "only an office owner can change the office's accounts",
                ),
        );
        if (refused) return refused;
        return { ok: true, step: { kind, provider, credential, scope } };
      }
      // The answers never say whether a device matches: the card does.
      case "push-device-off": {
        const refused = nameRefusal(
          {
            kind: "browser-pairing",
            memberUserId,
            managerUserId: input.managerUserId,
            isOfficeOwner,
          },
          () => invalid("the devices are the manager's: ask your manager"),
        );
        if (refused) return refused;
        const { device } = body;
        if (device === undefined) return { ok: true, step: { kind } };
        if (typeof device !== "string" || device.trim() === "")
          return invalid("step.device is a part of the device's name");
        return { ok: true, step: { kind, device: device.trim() } };
      }
    }
  }

  // The route an action step runs now (routeOf in server/step-asks.ts).
  function routeOf(
    step: S,
    memberUserId: string,
    callerSessionIdHash?: string,
    pick?: unknown,
  ): StepRun | null {
    switch (step.kind) {
      case "sign-in-link-extend":
        if (!deps.runs?.member(step.userId)) return unknownMember();
        return {
          ok: true,
          routes: [
            {
              method: "POST",
              path: `/api/invites/${encodeURIComponent(step.tokenPrefix)}/extend`,
            },
          ],
        };
      case "sign-in-link": {
        const member = deps.runs?.member(step.userId);
        if (!member) return unknownMember();
        return {
          ok: true,
          routes: [
            step.userId === memberUserId
              ? { method: "POST", path: "/api/invites/self" }
              : {
                  method: "POST",
                  path: "/api/invites",
                  body: { userId: step.userId },
                },
          ],
        };
      }
      // Every session or link live now, so one made after the ask opened
      // goes too; the member's own session last.
      case "member-sessions": {
        if (!deps.runs?.member(step.userId)) return unknownMember();
        const live = deps.runs.memberSessions(step.userId, callerSessionIdHash);
        const ordered = [
          ...live.filter((v) => !v.current),
          ...live.filter((v) => v.current),
        ];
        return {
          ok: true,
          routes: ordered.map((v) => ({
            method: "DELETE",
            path: `/api/sessions/${encodeURIComponent(v.prefix)}`,
          })),
        };
      }
      case "session-revoke":
        if (!deps.runs?.member(step.userId)) return unknownMember();
        return {
          ok: true,
          routes: [
            {
              method: "DELETE",
              path: `/api/sessions/${encodeURIComponent(step.sessionPrefix)}`,
            },
          ],
        };
      case "sign-in-links-revoke": {
        if (!deps.runs?.member(step.userId)) return unknownMember();
        return {
          ok: true,
          routes: deps.runs.memberInvites(step.userId).map((i) => ({
            method: "DELETE",
            path: `/api/invites/${encodeURIComponent(i.prefix)}`,
          })),
        };
      }
      // Part 5: PUT {email} or DELETE on the member's email, by the live
      // name, so a rename after the create is safe.
      case "member-email": {
        const member = deps.runs?.member(step.userId);
        if (!member) return unknownMember();
        const path = `/api/users/${encodeURIComponent(member.name)}/email`;
        return {
          ok: true,
          routes: [
            step.email === null
              ? { method: "DELETE", path }
              : { method: "PUT", path, body: { email: step.email } },
          ],
        };
      }
      case "api-token":
        return {
          ok: true,
          routes: [
            {
              method: "POST",
              path: "/api/me/api-tokens",
              body: {
                name: step.name,
                expiresInDays: step.expiresInDays,
                ...(step.limits ? { limits: step.limits } : {}),
              },
            },
          ],
        };
      case "api-token-revoke": {
        const token = deps.runs?.apiToken(step.tokenId);
        if (!token) return unknownToken();
        const id = encodeURIComponent(step.tokenId);
        if (token.userId === memberUserId)
          return {
            ok: true,
            routes: [{ method: "DELETE", path: `/api/me/api-tokens/${id}` }],
          };
        const owner = deps.runs!.member(token.userId);
        if (!owner) return unknownToken();
        return {
          ok: true,
          routes: [
            {
              method: "DELETE",
              path: `/api/users/${encodeURIComponent(owner.name)}/api-tokens/${id}`,
            },
          ],
        };
      }
      case "secret-delete": {
        if (!deps.runs) return invalid("this office runs no action steps");
        const now = secretNow(deps.runs, step);
        if (!now.ok) return now;
        if (now.createdAt !== step.secretCreatedAt) return unknownSecret();
        const route = secretRoute(deps.runs, step);
        return route ? { ok: true, routes: [route] } : unknownMember();
      }
      case "provider-remove":
        return {
          ok: true,
          routes: [
            {
              method: "POST",
              path: `/api/me/provider-accounts/${step.provider}/${PROVIDER_REMOVE_PATH[step.credential]}`,
              body: { scope: step.scope },
            },
          ],
        };
      // The device the member picked on the card (PushDeviceOffStepRun).
      case "push-device-off": {
        const deviceId =
          isObject(pick) && typeof pick.deviceId === "string"
            ? pick.deviceId
            : null;
        if (!deviceId)
          return invalid("send {deviceId}: the device the member picked");
        const member = deps.runs?.member(memberUserId);
        if (!member) return unknownMember();
        const device = deps
          .runs!.pushDevices(memberUserId)
          .find((d) => d.id === deviceId);
        if (!device || !pushDeviceMatches(device.label, step.device))
          return {
            ok: false,
            status: 409,
            code: "device_not_matching",
            message: "this device does not match the name the ask gives",
          };
        return {
          ok: true,
          routes: [pushDeviceRoute(member.name, deviceId)],
        };
      }
    }
  }

  // Why the member could not run an action step, or null (actionRefusal
  // in server/step-asks.ts).
  function actionRefusal(
    step: Extract<ActionStepRequest, S>,
    _askingAgentId: string | undefined,
    memberUserId: string,
    runs: StepRunDeps,
  ): StepFailure | null {
    switch (step.kind) {
      case "sign-in-link-extend":
        return runs.authorizeAs(memberUserId, runRoute(step, memberUserId))
          ? notAllowed("only an office owner can extend a sign-in link")
          : null;
      case "sign-in-link":
        if (runs.authorizeAs(memberUserId, runRoute(step, memberUserId)))
          return notAllowed(
            "only an office owner can make another member's link",
          );
        return runs.linksWork(step.userId)
          ? null
          : {
              ok: false,
              status: 409,
              code: "company_account_only",
              message:
                "this member signs in only with their company account; they use the company button on the sign-in page",
            };
      // An owner for anyone, a member for themself: the routes' own
      // preconditions, which authorization alone does not run.
      case "member-sessions":
      case "sign-in-links-revoke": {
        const path =
          step.kind === "member-sessions"
            ? "/api/sessions/-"
            : "/api/invites/-";
        const deny = () =>
          notAllowed(
            step.kind === "member-sessions"
              ? "only an office owner can sign out another member"
              : "only an office owner can take back another member's links",
          );
        const refused = nameRefusal(
          {
            kind: step.kind,
            memberUserId,
            targetUserId: step.userId,
            isOfficeOwner: () => deps.isOfficeOwner(memberUserId),
          },
          deny,
        );
        if (refused) return refused;
        if (runs.authorizeAs(memberUserId, { method: "DELETE", path }))
          return deny();
        return step.kind === "member-sessions" &&
          runs.signOutStrandsOffice(step.userId)
          ? {
              ok: false,
              status: 409,
              code: "would_strand_office",
              message:
                "these are the office's last owner sessions: another office owner must be signed in",
            }
          : null;
      }
      case "api-token":
        return runs.authorizeAs(memberUserId, runRoute(step, memberUserId))
          ? notAllowed("this member cannot make an API token")
          : null;
      // Part 5: the routes are an office owner's, with a browser session.
      case "member-email":
        return runs.authorizeAs(memberUserId, runRoute(step, memberUserId))
          ? notAllowed("only an office owner can set a member's sign-in email")
          : null;
      // As a sign-out: an owner for anyone, a member for themself, and never
      // the office's last owner session.
      case "session-revoke": {
        const deny = () =>
          notAllowed("only an office owner can sign out another member");
        const refused = nameRefusal(
          {
            kind: step.kind,
            memberUserId,
            targetUserId: step.userId,
            isOfficeOwner: () => deps.isOfficeOwner(memberUserId),
          },
          deny,
        );
        if (refused) return refused;
        if (
          runs.authorizeAs(memberUserId, {
            method: "DELETE",
            path: "/api/sessions/-",
          })
        )
          return deny();
        return runs.sessionRevokeStrandsOffice(step.userId, step.sessionPrefix)
          ? {
              ok: false,
              status: 409,
              code: "would_strand_office",
              message: "this is the office's last owner session",
            }
          : null;
      }
      // A token the member may not revoke answers as a missing one.
      case "api-token-revoke": {
        const token = runs.apiToken(step.tokenId);
        if (!token) return unknownToken();
        const refused = nameRefusal(
          {
            kind: step.kind,
            memberUserId,
            targetUserId: token.userId,
            isOfficeOwner: () => deps.isOfficeOwner(memberUserId),
          },
          unknownToken,
        );
        if (refused) return refused;
        return runs.authorizeAs(memberUserId, runRoute(step, memberUserId))
          ? unknownToken()
          : null;
      }
      // Judged in complete, before its lookup.
      case "secret-delete":
        return null;
      case "provider-remove":
        return runs.authorizeAs(memberUserId, runRoute(step, memberUserId))
          ? notAllowed("this member cannot change these accounts")
          : null;
      // The device is picked on the card, so the create judges the route.
      case "push-device-off": {
        const member = runs.member(memberUserId);
        if (!member) return unknownMember();
        return runs.authorizeAs(memberUserId, pushDeviceRoute(member.name, "-"))
          ? notAllowed("this member cannot turn off push for a device")
          : null;
      }
    }
  }

  // The name of the agent or member an action step changes, else "".
  function targetName(step: S): string {
    switch (step.kind) {
      case "sign-in-link":
      case "member-sessions":
      case "session-revoke":
      case "sign-in-links-revoke":
      case "sign-in-link-extend":
      case "member-email":
        return deps.runs?.member(step.userId)?.name ?? step.userId;
      default:
        return "";
    }
  }

  // When each link, session or token a step's predicate reads by the
  // ask's age was made, or a device turned off; none for the other kinds.
  function stateTimes(
    step: S,
    memberUserId: string,
    runs: StepRunDeps,
  ): number[] {
    switch (step.kind) {
      case "sign-in-link":
      case "sign-in-links-revoke":
        return runs.memberInvites(step.userId).map((i) => i.createdAt);
      case "member-sessions":
        return runs.memberSessions(step.userId).map((v) => v.createdAt);
      case "api-token":
        return runs.memberApiTokens(memberUserId).map((t) => t.createdAt);
      case "push-device-off":
        return runs.pushRemovals(memberUserId).map((r) => r.at);
      default:
        return [];
    }
  }

  const runRoute = (
    step: Extract<ActionStepRequest, S>,
    memberUserId: string,
  ): StepRoute => firstRoute(routeOf, step, memberUserId);

  return {
    doneLine,
    isDone,
    complete,
    routeOf,
    actionRefusal,
    targetName,
    stateTimes,
  };
}
