// Agent-built apps, and the routes an app's own token calls.

import {
  ASK_CREATE_PLAIN_TEXT_PARAMS,
  ASK_EDIT_PLAIN_TEXT_PARAMS,
} from "../../../shared/plain-text-form.ts";
import type {
  AffordanceReadFileReq,
  AppWidgetStatus,
  AskCreateReq,
  AskEditReq,
  AskAgentWire,
  AppLogsRes,
  AppMessageReq,
  AppPublishReq,
  AppRegisterReq,
  AppUpdateReq,
  AppListWire,
  AppWire,
} from "../../../shared/contract-shapes.ts";
import { resourceTargets, namedResource, selectedTargets } from "../audit.ts";
import type { AppMessagesReq } from "../../../shared/message-log.ts";
import type { PagerEntry } from "../../../shared/types.ts";
import {
  type RouteDef,
  defineRoute,
  cap,
  authn,
  member,
  type NoContent,
  type AgentMessageAck,
} from "../route-def.ts";

export const APP_ROUTES: readonly RouteDef[] = [
  // The app sign-in mint (server/app-auth.ts): a signed-in member's browser
  // gets a single-use code for one app hostname. Cookie users only.
  defineRoute<void, unknown>({
    opId: "apps.mintSignIn",
    method: "GET",
    path: "/auth/app",
    // The handler reads them from the request's address (server/app-auth.ts).
    query: ["app", "r", "mode", "registration"],
    auth: member(authn("userScope")),
    tokenArea: { area: "apps", level: "write" },
    emits: [],
  }),

  // The registry: register an app by name, isomux allocates the port. Ownership
  // is the USER's, so reads/deletes are owner-or-office-owner - the cronjob
  // rule, cronjobs being the precedent for "a thing isomux runs that is not an
  // agent". apps.list has no :name to gate on and is filtered per-caller in the
  // handler. The mutating routes emit a per-recipient app delta; the reads emit
  // nothing, and the Apps tab fetches the list when it opens.
  defineRoute<void, AppListWire[]>({
    opId: "apps.list",
    method: "GET",
    path: "/api/apps",
    auth: cap("app:read", "operationalAuthenticated"),
    tokenArea: { area: "apps", level: "read" },
    emits: [],
  }),
  defineRoute<void, AppWidgetStatus>({
    opId: "apps.widget",
    method: "GET",
    path: "/api/apps/:name/widget",
    query: ["registration"],
    auth: cap("app:read", "memberScope"),
    tokenArea: { area: "apps", level: "read" },
    emits: [],
  }),
  // The manifest the app's short-link page links (crossorigin
  // use-credentials, so the member's cookie comes with it).
  defineRoute<void, Uint8Array>({
    opId: "apps.manifest",
    method: "GET",
    path: "/api/apps/:name/manifest",
    auth: cap("app:read", "memberScope"),
    tokenArea: { area: "apps", level: "read" },
    emits: [],
  }),
  defineRoute<void, AppWire>({
    opId: "apps.get",
    method: "GET",
    path: "/api/apps/:name",
    auth: cap("app:read", "appOwnerOrOfficeOwner(name)"),
    tokenArea: { area: "apps", level: "read" },
    emits: [],
  }),
  // The thumbnail is served to everyone who can see the app, as the list is:
  // operationalAuthenticated here, and the handler checks visibility so that a
  // caller who cannot see the app gets the same 404 as for an unknown name.
  defineRoute<void, Uint8Array>({
    opId: "apps.getThumbnail",
    method: "GET",
    path: "/api/apps/:name/thumbnail",
    query: ["v"],
    auth: cap("app:read", "operationalAuthenticated"),
    tokenArea: { area: "apps", level: "read" },
    emits: [],
  }),
  // A raw PNG, JPEG or WebP body, or JSON {path} from an agent, so the
  // executor leaves the body to the handler (body: "binary").
  defineRoute<Uint8Array | AffordanceReadFileReq, AppWire>({
    opId: "apps.setThumbnail",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/apps/:name/thumbnail",
    auth: cap("app:write", "appOwnerOrOfficeOwner(name)"),
    tokenArea: { area: "apps", level: "write" },
    emits: ["app_upserted"],
    body: "binary",
  }),
  defineRoute<AppRegisterReq, AppWire>({
    opId: "apps.register",
    audit: { owner: "executor", targets: namedResource },
    method: "POST",
    path: "/api/apps",
    // hasOwningUser, not bare `authenticated`: an app must belong to a user, and
    // an agent token can carry a null userId. See the guard for why an ownerless
    // app is worse than a refusal.
    auth: cap("app:write", "and(operationalAuthenticated,hasOwningUser)"),
    tokenArea: { area: "apps", level: "write" },
    emits: ["app_upserted"],
  }),
  // The mutable fields are the ones in AppUpdateReq. Name and port are
  // the app's address for as long as it lives, so there is no verb for them
  // anywhere.
  defineRoute<AppUpdateReq, AppWire>({
    opId: "apps.update",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/apps/:name",
    auth: cap("app:write", "appOwnerOrOfficeOwner(name)"),
    tokenArea: { area: "apps", level: "write" },
    emits: ["app_upserted"],
  }),
  defineRoute<void, NoContent>({
    opId: "apps.delete",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/apps/:name",
    auth: cap("app:write", "appOwnerOrOfficeOwner(name)"),
    tokenArea: { area: "apps", level: "write" },
    emits: ["app_deleted"],
  }),
  defineRoute<void, AppLogsRes>({
    opId: "apps.logs",
    method: "GET",
    path: "/api/apps/:name/logs",
    query: ["lines"],
    auth: cap("app:read", "appOwnerOrOfficeOwner(name)"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),
  // The recovery verbs. app:write rather than app:read because they change what
  // is running on the box, and an app that has come to rest in `failed` has no
  // other cure than DELETE, which costs it its port and its data directory.
  defineRoute<void, AppWire>({
    opId: "apps.start",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/apps/:name/start",
    auth: cap("app:write", "appOwnerOrOfficeOwner(name)"),
    tokenArea: { area: "apps", level: "write" },
    emits: ["app_upserted"],
  }),
  defineRoute<void, AppWire>({
    opId: "apps.stop",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/apps/:name/stop",
    auth: cap("app:write", "appOwnerOrOfficeOwner(name)"),
    tokenArea: { area: "apps", level: "write" },
    emits: ["app_upserted"],
  }),
  defineRoute<void, AppWire>({
    opId: "apps.restart",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/apps/:name/restart",
    auth: cap("app:write", "appOwnerOrOfficeOwner(name)"),
    tokenArea: { area: "apps", level: "write" },
    emits: ["app_upserted"],
  }),
  defineRoute<void, AppWire>({
    opId: "apps.reload",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/apps/:name/reload",
    auth: cap("app:write", "appOwnerOrOfficeOwner(name)"),
    tokenArea: { area: "apps", level: "write" },
    emits: ["app_upserted"],
  }),
  // One shared flag per app; start and restart clear it.
  defineRoute<void, AppWire>({
    opId: "apps.archive",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/apps/:name/archive",
    auth: cap("app:write", "appOwnerOrOfficeOwner(name)"),
    tokenArea: { area: "apps", level: "write" },
    emits: ["app_upserted"],
  }),
  defineRoute<void, AppWire>({
    opId: "apps.unarchive",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/apps/:name/unarchive",
    auth: cap("app:write", "appOwnerOrOfficeOwner(name)"),
    tokenArea: { area: "apps", level: "write" },
    emits: ["app_upserted"],
  }),

  // Opens the app to anyone with its address, after its move into the sandbox
  // (server/app-public.ts). user:admin admits browser sessions only: an agent
  // asks for it with an app-public ask. Unpublish is for all who manage it.
  defineRoute<AppPublishReq, AppWire>({
    opId: "apps.publish",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/apps/:name/publish",
    auth: cap("user:admin", "officeOwner"),
    tokenArea: { area: "apps", level: "write" },
    emits: ["app_upserted"],
  }),
  defineRoute<void, AppWire>({
    opId: "apps.unpublish",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/apps/:name/unpublish",
    auth: cap("app:write", "appOwnerOrOfficeOwner(name)"),
    tokenArea: { area: "apps", level: "write" },
    emits: ["app_upserted"],
  }),

  // Singular `/api/app` on purpose: everything under /api/apps/:name is the
  // OWNER's management surface, and this is one of the three routes only an
  // app reaches. It carries no :name - the token says which app is speaking.
  // An optional body targetAgentId picks another recipient, for an app with a
  // live owner agent. The whole-table parity test in routes-table-apps.test.ts pins
  // what else an app reaches.
  defineRoute<AppMessageReq, AgentMessageAck>({
    opId: "apps.sendMessage",
    audit: {
      owner: "executor",
      targets: selectedTargets({ result: ["messageId"] }),
    },
    method: "POST",
    path: "/api/app/message",
    // app:message is held by APP scope alone, so the capability already excludes
    // every other caller; appScope is the second, independent fact (see the
    // guard).
    auth: cap("app:message", "appScope"),
    emits: ["log_entry"],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  // The app reports its messages and how it is, for its owner's Messages page.
  // It wakes no agent.
  defineRoute<AppMessagesReq, NoContent>({
    opId: "apps.reportMessages",
    audit: {
      owner: "none",
      reason: "an app reports each minute; the message log holds the result",
    },
    method: "POST",
    path: "/api/app/messages",
    auth: cap("app:message", "appScope"),
    emits: ["messages_changed"],
  }),
  // The app raises and resolves its own pages (internal-docs/pager-design.md),
  // so a health app can page when the agent it would message is down. Source
  // and target come from the token and the registry, as for the message route.
  // pager:raise is also an agent capability, so appScope is what keeps agents
  // off these routes.
  defineRoute<{ title: string; body?: string; key?: string }, PagerEntry>({
    opId: "pager.appRaise",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/app/pager",
    auth: cap("pager:raise", "appScope"),
    tokenArea: { area: "pager", level: "write" },
    emits: ["ask_upserted", "others_ask_upserted"],
  }),
  defineRoute<{ id?: string; key?: string }, PagerEntry>({
    opId: "pager.appResolve",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/app/pager/resolve",
    auth: cap("pager:raise", "appScope"),
    tokenArea: { area: "pager", level: "write" },
    emits: ["ask_removed", "others_ask_removed"],
  }),
  // The app opens asks in the name of its message target agent
  // (internal-docs/asks-design.md, "App asks"): the ask is that agent's, and
  // the member's answer goes to it. The app reaches only the asks its own
  // registration opened, wherever its target has moved since.
  defineRoute<AskCreateReq, AskAgentWire>({
    opId: "asks.appCreate",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/app/asks",
    auth: cap("app:ask", "appScope"),
    plainText: { params: ASK_CREATE_PLAIN_TEXT_PARAMS },
    emits: ["ask_upserted", "others_ask_upserted"],
  }),
  defineRoute<void, AskAgentWire[]>({
    opId: "asks.appList",
    method: "GET",
    path: "/api/app/asks",
    auth: cap("app:ask", "appScope"),
    emits: [],
  }),
  defineRoute<void, AskAgentWire>({
    opId: "asks.appGet",
    method: "GET",
    path: "/api/app/asks/:askId",
    auth: cap("app:ask", "appScope"),
    emits: [],
  }),
  defineRoute<AskEditReq, AskAgentWire>({
    opId: "asks.appEdit",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/app/asks/:askId",
    auth: cap("app:ask", "appScope"),
    plainText: { params: ASK_EDIT_PLAIN_TEXT_PARAMS },
    emits: ["ask_upserted", "others_ask_upserted"],
  }),
  defineRoute<void, NoContent>({
    opId: "asks.appDelete",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/app/asks/:askId",
    auth: cap("app:ask", "appScope"),
    emits: ["ask_removed", "others_ask_removed"],
  }),
];
