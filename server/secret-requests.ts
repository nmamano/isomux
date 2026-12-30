// Secret requests (secrets loop, slice B4): an agent asks for a credential,
// and the member types the value in a masked form, so the value never enters
// the transcript. The agent gets the placeholder from its next start, and an
// office notice of the outcome; the member can decline.
//
// An open request is an ask (asks.ts, AskEntry.secret): it waits in the
// agent's asks stack for the member who may answer it and survives a
// restart. A save or a decline removes the ask; so does the agent's delete
// of the ask, which withdraws the request.
//
// A request can name an app (task 315a62c0): the value then goes to that
// app's environment, saved with its grant in the app owner's secrets (or
// the office's), and takes no hosts. A request can also name the member who
// answers. That member must be allowed to write the secrets the value goes
// to: their own, or any as an office owner. The rule is checked when the
// request opens and again, live, by askVisibleTo.
//
// One exception (task 8956535e): a secret or variable for the agent's
// manager may name any member who reaches the room, the one who holds the
// value, while that manager stays. They type it or copy one of their own
// (copyFrom). This is deliberate for variables too, though a name such as
// LD_PRELOAD, NODE_OPTIONS, BASH_ENV or PATH then gives that member code in
// every agent of the manager, in rooms they cannot reach: the agent picks
// the name, the card names the manager who gets the value, and the settled
// line names the member who answered. No name is refused.
//
// No function here returns, logs or emits a value. The value goes from the
// save body to the secret store and nowhere else; the ask holds the request
// only.

import {
  knownValueRequest,
  type AskEntry,
  type PassOnValueRequest,
  type SecretAskRequest,
} from "../shared/types.ts";
import type {
  McpServerWire,
  SecretRequestReq,
} from "../shared/contract-shapes.ts";
import { msg, type LogMessage } from "../shared/i18n/log-message.ts";
import { type AskStore } from "./asks.ts";
import { AsksUnavailableError } from "./ask-persistence.ts";
import { MemberClosedError } from "./member-removal.ts";
import {
  askVisibleTo,
  askVisibleToChecked,
  type AskAudienceDeps,
} from "./ask-audience.ts";
import { askAnswer, askName } from "./policy/asks.ts";
import type { PolicyFailure } from "./policy/core.ts";
import { isPolicyFailure } from "./policy/schedules.ts";
import {
  isAppReservedSecretName,
  checkSecretExchange,
  checkSecretForm,
  checkSecretHosts,
  checkSecretName,
  checkSecretValue,
  secretFieldErrorMessage,
  type ExchangeSpec,
  type SecretFieldError,
} from "../shared/secret-hosts.ts";
import { hasCredentialShape } from "./log-redaction.ts";
import { outsideLinkFor } from "../shared/office-links.ts";
import {
  mcpServerFailure,
  type ConnectionWrites,
  type McpServerRefusal,
} from "./connection-writes.ts";
import { isManagedEnvKey, ManagedEnvValidationError } from "./user-env.ts";
import {
  checkMcpServerName,
  checkMcpServerUrl,
} from "../shared/mcp-servers.ts";
import {
  SecretStoreUnreadableError,
  type SecretChange,
  type SecretScope,
  type SecretStore,
} from "./secret-store.ts";
import type { DiscordConnectResult } from "./discord/supervisor.ts";
import type { TelegramConnectResult } from "./telegram/supervisor.ts";

export const SECRET_REQUEST_REASON_MAX = 500;
// A sanity bound, not a quota: one agent rarely has more than one open.
export const SECRET_REQUESTS_OPEN_MAX = 10;

export interface SecretRequestDeps {
  store: SecretStore;
  // The open requests.
  asks: AskStore;
  // Who sees and answers an ask (askVisibleTo).
  audience: AskAudienceDeps;
  // The secrets runtime's change hook (secrets.ts): pushes the new secret to
  // the proxy and releases the agents in scope, so their next start has it.
  onChanged?: () => Promise<void>;
  // The agent's manager: a user id, null for an unowned agent, undefined
  // when there is no such agent.
  agentUserId: (agentId: string) => string | null | undefined;
  // A live app by name (task 315a62c0): its registration binds the grant,
  // its owner is the scope of a personal request. Null when no live app has
  // the name.
  appFor: (
    name: string,
  ) => { name: string; createdAt: number; userId: string | null } | null;
  // A member by username (case-insensitive), or null.
  memberByName: (name: string) => { id: string; name: string } | null;
  // A member's name by id, or null when the member is gone.
  memberName: (userId: string) => string | null;
  // The variable and MCP server writes, as the Integrations routes make them
  // (task c71cb60f).
  writes: Pick<ConnectionWrites, "setVariable" | "createMcpServer">;
  // Whether the scope has a variable with this name.
  variableExists: (scope: SecretScope, name: string) => boolean;
  // The scope's MCP server with this name, or null.
  mcpServer: (
    scope: SecretScope,
    name: string,
  ) => Pick<McpServerWire, "oauth"> | null;
  // A variable's value in the scope, or null when it has none: the source
  // of a copyFrom save (task 8956535e). Absent: no variable copy.
  readVariable?: (scope: SecretScope, name: string) => string | null;
  // Connects a Discord bot for the member (supervisor.connect).
  connectDiscordBot: (
    userId: string,
    token: string,
  ) => Promise<DiscordConnectResult>;
  // Connects a Telegram bot for the member (supervisor.connect). Absent in
  // a unit fixture with no Telegram: a save then fails as a refused check.
  connectTelegramBot?: (
    userId: string,
    token: string,
  ) => Promise<TelegramConnectResult>;
  // The outcome: a system line in the agent's chat, and the same line to the
  // agent as an office notice from the member who answered.
  settled: (
    agentId: string,
    requestId: string,
    outcome: "saved" | "declined",
    line: LogMessage,
    answeredBy: string,
  ) => void;
}

export type SecretRequestFailure = {
  ok: false;
  status: 400 | 403 | 404 | 409 | 422 | 500;
  code: string;
  message?: string;
  detail?: Record<string, unknown>;
};

export type SecretRequestResult<T> = ({ ok: true } & T) | SecretRequestFailure;

// A failure of the policy core: the rules made no choice (a bug, never a
// refusal). 500 with its code.
const unchecked = (f: PolicyFailure): SecretRequestFailure => ({
  ok: false,
  status: 500,
  code: f.failure,
  message: "Isomux could not check the request",
});

type SecretAsk = AskEntry & { secret: SecretAskRequest };
// A saved secret with its value: the source of a copyFrom save.
type SavedSecret = NonNullable<ReturnType<SecretStore["readSecretValues"]>>;
type PassOnAsk = AskEntry & { secret: PassOnValueRequest };

const isPassOn = (entry: SecretAsk): entry is PassOnAsk =>
  entry.secret.kind === "pass-on";

function fieldFailure(error: SecretFieldError): SecretRequestFailure {
  const message = secretFieldErrorMessage(error);
  if (error.reason === "never_listed")
    return {
      ok: false,
      status: 422,
      code: "host_not_allowed",
      message,
      detail: { field: error.field, host: error.host },
    };
  return {
    ok: false,
    status: 400,
    code: "invalid_secret",
    message,
    detail: { field: error.field, reason: error.reason },
  };
}

function changeFailure(
  change: Exclude<SecretChange, { ok: true }>,
): SecretRequestFailure {
  if (change.kind === "invalid") return fieldFailure(change.error);
  if (change.kind === "exists")
    return {
      ok: false,
      status: 409,
      code: "secret_exists",
      message: "a secret with this name exists",
    };
  return { ok: false, status: 404, code: "not_found" };
}

function isObject(body: unknown): body is Record<string, unknown> {
  return !!body && typeof body === "object" && !Array.isArray(body);
}

const requestFailed: SecretRequestFailure = {
  ok: false,
  status: 500,
  code: "request_failed",
};

const invalidRequest = (message: string): SecretRequestFailure => ({
  ok: false,
  status: 400,
  code: "invalid_request",
  message,
});

function mcpFailure(change: McpServerRefusal): SecretRequestFailure {
  const { status, code, message, detail } = mcpServerFailure(change);
  return {
    ok: false,
    status: status as SecretRequestFailure["status"],
    code,
    ...(message !== undefined ? { message } : {}),
    ...(detail !== undefined ? { detail } : {}),
  };
}

const variableExists: SecretRequestFailure = {
  ok: false,
  status: 409,
  code: "variable_exists",
  message: "a variable with this name exists",
};

// The outcome line of a save, per kind: an office one, a member's (named),
// and a member's without a name. A save into a removed member's scope is
// refused (task 321e7b8e), so a save never writes the last one now; it stays
// for the log entries that hold it.
const SAVED_LINES = {
  secret: {
    office: "systemEntries.secretRequest.savedOffice",
    personal: "systemEntries.secretRequest.savedPersonal",
    plain: "systemEntries.secretRequest.saved",
  },
  variable: {
    office: "systemEntries.secretRequest.variableSavedOffice",
    personal: "systemEntries.secretRequest.variableSavedPersonal",
    plain: "systemEntries.secretRequest.variableSaved",
  },
  "mcp-server": {
    office: "systemEntries.secretRequest.mcpServerSavedOffice",
    personal: "systemEntries.secretRequest.mcpServerSavedPersonal",
    plain: "systemEntries.secretRequest.mcpServerSaved",
  },
} as const;

// What a refusal calls the kind, for the agent.
const KIND_NOUN = {
  secret: "secret",
  variable: "variable",
  "mcp-server": "MCP server",
  "discord-bot": "Discord bot",
  "telegram-bot": "Telegram bot",
} as const;

// The body keys an open takes, per kind.
const OPEN_KEYS = {
  secret: [
    "kind",
    "name",
    "hosts",
    "form",
    "exchange",
    "reason",
    "scope",
    "app",
    "member",
    "link",
  ],
  variable: ["kind", "name", "reason", "scope", "member", "link"],
  "mcp-server": [
    "kind",
    "name",
    "url",
    "secret",
    "oauth",
    "reason",
    "scope",
    "member",
    "link",
  ],
  // The manager's own bot: only the manager answers (task c92d60f4).
  // applicationId: the application the agent made in the member's browser
  // (task f242899f).
  "discord-bot": ["kind", "reason", "link", "applicationId"],
  // The manager's own Telegram bot (task efd4f9dd), as a Discord bot.
  "telegram-bot": ["kind", "reason", "link"],
} as const satisfies Record<string, readonly (keyof SecretRequestReq)[]>;

// The open body that asks again for `request` (a manager change, task
// cf032293): the fields the agent sent, by kind (OPEN_KEYS), without
// `member` and `scope`, so the new manager answers a personal request.
// Null for a Discord or Telegram bot request (only withdrawn) and a kind
// this release does not know.
function openBodyOf(request: SecretAskRequest): Record<string, unknown> | null {
  const common = {
    name: request.name,
    reason: request.reason,
    ...(request.link !== undefined ? { link: request.link } : {}),
  };
  switch (request.kind) {
    case undefined:
      return {
        ...common,
        hosts: request.hosts,
        form: request.form,
        ...(request.exchange !== undefined
          ? { exchange: request.exchange }
          : {}),
        ...(request.app ? { app: request.app.name } : {}),
      };
    case "variable":
      return { kind: request.kind, ...common };
    case "mcp-server":
      return {
        kind: request.kind,
        ...common,
        ...(request.url !== undefined ? { url: request.url } : {}),
        ...(request.secret !== undefined ? { secret: request.secret } : {}),
        ...(request.oauth ? { oauth: true } : {}),
      };
    default:
      return null;
  }
}

// What moveToManager did, for the agent's note.
export interface ManagerMoveRequests {
  reopened: { name: string; app?: string }[];
  // Refused by open() (exists, clash, ...): with the refusal code.
  notReopened: { name: string; app?: string; code: string }[];
  // A Discord or Telegram bot request of the old manager was withdrawn.
  withdrawnBot: boolean;
  // The secrets the previous manager was asked to pass on (task 65bfe3a8).
  passOn: { name: string; app: string }[];
}

// The refusals of a named member, after which a reopened request goes to
// the new manager instead.
const MEMBER_CODES = new Set([
  "unknown_member",
  "member_no_access",
  "member_not_allowed",
]);

// A bot request's fixed name: one open request per member and app.
const DISCORD_BOT_NAME = "Discord bot";
const TELEGRAM_BOT_NAME = "Telegram bot";

// A Discord id (a snowflake): 17 to 20 digits.
const DISCORD_ID = /^\d{17,20}$/;

// What an older server's load check requires of every request, on the kinds
// it does not know (shared/types.ts).
const OLDER_LOADER_FIELDS = {
  hosts: [] as [],
  form: { kind: "authorization" as const },
};

export function createSecretRequests(deps: SecretRequestDeps) {
  // The save of a request for a secret that has no value: the request's
  // hosts, form and app, then the value. The value is checked first, so a
  // refused one changes nothing.
  function fillValue(
    scope: SecretScope,
    name: string,
    value: unknown,
    fields: Record<string, unknown>,
  ): SecretChange {
    const valueError = checkSecretValue(value);
    if (valueError) return { ok: false, kind: "invalid", error: valueError };
    const updated = deps.store.update(scope, name, fields);
    if (!updated.ok)
      return updated.kind === "invalid" ||
        updated.kind === "exists" ||
        updated.kind === "not_found"
        ? updated
        : {
            ok: false,
            kind: "invalid",
            error: { field: "hosts", reason: "invalid" },
          };
    return deps.store.rotate(scope, name, value);
  }

  // The Discord and Telegram bot requests whose connect runs now: a second
  // save or a decline waits for it (request_busy).
  const connecting = new Set<string>();

  const openRequests = (): SecretAsk[] =>
    deps.asks.listAll().filter((e): e is SecretAsk => e.secret !== undefined);

  // A personal request saves into the secrets of its owner (the manager,
  // or the app's owner); a request from before owners existed, into its
  // answerer's. An office request goes to the office's.
  function scopeOf(entry: SecretAsk): SecretScope | null {
    if (entry.secret.scope === "office") return { kind: "office" };
    const userId = entry.secret.ownerUserId ?? entry.memberUserId;
    return userId ? { kind: "user", userId } : null;
  }

  // Whether `name` in another scope already goes to `app`: the store
  // refuses such a grant (one app, one value per name). A scope that
  // cannot be read holds no grant that the check sees, as in the store.
  function clashes(scope: SecretScope, name: string, app: string): boolean {
    const key = (s: SecretScope) => (s.kind === "office" ? "" : s.userId);
    return deps.store.scopes().some((other) => {
      if (key(other) === key(scope)) return false;
      try {
        return deps.store
          .list(other)
          .some((s) => s.name === name && s.apps.includes(app));
      } catch (error) {
        if (error instanceof SecretStoreUnreadableError) return false;
        throw error;
      }
    });
  }

  // The request, when this member may answer it (askVisibleTo: the manager
  // for a personal secret, an office owner for an office one).
  function answerable(
    userId: string | null,
    agentId: string,
    requestId: string,
    audience: AskAudienceDeps = deps.audience,
  ): SecretRequestResult<{ entry: SecretAsk; scope: SecretScope }> {
    const entry = openRequests().find((e) => e.secret.requestId === requestId);
    if (!entry || entry.agentId !== agentId)
      return { ok: false, status: 404, code: "not_found" };
    const scope = scopeOf(entry);
    if (!scope) return { ok: false, status: 403, code: "forbidden" };
    const seen = askVisibleToChecked(entry, userId, audience);
    if (isPolicyFailure(seen)) return unchecked(seen);
    if (!seen) return { ok: false, status: 403, code: "forbidden" };
    return { ok: true, entry, scope };
  }

  // An unavailable asks store is the request's failure, never a throw.
  function guarded<T>(
    run: () => SecretRequestResult<T>,
  ): SecretRequestResult<T> {
    try {
      return run();
    } catch (err) {
      if (err instanceof AsksUnavailableError) return requestFailed;
      throw err;
    }
  }

  // What a save says, by kind: its scope, and the member for a personal
  // one. An app secret's line names the app instead (save).
  function savedLine(
    kind: "secret" | "variable" | "mcp-server",
    scope: SecretScope,
    name: string,
  ): LogMessage {
    const keys = SAVED_LINES[kind];
    if (scope.kind === "office") return msg(keys.office, { name });
    const member = deps.memberName(scope.userId);
    return member
      ? msg(keys.personal, { name, member })
      : msg(keys.plain, { name });
  }

  // The saved value's ask goes. If the removal fails, the value is saved,
  // so the agent still hears it; the ask stays until the store can write,
  // and a second save gets the kind's exists code.
  function closeSaved(entry: SecretAsk, userId: string): void {
    try {
      deps.asks.remove(entry.id, { outcome: "saved", byUserId: userId });
    } catch {
      console.error(
        `[secret-requests] ask ${entry.id} was saved but could not be closed`,
      );
    }
    // A saved request needs no pass-on (task 65bfe3a8).
    closePassOn([entry.secret.requestId]);
  }

  // The pass-on cards paired with these requests (task 65bfe3a8) close: a
  // request that was saved or withdrawn. A decline of the request leaves
  // its card, which is then the app's one way to get the value.
  function closePassOn(pairRequestIds: readonly string[]): void {
    if (pairRequestIds.length === 0) return;
    try {
      for (const entry of openRequests())
        if (
          isPassOn(entry) &&
          pairRequestIds.includes(entry.secret.pairRequestId)
        )
          deps.asks.remove(entry.id, { outcome: "withdrawn" });
    } catch {
      console.error("[secret-requests] a pass-on card could not be closed");
    }
  }

  // The card closes without a copy: what it would pass on cannot go now.
  function closeCard(entry: PassOnAsk): void {
    try {
      deps.asks.remove(entry.id, { outcome: "withdrawn" });
    } catch {
      console.error(`[secret-requests] ask ${entry.id} could not be closed`);
    }
  }

  // The previous manager's consent (task 65bfe3a8): one card per secret a
  // moved app lost, paired with the new manager's request. Only when the
  // previous manager is still a member and reaches the agent's room.
  function openPassOn(
    agentId: string,
    fromUserId: string,
    toUserId: string,
    app: { name: string; createdAt: number },
    name: string,
    pairRequestId: string,
    reason: string,
  ): boolean {
    if (deps.memberName(fromUserId) === null) return false;
    const secret: PassOnValueRequest = {
      requestId: crypto.randomUUID(),
      scope: "personal",
      kind: "pass-on",
      name,
      reason,
      ownerUserId: fromUserId,
      app: { name: app.name, createdAt: app.createdAt },
      toUserId,
      pairRequestId,
      ...OLDER_LOADER_FIELDS,
    };
    const ask = {
      id: "",
      agentId,
      memberUserId: fromUserId,
      prompt: reason,
      createdAt: 0,
      updatedAt: 0,
      secret,
    };
    if (!askVisibleTo(ask, fromUserId, deps.audience)) return false;
    return deps.asks.create({
      agentId,
      memberUserId: fromUserId,
      prompt: reason,
      secret,
    }).ok;
  }

  const forbidden: SecretRequestFailure = {
    ok: false,
    status: 403,
    code: "forbidden",
  };

  // The previous manager's Approve of a pass-on card (task 65bfe3a8): a
  // copy of their value goes into the new manager's secrets, with the app's
  // grant, in one store write. Their own secret stays as it is. Only they
  // answer, as a person: an office owner who made themselves the new
  // manager could otherwise read a member's value. Nothing awaits before
  // the closes, so the new manager's save cannot slip in between.
  async function passOn(
    entry: PassOnAsk,
    userId: string | null,
    human: boolean,
    body: Record<string, unknown>,
  ): Promise<SecretRequestResult<{ name: string }>> {
    const request = entry.secret;
    const fromUserId = request.ownerUserId;
    // ask.answer use "passOn" (server/policy/asks.ts).
    const may = askAnswer({
      use: "passOn",
      userId,
      human,
      subjectUserId: fromUserId,
    });
    if (isPolicyFailure(may)) return unchecked(may);
    if (!may || !userId || !fromUserId) return forbidden;
    if (Object.keys(body).length > 0)
      return invalidRequest("the body takes no fields");
    const { name, app, toUserId } = request;
    const live = deps.appFor(app.name);
    if (!live || live.createdAt !== app.createdAt || live.userId !== toUserId)
      return {
        ok: false,
        status: 409,
        code: "app_gone",
        message:
          "the app was removed, replaced or moved since the request; decline it",
      };
    if (deps.memberName(toUserId) === null)
      return {
        ok: false,
        status: 409,
        code: "member_removed",
        message: "the new manager was removed",
      };
    const to: SecretScope = { kind: "user", userId: toUserId };
    const source = deps.store
      .readForProxy({ kind: "user", userId: fromUserId })
      .find((secret) => secret.name === name);
    if (!source) {
      closeCard(entry);
      return {
        ok: false,
        status: 409,
        code: "secret_gone",
        message: "the secret was removed since the request",
      };
    }
    // The copy has no hosts, so it takes no token exchange (the store
    // refuses one without hosts), and then no form that needs one: the
    // app reads the value itself.
    const change = deps.store.create(to, {
      name,
      value: source.value,
      hosts: [],
      form: source.exchange ? { kind: "authorization" } : source.form,
      apps: [{ name: app.name, createdAt: app.createdAt }],
    });
    if (!change.ok) {
      // Never over a value the new manager has: that one answers the app.
      if (change.kind === "exists") closeCard(entry);
      return changeFailure(change);
    }
    closeSaved(entry, userId);
    // The pair, when the new manager has not declined it.
    try {
      const pair = openRequests().find(
        (e) => e.secret.requestId === request.pairRequestId,
      );
      if (pair)
        deps.asks.remove(pair.id, { outcome: "saved", byUserId: userId });
    } catch {
      console.error(
        `[secret-requests] the request paired with ask ${entry.id} could not be closed`,
      );
    }
    try {
      await deps.onChanged?.();
    } catch {
      console.error("[secret-requests] the proxy did not take a change");
    }
    deps.settled(
      entry.agentId,
      request.requestId,
      "saved",
      msg("systemEntries.secretRequest.passedOn", {
        previous: deps.memberName(fromUserId) ?? fromUserId,
        name,
        member: deps.memberName(toUserId) ?? toUserId,
        app: app.name,
      }),
      userId,
    );
    return { ok: true, name };
  }

  // A Discord or Telegram bot request's save: the token goes to the connect
  // only. The connect awaits the app, so the request is busy until it ends.
  // On a refusal the ask stays for the member to type again. The ask may be
  // gone when the connect ends (the agent withdrew it): the bot is
  // connected, and the agent still hears of it.
  async function connectBot(
    app: "discord" | "telegram",
    entry: SecretAsk,
    userId: string,
    ownerId: string,
    body: Record<string, unknown>,
  ): Promise<SecretRequestResult<{ name: string }>> {
    if (!Object.keys(body).every((k) => k === "value"))
      return invalidRequest("the body takes only value");
    if (typeof body.value !== "string" || body.value.trim() === "")
      return invalidRequest("value is required");
    const { requestId, name } = entry.secret;
    connecting.add(requestId);
    const appName = app === "discord" ? "Discord" : "Telegram";
    let result: DiscordConnectResult | TelegramConnectResult;
    try {
      result =
        app === "discord"
          ? await deps.connectDiscordBot(ownerId, body.value)
          : await connectTelegram(ownerId, body.value);
    } catch (err) {
      if (err instanceof MemberClosedError) throw err;
      console.error(`[secret-requests] a ${appName} bot connect failed`);
      result = {
        ok: false,
        status: 400,
        code: app === "discord" ? "check_failed" : "telegram_check_failed",
        error: `${appName} could not check this token; try again`,
      };
    } finally {
      connecting.delete(requestId);
    }
    if (!result.ok)
      return {
        ok: false,
        status: result.status,
        code: result.code,
        message: result.error,
      };
    closeSaved(entry, userId);
    deps.settled(
      entry.agentId,
      requestId,
      "saved",
      msg(
        app === "discord"
          ? "systemEntries.secretRequest.discordBotConnected"
          : "systemEntries.secretRequest.telegramBotConnected",
        {
          bot: result.bot.name,
          member: deps.memberName(ownerId) ?? ownerId,
        },
      ),
      userId,
    );
    return { ok: true, name };
  }

  function connectTelegram(
    userId: string,
    token: string,
  ): Promise<TelegramConnectResult> {
    if (!deps.connectTelegramBot) throw new Error("no Telegram connect");
    return deps.connectTelegramBot(userId, token);
  }

  const busy: SecretRequestFailure = {
    ok: false,
    status: 409,
    code: "request_busy",
    message: "a save of this request is running; wait for its answer",
  };

  // The source of a copyFrom save (task 8956535e): the caller's own saved
  // secret or variable, for a request for the manager's. Only a person
  // copies, never the owner (nothing to copy), and the body names the
  // source alone: the copy keeps the source's hosts, form and exchange, so
  // the agent's proposed hosts never get the member's value.
  function copySource(
    request: SecretAskRequest,
    scope: SecretScope,
    userId: string | null,
    human: boolean,
    body: Record<string, unknown>,
  ): SecretRequestResult<{
    value: string;
    secret?: SavedSecret;
  }> {
    const name = body.copyFrom;
    if (typeof name !== "string" || name === "")
      return invalidRequest(
        "copyFrom must be the name of one of your saved secrets or variables",
      );
    if (
      (request.kind !== undefined && request.kind !== "variable") ||
      scope.kind !== "user"
    )
      return invalidRequest(
        "only a request for a member's secret or variable takes copyFrom",
      );
    if (!Object.keys(body).every((k) => k === "copyFrom"))
      return invalidRequest(
        "with copyFrom the body takes no other field: the copy keeps its own hosts, form and exchange",
      );
    // ask.answer use "copyFrom" (server/policy/asks.ts).
    const may = askAnswer({
      use: "copyFrom",
      userId,
      human,
      subjectUserId: scope.userId,
    });
    if (isPolicyFailure(may)) return unchecked(may);
    if (!may || !userId) return forbidden;
    const own: SecretScope = { kind: "user", userId };
    if (request.kind === "variable") {
      const value = deps.readVariable?.(own, name) ?? null;
      return value === null
        ? {
            ok: false,
            status: 422,
            code: "variable_not_found",
            message: "you have no variable with this name",
          }
        : { ok: true, value };
    }
    const secret = deps.store.readSecretValues(own, name);
    return secret
      ? { ok: true, value: secret.value, secret }
      : {
          ok: false,
          status: 422,
          code: "secret_not_found",
          message: "you have no saved secret with this name",
        };
  }

  // A variable request's save: the value alone, never over a variable set
  // since the open. No answer or log holds the value.
  function writeVariable(
    scope: SecretScope,
    name: string,
    body: Record<string, unknown>,
  ): SecretRequestResult<object> {
    if (!Object.keys(body).every((k) => k === "value"))
      return invalidRequest("the body takes only value");
    if (typeof body.value !== "string" || body.value === "")
      return invalidRequest("value is required");
    if (deps.variableExists(scope, name)) return variableExists;
    try {
      const outcome = deps.writes.setVariable(scope, name, body.value);
      if (!outcome.ok)
        return {
          ok: false,
          status: outcome.status as SecretRequestFailure["status"],
          code: outcome.code,
          ...(outcome.message !== undefined
            ? { message: outcome.message }
            : {}),
        };
    } catch (error) {
      if (error instanceof ManagedEnvValidationError)
        return {
          ok: false,
          status: 400,
          code: "invalid_env",
          message: "the value is not valid",
        };
      throw error;
    }
    return { ok: true };
  }

  // An MCP server request's save: the URL and the sign-in (a secret, OAuth
  // or none) as the member set them, checked as the Integrations page checks
  // them. No answer or log holds the URL, which can carry a token.
  function writeMcpServer(
    scope: SecretScope,
    name: string,
    body: Record<string, unknown>,
  ): SecretRequestResult<object> {
    if (
      !Object.keys(body).every(
        (k) => k === "url" || k === "secret" || k === "oauth",
      )
    )
      return invalidRequest("the body takes only url, secret, oauth");
    if (typeof body.url !== "string") return invalidRequest("url is required");
    const secret = body.secret ?? null;
    if (secret !== null && typeof secret !== "string")
      return invalidRequest("secret must be a secret name or null");
    if (body.oauth !== undefined && body.oauth !== true)
      return invalidRequest("oauth must be true");
    const oauth = body.oauth === true;
    if (oauth && secret !== null)
      return invalidRequest("an OAuth server takes no secret");
    const result = deps.writes.createMcpServer(scope, {
      name,
      url: body.url,
      secret,
      // No pasted client: the server registers one at the sign-in.
      ...(oauth ? { oauth: {} } : {}),
    });
    if (!result.ok) return invalidRequest("the request has the wrong shape");
    if (!result.change.ok) return mcpFailure(result.change);
    return { ok: true };
  }

  // The agent's ask. Checks what the store would check, so the member never
  // gets a form that cannot be saved as it stands.
  function open(
    agentId: string,
    body: unknown,
  ): SecretRequestResult<{ requestId: string }> {
    if (!isObject(body)) return invalidRequest("the body must be an object");
    const kind = body.kind === undefined ? "secret" : body.kind;
    if (
      kind !== "secret" &&
      kind !== "variable" &&
      kind !== "mcp-server" &&
      kind !== "discord-bot" &&
      kind !== "telegram-bot"
    )
      return invalidRequest(
        "kind is secret, variable, mcp-server, discord-bot or telegram-bot",
      );
    const allowed: readonly string[] = OPEN_KEYS[kind];
    if (!Object.keys(body).every((key) => allowed.includes(key)))
      return invalidRequest(`the body takes only ${allowed.join(", ")}`);
    const managerId = deps.agentUserId(agentId);
    if (managerId === undefined)
      return { ok: false, status: 404, code: "not_found" };
    if ((kind === "discord-bot" || kind === "telegram-bot") && !managerId)
      return {
        ok: false,
        status: 409,
        code: "no_manager",
        message: `this agent has no manager to connect a ${KIND_NOUN[kind]} for`,
      };
    const scopeName = body.scope ?? "personal";
    if (scopeName !== "personal" && scopeName !== "office")
      return invalidRequest("scope is personal or office");
    if (body.app !== undefined && typeof body.app !== "string")
      return invalidRequest("app must be an app name");
    if (body.member !== undefined && typeof body.member !== "string")
      return invalidRequest("member must be a username");
    if (
      body.app !== undefined &&
      body.hosts !== undefined &&
      !(Array.isArray(body.hosts) && body.hosts.length === 0)
    )
      return invalidRequest(
        "a request for an app takes no hosts: the app reads the value from its environment",
      );
    const app = body.app === undefined ? null : deps.appFor(body.app);
    if (body.app !== undefined && !app)
      return {
        ok: false,
        status: 422,
        code: "unknown_app",
        message: "no app has this name",
      };
    // The member whose secrets get the value: the app's owner for an app,
    // else the manager.
    let ownerId: string | undefined;
    if (scopeName === "personal") {
      if (app) {
        if (!app.userId)
          return {
            ok: false,
            status: 409,
            code: "no_app_owner",
            message:
              "this app has no owner, so ask for an office secret instead",
          };
        ownerId = app.userId;
      } else if (!managerId)
        return {
          ok: false,
          status: 409,
          code: "no_member",
          message:
            "this agent has no manager, so ask for an office secret instead",
        };
      else ownerId = managerId;
    }
    // The member who answers: the one named, else the manager for a
    // personal request and every office owner for an office one.
    let answerId: string | undefined;
    if (body.member !== undefined) {
      const member = deps.memberByName(body.member);
      if (!member)
        return {
          ok: false,
          status: 422,
          code: "unknown_member",
          message: "no member has this username",
        };
      const roomId = deps.audience.agentRoomId(agentId);
      if (roomId === null || !deps.audience.canSeeRoom(member.id, roomId))
        return {
          ok: false,
          status: 422,
          code: "member_no_access",
          message: "that member cannot reach this agent's room",
        };
      answerId = member.id;
    } else if (scopeName === "personal") {
      if (!managerId)
        return {
          ok: false,
          status: 409,
          code: "no_manager",
          message: "this agent has no manager, so name a member",
        };
      answerId = managerId;
    }
    // Any member in the room answers a secret or a variable for the
    // manager (task 8956535e): they hold the value, which goes to the
    // manager's secrets or variables.
    const forManager =
      scopeName === "personal" &&
      (kind === "secret" || kind === "variable") &&
      ownerId === managerId;
    // ask.name use "secret" (server/policy/asks.ts).
    const named = askName({
      use: "secret",
      answerSet: answerId !== undefined,
      answerIsOwner: answerId !== undefined && answerId === ownerId,
      forManager,
      answerIsOfficeOwner: () =>
        answerId !== undefined && deps.audience.isOfficeOwner(answerId),
    });
    if (isPolicyFailure(named)) return unchecked(named);
    if (!named)
      return {
        ok: false,
        status: 403,
        code: "member_not_allowed",
        message:
          scopeName === "office"
            ? `only an office owner can save an office ${KIND_NOUN[kind]}`
            : `only the member whose ${KIND_NOUN[kind]}s get the value, or an office owner, can save it; any member answers a secret or variable for this agent's manager`,
      };
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!reason || reason.length > SECRET_REQUEST_REASON_MAX)
      return invalidRequest(
        `reason is required, at most ${SECRET_REQUEST_REASON_MAX} characters`,
      );
    if (hasCredentialShape(reason))
      return invalidRequest("the reason must not hold a credential");
    // The page where the member gets the value (task 0355f4b7).
    if (
      body.link !== undefined &&
      (!outsideLinkFor(body.link) || hasCredentialShape(body.link as string))
    )
      return invalidRequest(
        "link must be an https URL of the page where the member gets the value, with no credential in it",
      );
    const scope: SecretScope =
      ownerId === undefined
        ? { kind: "office" }
        : { kind: "user", userId: ownerId };
    const base = {
      requestId: crypto.randomUUID(),
      scope:
        scopeName === "office" ? ("office" as const) : ("personal" as const),
      reason,
      ...(body.link !== undefined ? { link: body.link as string } : {}),
      ...(ownerId !== undefined ? { ownerUserId: ownerId } : {}),
      // An office request for one owner names them here, never in
      // memberUserId: an older server refuses an office ask with a member,
      // and would set its whole asks file aside after a rollback.
      ...(scopeName === "office" && answerId !== undefined
        ? { answerUserId: answerId }
        : {}),
    };
    let secret: SecretAskRequest;
    if (kind === "secret") {
      const nameError = checkSecretName(body.name);
      if (nameError) return fieldFailure(nameError);
      const name = body.name as string;
      if (hasCredentialShape(name))
        return fieldFailure({ field: "name", reason: "invalid" });
      if (app && isAppReservedSecretName(name))
        return fieldFailure({ field: "name", reason: "reserved" });
      // An app request has no hosts (refused above).
      const hosts = app
        ? { ok: true as const, hosts: [] }
        : checkSecretHosts(body.hosts);
      if (!hosts.ok) return fieldFailure(hosts.error);
      // A proposed token exchange, checked as the store checks it.
      let exchange: ExchangeSpec | undefined;
      if (body.exchange !== undefined) {
        const checked = checkSecretExchange(body.exchange, hosts.hosts);
        if (!checked.ok) return fieldFailure(checked.error);
        exchange = checked.exchange;
      }
      const form = checkSecretForm(body.form ?? { kind: "authorization" }, {
        exchange: exchange !== undefined,
      });
      if (!form.ok) return fieldFailure(form.error);
      // A restored member's secret without a value (task 321e7b8e) is the
      // one name a request may fill.
      if (
        deps.store
          .list(scope)
          .some((secret) => secret.name === name && !secret.needsValue)
      )
        return changeFailure({ ok: false, kind: "exists" });
      if (app && clashes(scope, name, app.name))
        return fieldFailure({ field: "apps", reason: "clash" });
      secret = {
        ...base,
        name,
        hosts: hosts.hosts,
        form: form.form,
        ...(exchange ? { exchange } : {}),
        ...(app ? { app: { name: app.name, createdAt: app.createdAt } } : {}),
      };
    } else if (kind === "variable") {
      const name = body.name;
      if (
        typeof name !== "string" ||
        !isManagedEnvKey(name) ||
        hasCredentialShape(name)
      )
        return invalidRequest("name must be a variable name");
      if (deps.variableExists(scope, name)) return variableExists;
      secret = { ...base, kind, name, ...OLDER_LOADER_FIELDS };
    } else if (kind === "discord-bot") {
      const applicationId = body.applicationId;
      if (
        applicationId !== undefined &&
        (typeof applicationId !== "string" || !DISCORD_ID.test(applicationId))
      )
        return invalidRequest("applicationId must be a Discord id");
      secret = {
        ...base,
        kind,
        name: DISCORD_BOT_NAME,
        ...(applicationId !== undefined ? { applicationId } : {}),
        ...OLDER_LOADER_FIELDS,
      };
    } else if (kind === "telegram-bot") {
      secret = {
        ...base,
        kind,
        name: TELEGRAM_BOT_NAME,
        ...OLDER_LOADER_FIELDS,
      };
    } else {
      const nameError = checkMcpServerName(body.name);
      if (nameError)
        return mcpFailure({ ok: false, kind: "invalid", error: nameError });
      const name = body.name as string;
      if (hasCredentialShape(name))
        return invalidRequest("name must be an MCP server name");
      if (body.secret !== undefined && typeof body.secret !== "string")
        return invalidRequest("secret must be a secret name");
      if (body.oauth !== undefined && body.oauth !== true)
        return invalidRequest("oauth must be true");
      const oauth = body.oauth === true;
      const proposedSecret = body.secret;
      if (oauth && proposedSecret !== undefined)
        return invalidRequest("an OAuth server takes no secret");
      if (body.url !== undefined) {
        // A server that signs in sends a credential: a secret's URL rules.
        const url = checkMcpServerUrl(
          body.url,
          proposedSecret !== undefined || oauth,
        );
        if (!url.ok)
          return mcpFailure({ ok: false, kind: "invalid", error: url.error });
      }
      // The host need not match yet: the member can change the URL.
      if (
        proposedSecret !== undefined &&
        !deps.store.list(scope).some((s) => s.name === proposedSecret)
      )
        return mcpFailure({ ok: false, kind: "secret_not_found" });
      const existing = deps.mcpServer(scope, name);
      if (existing) {
        const failure = mcpFailure({ ok: false, kind: "exists" });
        // The agent may want a new sign-in to it, which is an ask's step.
        return existing.oauth
          ? {
              ...failure,
              message: `${failure.message}: to ask for a new sign-in, open an ask with step ${JSON.stringify({ kind: "mcp-sign-in", name, scope: scopeName })}`,
            }
          : failure;
      }
      secret = {
        ...base,
        kind,
        name,
        ...(body.url !== undefined ? { url: body.url as string } : {}),
        ...(proposedSecret !== undefined ? { secret: proposedSecret } : {}),
        ...(oauth ? { oauth: true as const } : {}),
        ...OLDER_LOADER_FIELDS,
      };
    }
    const { name } = secret;
    const open = openRequests();
    // One open request per secret, variable or server, whichever agent
    // asks: a second ask would put a second form for the same value in front
    // of a member.
    if (
      open.some(
        (e) =>
          e.secret.kind === secret.kind &&
          e.secret.name === name &&
          e.secret.scope === scopeName &&
          (scopeName === "office" ||
            (e.secret.ownerUserId ?? e.memberUserId) === ownerId),
      )
    )
      return {
        ok: false,
        status: 409,
        code: "request_open",
        message: "a request for this secret is open",
      };
    const tooMany: SecretRequestFailure = {
      ok: false,
      status: 409,
      code: "too_many_requests",
      message: `at most ${SECRET_REQUESTS_OPEN_MAX} open requests per agent`,
    };
    if (
      open.filter((e) => e.agentId === agentId).length >=
      SECRET_REQUESTS_OPEN_MAX
    )
      return tooMany;
    // The ask's own bound (all of the agent's asks) answers as this one.
    const made = deps.asks.create({
      agentId,
      ...(scopeName === "personal" ? { memberUserId: answerId } : {}),
      prompt: reason,
      secret,
    });
    if (!made.ok) return tooMany;
    return { ok: true, requestId: secret.requestId };
  }

  return {
    open: (agentId: string, body: unknown) =>
      guarded(() => open(agentId, body)),

    // The agent's manager changed from `fromUserId` (task cf032293): its
    // open personal requests that the old manager owns are withdrawn and
    // opened again for the new one, and each secret a moved app lost is
    // asked for again. A Discord bot request is only withdrawn.
    moveToManager(
      agentId: string,
      fromUserId: string,
      input: {
        moved: { name: string; createdAt: number }[];
        released: { app: string; names: string[] }[];
        reasonFor: (app: string, name: string) => string;
        // The reason of a pass-on card (task 65bfe3a8), in the previous
        // manager's language. Absent: no card.
        passOnReasonFor?: (app: string, name: string) => string;
      },
    ): ManagerMoveRequests {
      const result: ManagerMoveRequests = {
        reopened: [],
        notReopened: [],
        withdrawnBot: false,
        passOn: [],
      };
      const movedApp = (app: { name: string; createdAt: number }) =>
        input.moved.some(
          (m) => m.name === app.name && m.createdAt === app.createdAt,
        );
      // What to ask again: each withdrawn request, then each lost secret
      // no withdrawn request names.
      // `member`: the member the agent named, who holds the value (task
      // 8956535e); the new manager answers when they can no longer.
      const again: {
        name: string;
        app?: string;
        body: Record<string, unknown>;
        member?: string;
      }[] = [];
      // The requests this move withdrew: their pass-on cards close.
      const withdrawn: string[] = [];
      try {
        for (const entry of openRequests()) {
          const request = entry.secret;
          if (
            entry.agentId !== agentId ||
            // A pass-on card is the previous manager's consent of an
            // earlier move: it closes with its pair (task 65bfe3a8).
            request.kind === "pass-on" ||
            request.scope !== "personal" ||
            (request.ownerUserId ?? entry.memberUserId) !== fromUserId ||
            !knownValueRequest(request)
          )
            continue;
          // An app request only for an app that moved: a kept app, or one a
          // third member owns, still reads the old owner's secrets.
          if (
            request.kind === undefined &&
            request.app &&
            !movedApp(request.app)
          )
            continue;
          // An open connect of a Discord bot runs for the old manager.
          if (connecting.has(request.requestId)) continue;
          deps.asks.remove(entry.id, { outcome: "withdrawn" });
          withdrawn.push(request.requestId);
          const body = openBodyOf(request);
          if (body === null) {
            result.withdrawnBot = true;
            continue;
          }
          const named =
            entry.memberUserId !== undefined &&
            entry.memberUserId !== fromUserId
              ? deps.memberName(entry.memberUserId)
              : null;
          again.push({
            name: request.name,
            ...(request.kind === undefined && request.app
              ? { app: request.app.name }
              : {}),
            body,
            ...(named !== null ? { member: named } : {}),
          });
        }
      } catch (err) {
        if (!(err instanceof AsksUnavailableError)) throw err;
        console.error(
          "[secret-requests] the requests of a manager change could not be read",
        );
      }
      for (const { app, names } of input.released)
        for (const name of names)
          if (!again.some((a) => a.app === app && a.name === name))
            again.push({
              name,
              app,
              body: { name, app, reason: input.reasonFor(app, name) },
            });
      closePassOn(withdrawn);
      // The new manager, set before this call.
      const toUserId = deps.agentUserId(agentId);
      for (const { body, member, ...item } of again) {
        let outcome =
          member === undefined
            ? guarded(() => open(agentId, body))
            : guarded(() => open(agentId, { ...body, member }));
        if (
          !outcome.ok &&
          member !== undefined &&
          MEMBER_CODES.has(outcome.code)
        )
          outcome = guarded(() => open(agentId, body));
        if (!outcome.ok) {
          result.notReopened.push({ ...item, code: outcome.code });
          continue;
        }
        result.reopened.push(item);
        // A secret a moved app lost: the previous manager may pass theirs
        // on (task 65bfe3a8). Not when the new manager's request did not
        // open (they hold the name, a clash, ...): the card pairs with it.
        const app = input.moved.find((m) => m.name === item.app);
        if (
          !app ||
          !toUserId ||
          !input.passOnReasonFor ||
          !input.released.some(
            (r) => r.app === app.name && r.names.includes(item.name),
          )
        )
          continue;
        let opened = false;
        try {
          opened = openPassOn(
            agentId,
            fromUserId,
            toUserId,
            app,
            item.name,
            outcome.requestId,
            input.passOnReasonFor(app.name, item.name),
          );
        } catch (err) {
          if (!(err instanceof AsksUnavailableError)) throw err;
        }
        if (opened) result.passOn.push({ name: item.name, app: app.name });
      }
      return result;
    },

    // The member's save: the value, and the hosts and form as the member
    // edited them.
    async save(
      userId: string | null,
      agentId: string,
      requestId: string,
      body: unknown,
      // The caller's audience (askAudienceFor), when it differs from the
      // member's.
      audience?: AskAudienceDeps,
      // Whether a person calls (a browser session or their API token), not
      // an agent: only a person passes a secret on (task 65bfe3a8).
      human = false,
    ): Promise<SecretRequestResult<{ name: string }>> {
      // From the check to the ask's removal nothing awaits, so a decline,
      // a second save or the agent's withdraw cannot slip in between. The
      // one exception is a Discord bot's connect, which marks the request
      // busy until it ends (connectBot).
      const found = guarded(() =>
        answerable(userId, agentId, requestId, audience),
      );
      if (!found.ok) return found;
      if (!isObject(body)) return invalidRequest("the body must be an object");
      const { entry, scope } = found;
      if (connecting.has(requestId)) return busy;
      // A removed member's request waits for their restore (task
      // 321e7b8e): a value saved now would come back with them, set by
      // someone else.
      if (scope.kind === "user" && deps.memberName(scope.userId) === null)
        return {
          ok: false,
          status: 409,
          code: "member_removed",
          message: "the member was removed; restore them before you save",
        };
      const request = entry.secret;
      if (!knownValueRequest(request))
        return {
          ok: false,
          status: 409,
          code: "request_unsupported",
          message: "this server cannot save this request; decline it",
        };
      // A copy of the caller's own saved value (task 8956535e): saved as a
      // typed value, with the source's hosts, form and exchange.
      let answer = body;
      let copied: SavedSecret | undefined;
      if (body.copyFrom !== undefined) {
        const source = copySource(request, scope, userId, human, body);
        if (!source.ok) return source;
        answer = { value: source.value };
        copied = source.secret;
      }
      if (request.kind === "pass-on")
        return passOn({ ...entry, secret: request }, userId, human, body);
      if (request.kind === "discord-bot" || request.kind === "telegram-bot")
        return scope.kind === "user"
          ? connectBot(
              request.kind === "discord-bot" ? "discord" : "telegram",
              entry,
              userId as string,
              scope.userId,
              body,
            )
          : invalidRequest("a bot request is personal");
      if (request.kind !== undefined) {
        const written =
          request.kind === "variable"
            ? writeVariable(scope, request.name, answer)
            : writeMcpServer(scope, request.name, body);
        if (!written.ok) return written;
        closeSaved(entry, userId as string);
        deps.settled(
          agentId,
          requestId,
          "saved",
          savedLine(request.kind, scope, request.name),
          userId as string,
        );
        return { ok: true, name: request.name };
      }
      if (
        !copied &&
        !Object.keys(body).every((k) =>
          ["value", "hosts", "form", "exchange"].includes(k),
        )
      )
        return invalidRequest(
          "the body takes only value, hosts, form, exchange",
        );
      const { name, app } = request;
      if (
        app &&
        body.hosts !== undefined &&
        !(Array.isArray(body.hosts) && body.hosts.length === 0)
      )
        return invalidRequest("a request for an app takes no hosts");
      // The app the request named, still the same registration, and for a
      // member secret still that member's (a member secret goes only to an
      // app its member owns).
      if (app) {
        const live = deps.appFor(app.name);
        if (
          !live ||
          live.createdAt !== app.createdAt ||
          (scope.kind === "user" && live.userId !== scope.userId)
        )
          return {
            ok: false,
            status: 409,
            code: "app_gone",
            message:
              "the app was removed or replaced since the request; decline it",
          };
      }
      // The exchange as the member left it in the form: null removes the
      // proposed one. A copy takes the source's; an app's copy none, as a
      // pass-on (the app reads the value itself).
      const exchange = copied
        ? app
          ? undefined
          : copied.exchange
        : body.exchange === undefined
          ? request.exchange
          : body.exchange;
      const fields = {
        hosts: app
          ? []
          : copied
            ? copied.hosts
            : (body.hosts ?? entry.secret.hosts),
        form: copied
          ? app && copied.exchange
            ? { kind: "authorization" }
            : copied.form
          : (body.form ?? entry.secret.form),
        ...(exchange ? { exchange } : {}),
        ...(app
          ? { apps: [{ name: app.name, createdAt: app.createdAt }] }
          : {}),
      };
      const needsValue = deps.store
        .list(scope)
        .some((secret) => secret.name === name && secret.needsValue);
      const change = needsValue
        ? fillValue(scope, name, answer.value, {
            ...fields,
            exchange: exchange ?? null,
          })
        : deps.store.create(scope, { name, value: answer.value, ...fields });
      if (!change.ok) return changeFailure(change);
      closeSaved(entry, userId as string);
      try {
        await deps.onChanged?.();
      } catch {
        console.error("[secret-requests] the proxy did not take a change");
      }
      deps.settled(
        agentId,
        requestId,
        "saved",
        app
          ? msg("systemEntries.secretRequest.savedForApp", {
              name,
              app: app.name,
            })
          : savedLine("secret", scope, name),
        userId as string,
      );
      return { ok: true, name };
    },

    // The agent withdrew one of its asks (its DELETE): a secret request's
    // pass-on cards close with it (task 65bfe3a8).
    withdrawn(entry: AskEntry): void {
      if (entry.secret) closePassOn([entry.secret.requestId]);
    },

    decline(
      userId: string | null,
      agentId: string,
      requestId: string,
      audience?: AskAudienceDeps,
    ): SecretRequestResult<{ name: string }> {
      return guarded(() => {
        const found = answerable(userId, agentId, requestId, audience);
        if (!found.ok) return found;
        if (connecting.has(requestId)) return busy;
        const { entry } = found;
        const { name } = entry.secret;
        try {
          deps.asks.remove(entry.id, {
            outcome: "declined",
            byUserId: userId as string,
          });
        } catch {
          return requestFailed;
        }
        // A pass-on card's decline leaves its pair open (task 65bfe3a8);
        // the new manager's decline leaves the card.
        deps.settled(
          agentId,
          requestId,
          "declined",
          isPassOn(entry)
            ? msg("systemEntries.secretRequest.passOnDeclined", {
                previous:
                  deps.memberName(
                    entry.secret.ownerUserId ?? (userId as string),
                  ) ??
                  entry.secret.ownerUserId ??
                  (userId as string),
                name,
              })
            : msg("systemEntries.secretRequest.declined", { name }),
          userId as string,
        );
        return { ok: true, name };
      });
    },
  };
}

export type SecretRequests = ReturnType<typeof createSecretRequests>;
