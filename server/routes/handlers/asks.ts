// Ask handlers (internal-docs/asks-design.md).
//
// Agent routes (/api/agents/:id/asks...): the route guard proves the
// token's agent is :id, so an agent reaches only its own list. App routes
// (/api/app/asks...): an app opens asks in the name of its message target
// agent, and reaches only the asks its own registration opened. Member routes
// (/api/asks...): only a member askVisibleTo admits (the member the ask is
// for, or an owner for an office secret request), while that member can
// still reach the agent's room; anyone else gets the same 404 as an unknown
// id. An office owner also reads and answers other members' open asks
// (askShownToOwnerAsOther). A secret request is answered on its own routes
// (secret-requests.ts), never with a reply, a dismiss or a postpone.
//
// A reply, a dismiss or a postpone is a member message to the agent through
// the path a typed message takes, so it wakes or resumes the agent the same
// way and is refused only where a typed message would be. The ask closes after
// the message is accepted; a refused message leaves it open.
//
// The store emits the per-recipient events on commit, so these handlers never
// emit directly. LEAF over the executor, the store and shared types.
//
// This file has the route map. What the routes share is in asks-context.ts, a
// member's answer in asks-answer.ts, a create and an edit in asks-write.ts, and
// the runs a member starts from the card in asks-runs.ts.

import type { ComputerPrompts } from "../../computer-prompts.ts";
import type { StepAsks, StepRoute, StepRun } from "../../step-asks.ts";
import type { MessagingAskingReplies } from "../../messaging/replies.ts";
import type { LogMessage } from "../../../shared/i18n/log-message.ts";
import type { AskRunResult } from "../../ask-command-runner.ts";
import {
  ASK_HISTORY_LIMIT_DEFAULT,
  ASK_HISTORY_LIMIT_MAX,
  type AskHistory,
} from "../../ask-history.ts";
import { ok, fail, noContent, file, type RouteHandler } from "../executor.ts";
import { downloadHeader } from "../../mime-types.ts";
import { actsForAgent, type Identity } from "../../identity/index.ts";
import type { CommandRunRefusal } from "../../identity/member-reach.ts";
import type {
  AskEntry,
  AskStep,
  InstructionsScope,
} from "../../../shared/types.ts";
import type {
  CommandCheck,
  EditFileCheck,
  ReadFileCheck,
} from "../../affordance-checks.ts";
import type { AskReadFileCopy } from "../../agent-affordances.ts";
import type { UserSendAcceptance } from "../../internal-types.ts";
import { isPolicyFailure } from "../../policy/schedules.ts";
import { askAgentId, type AskStore } from "../../asks.ts";
import { AsksUnavailableError } from "../../ask-persistence.ts";
import {
  askShownToOwnerAsOther,
  askVisibleTo,
  type AskAudienceDeps,
} from "../../ask-audience.ts";
import { askAgentWire, askMemberWire } from "../../ask-wire.ts";
import { type HandlerResult, askHandlerContext } from "./asks-context.ts";
import { askAnswers } from "./asks-answer.ts";
import { askWrites } from "./asks-write.ts";
import { askRuns } from "./asks-runs.ts";

export interface AsksDeps {
  store: AskStore;
  // Whether a sudo run of the agent holds its sudo requests (task
  // 43a28eed): from sudo's password check to the run's end, and a row a stop
  // left holds its own request until the boot's recover (task 5cb34bef).
  // The agent's withdraw of a sudo request waits for it.
  sudoRunInProgress?(agentId: string, requestId: string): boolean;
  // Computer prompt cards (task 1557fc23, server/computer-prompts.ts): the
  // member's answer. Absent: the route answers 404.
  computerPrompts?: Pick<ComputerPrompts, "answer">;
  // The agent withdrew a secret request (task 65bfe3a8): its pass-on cards
  // close with it.
  onSecretWithdrawn?(entry: AskEntry): void;
  // An ask an agent opened to a member is the agent writing first: a member
  // with a permission pack may then reply to it (agentManager.recordMemberHeardFrom).
  recordMemberHeardFrom?(userId: string, agentId: string): void;
  // The closed asks (task ff590b5e): getAsk falls back to them, and the
  // history route lists them.
  history: AskHistory;
  // The agent as it is now, or null when it is gone.
  agent(agentId: string): {
    roomId: string;
    managerUserId: string | null;
    sessionId?: string | null;
  } | null;
  // The calling app as it is now: its registration time, its owner and the
  // agent its messages go to (the configured target, else its creator; null
  // when it has neither). Null when the app is gone.
  app(appName: string): {
    createdAt: number;
    ownerUserId: string | null;
    targetAgentId: string | null;
  } | null;
  // A member by username (case-insensitive), or null.
  memberByName(name: string): { id: string; name: string } | null;
  // A member's username, or null when the record is gone.
  memberName(userId: string): string | null;
  // Whether a member can reach a room.
  memberCanSeeRoom(userId: string, roomId: string): boolean;
  // Whether a member hides a room from their view (task 9461c464).
  memberRoomHidden(userId: string, roomId: string): boolean;
  // Who may save an ask's suggested rule (task 4898c572), for the member
  // wire (AskAudienceDeps.canWriteInstructions). Absent: nobody.
  canWriteInstructions?: AskAudienceDeps["canWriteInstructions"];
  // What a break-out from an app's sandbox reaches, for the member wire
  // (AskAudienceDeps.appOsUser).
  appOsUser?: AskAudienceDeps["appOsUser"];
  // The servers of the card for lost MCP sign-ins, for the member wire.
  mcpSignInsOf?: AskAudienceDeps["mcpSignInsOf"];
  // The lines of the owners' two list cards of company sign-in, for the member
  // wire.
  companyLines?: AskAudienceDeps["companyLines"];
  // Every member who reaches a room.
  roomMemberIds(roomId: string): string[];
  isOfficeOwner(userId: string): boolean;
  // Whether the caller can read the agent's logs (logSearchAccess): the reach
  // of asks.get, a read of any agent's ask by its id.
  canReadAgentLogs(identity: Identity, agentId: string): boolean;
  // Step asks (task c71cb60f): the check of a create's or an edit's `step`,
  // and whether an open ask's step is done.
  steps: Pick<StepAsks, "check" | "isStepDone">;
  // The action of a step the member runs from the card (task e3d1bc63): the
  // step's route now (or why it cannot run: its target is gone), null for a
  // step with a link, and its in-process run through the executor as the
  // caller. Absent in leaf tests: no step runs.
  stepRuns?: {
    // `memberUserId`: the member the ask is for, who runs it;
    // `callerSessionIdHash` their session, which a sign-out ends last;
    // `pick` the body of the Apply (the chat of a whatsapp-route step).
    routeOf(
      step: AskStep,
      memberUserId: string,
      callerSessionIdHash?: string,
      pick?: unknown,
    ): StepRun | null;
    // Closes the ask of a done step whose result the member saw (task
    // 34574d6e), or why not. Absent in leaf tests: no ask is held.
    closeSeen?: StepAsks["closeSeen"];
    dispatch(
      identity: Identity,
      route: StepRoute,
      // `resolveAgain` the Run request's credential read again, so a
      // sign-out while the route waits applies.
      opts: {
        askId: string;
        callerSessionIdHash?: string;
        resolveAgain: () => Identity | null;
      },
    ): Promise<{ status: number; body: unknown }>;
  };
  // The member's Run of an ask's command (task c3b91695). Absent in leaf
  // tests that do not run commands: the route answers 409 not_runnable.
  commandRuns?: {
    // Why the caller may not run the agent's commands now, or null:
    // terminal_forbidden where the terminal panel would refuse the caller
    // (a member pack, an agent the caller cannot see), member_reach for a
    // member with their own OS user on an agent that is not theirs
    // (server/identity/member-reach.ts), agent_limited for an
    // agent below Standard access.
    refusal(identity: Identity, agentId: string): CommandRunRefusal | null;
    // Starts the command in the agent's terminal environment; rejects when
    // it cannot start.
    start(
      agentId: string,
      command: string,
    ): Promise<{ done: Promise<AskRunResult> }>;
    // An office notice to the agent from the member who ran the command, as
    // a sudo run's result is told, and `line` in the agent's chat.
    notify(
      agentId: string,
      text: string,
      from: { askId: string; memberUserId: string; line: LogMessage },
    ): void;
    now(): number;
  };
  // An ask's chat affordances: the chat's checks, paths against the agent's
  // cwd, and the copy of a read file. Null when the agent is gone.
  affordances: {
    checkCommand(raw: string): CommandCheck;
    probeEditFile(
      agentId: string,
      rawPath: string,
    ): Promise<EditFileCheck | null>;
    probeReadFile(
      agentId: string,
      rawPath: string,
      opts?: { capped?: boolean },
    ): Promise<ReadFileCheck | null>;
    copyReadFile(
      agentId: string,
      absPath: string,
    ): Promise<AskReadFileCopy | null>;
    // A file the ask references in place, served as the host of the
    // agent's manager reads it: the office's file response for an office
    // agent, the runner's stream for an isolated member's. Null when the
    // agent is gone.
    serveInPlace(
      agentId: string,
      path: string,
      contentType: string,
      headers: Record<string, string>,
      req: Request,
    ): Promise<HandlerResult | null>;
  };
  // A file in the agent's files dir (an ask's copy), or null when it is
  // gone. getFilePath owns path traversal.
  filePath(agentId: string, filename: string): string | null;
  // The served file's headers, as agents.getFile sends them.
  contentTypeFor(filename: string): string;
  untrustedFileHeaders(): Record<string, string>;
  // Deliver the member's message to the agent, carrying the ask. Resolves
  // at the acceptance decision, as a typed member message does.
  deliver(
    identity: Identity,
    entry: AskEntry,
    text: string,
    opts: {
      dismissed: boolean;
      // A simplify request: the ask stays open.
      simplify?: boolean;
      // The member withdrew a simplify request: the ask stays open.
      simplifyUndone?: boolean;
      // The member put the ask off (task 1466ea8b): it closes.
      postponed?: boolean;
      device: string | undefined;
      // "... and automate" (task 33891b5b): the member's words for the rule.
      automate?: string;
      // The rule stage (task 1b4dfa91): a rewrite request for a change of
      // this proposed line, or a dismiss that does not want the rule.
      ruleChange?: string;
      ruleDeclined?: boolean;
      // The agent's suggested rule, saved before this answer (task 4898c572).
      ruleSaved?: { scope: InstructionsScope; line: string };
      // The ask's answering mark (task 3d7c839e): rides on the AskRef.
      answerId?: string;
      // The answerer as they are now (the request's credential read again,
      // when there is a request), or the refusal when they may no longer
      // answer the ask (its audience, read live). A token's answer waits for
      // the token store lock: it is read there, right before the send.
      answererNow: () =>
        | { ok: true; identity: Identity }
        | Extract<UserSendAcceptance, { ok: false }>;
    },
  ): Promise<UserSendAcceptance>;
  // Whether the answer `answerId` to the ask reached the agent: its chat or
  // queue carries it (agentManager.askAnswerReached, task 3d7c839e). Read
  // when a delivery throws. Stub signature from the reviewer; the worker
  // owns the wiring.
  askAnswerReached?(agentId: string, askId: string, answerId: string): boolean;
  // Messaging reply drafts (WhatsApp, task d03a61d8; Discord, task
  // 7fd44c30): only the route's member, signed in, answers one, and a Send
  // answer sends it before the agent is told. Absent in leaf tests.
  messaging?: Pick<MessagingAskingReplies, "answer">;
}

// The query of the history route (filter `member`) or the log route (filter
// `askId`), or null when it is refused: only that filter, before and limit,
// the numbers as whole numbers, limit 1 to ASK_HISTORY_LIMIT_MAX.
function parsePageQuery(
  query: URLSearchParams,
  filterKey: "member" | "askId",
): { filter?: string; before?: number; limit: number } | null {
  const out: { filter?: string; before?: number; limit: number } = {
    limit: ASK_HISTORY_LIMIT_DEFAULT,
  };
  for (const key of query.keys())
    if (key !== filterKey && key !== "before" && key !== "limit") return null;
  const filter = query.get(filterKey);
  if (filter !== null) out.filter = filter;
  for (const key of ["before", "limit"] as const) {
    const value = query.get(key);
    if (value === null) continue;
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
      return null;
    out[key] = Number(value);
  }
  if (out.limit < 1 || out.limit > ASK_HISTORY_LIMIT_MAX) return null;
  return out;
}

function guarded(handler: RouteHandler): RouteHandler {
  return async (ctx) => {
    try {
      return await handler(ctx);
    } catch (err) {
      if (err instanceof AsksUnavailableError)
        return fail(500, "asks_unavailable", err.message);
      throw err;
    }
  };
}

export function askHandlers(deps: AsksDeps): Record<string, RouteHandler> {
  const { store } = deps;
  const context = askHandlerContext(deps);
  const {
    delivering,
    wire,
    closedWire,
    logWire,
    audienceFor,
    own,
    read,
    readableBy,
    unchecked,
    serveReference,
    notFound,
    computerPrompt,
    answerOnItsWay,
  } = context;
  const answers = askAnswers(deps, context);
  const {
    answer,
    ackPage,
    setPriority,
    simplify,
    rewrite,
    postpone,
    simplifyUndo,
  } = answers;
  const { create, edit } = askWrites(deps, context);
  const { computerAnswer, runAction, runCommand } = askRuns(
    deps,
    context,
    answers,
  );

  // The calling app as it is now, or null when it is gone (the token outlived
  // the record by a moment).
  const callerApp = (identity: Identity) => {
    const appName = identity.appName;
    if (identity.scope !== "app" || !appName) return null;
    const app = deps.app(appName);
    return app ? { appName, ...app } : null;
  };
  const appGone = () =>
    fail(404, "not_found", "this app is no longer registered");
  // The name AND the registration: a later app with a reused name never
  // reaches an earlier one's asks, which stay open on their agent.
  const openedBy = (
    entry: AskEntry,
    app: { appName: string; createdAt: number },
  ): boolean =>
    entry.app?.name === app.appName && entry.app.createdAt === app.createdAt;
  const appOwn = (
    app: { appName: string; createdAt: number },
    id: string,
  ): AskEntry | null => {
    const entry = store.get(id);
    return entry && openedBy(entry, app) ? entry : null;
  };

  return {
    "asks.runAction": guarded(runAction),
    "asks.computerAnswer": guarded(computerAnswer),
    "asks.runCommand": guarded(runCommand),
    "agents.createAsk": guarded((ctx) =>
      create(
        (ctx.body ?? {}) as Record<string, unknown>,
        () => {
          const agent = deps.agent(ctx.params.id);
          return agent
            ? {
                ok: true,
                agentId: ctx.params.id,
                agent,
                manager: agent.managerUserId,
              }
            : { ok: false, result: fail(404, "not_found", "No such agent.") };
        },
        ctx.form === "text",
      ),
    ),

    "agents.listAsks": guarded((ctx) =>
      ok(store.listForAgent(ctx.params.id).map(wire)),
    ),

    "agents.getAsk": guarded((ctx) => {
      const ask = read(ctx.params.askId, ctx.params.id);
      return ask ? ok(ask) : notFound();
    }),

    // A read file of the agent's own ask, open or closed (task a5fb19fa):
    // only a filename the ask lists. A copy is served from the agent's files
    // dir, a reference as asks.getFile serves it. The prune does not keep a
    // closed ask's copies, so they can be gone.
    "agents.getAskFile": guarded(async (ctx) => {
      const { id: agentId, askId, filename } = ctx.params;
      const entry =
        own(agentId, askId) ?? deps.history.get(agentId, askId)?.entry ?? null;
      const ref = entry?.readFiles?.find((f) => f.filename === filename);
      const noFile = () => fail(404, "not_found", "No such file in this ask.");
      if (!entry || !ref) return noFile();
      if (ref.path !== undefined)
        return (
          (await serveReference(entry, ref, ctx.query, ctx.req)) ?? noFile()
        );
      const path = deps.filePath(agentId, filename);
      if (!path) return noFile();
      return file(path, deps.contentTypeFor(filename), {
        ...deps.untrustedFileHeaders(),
        ...downloadHeader(ctx.query, filename),
      });
    }),

    // Any agent's ask by its id, open or closed, for a caller with the reach
    // of that agent's logs.
    "asks.get": guarded((ctx) => {
      const ask = read(ctx.params.askId);
      if (!ask) return notFound();
      // An ask with no agent has no logs: whoever may answer it reads it,
      // open or closed.
      if (askAgentId(ask) === null) {
        const entry =
          store.get(ask.id) ?? deps.history.getById(ask.id)?.entry ?? null;
        const seen = audienceFor(ctx.identity);
        return entry &&
          (askVisibleTo(entry, ctx.identity.userId, seen) ||
            askShownToOwnerAsOther(entry, ctx.identity.userId, seen))
          ? ok(ask)
          : notFound();
      }
      return deps.canReadAgentLogs(ctx.identity, ask.agentId)
        ? ok(ask)
        : notFound();
    }),

    "agents.editAsk": guarded((ctx) =>
      edit((ctx.body ?? {}) as Record<string, unknown>, ctx.params.askId, () =>
        own(ctx.params.id, ctx.params.askId),
      ),
    ),

    "agents.deleteAsk": guarded((ctx) => {
      const entry = own(ctx.params.id, ctx.params.askId);
      if (!entry) return notFound();
      if (entry.computer) return computerPrompt();
      if (delivering.has(entry.id)) return answerOnItsWay();
      if (
        entry.sudo &&
        deps.sudoRunInProgress?.(entry.agentId, entry.sudo.requestId)
      )
        return fail(
          409,
          "run_in_progress",
          "A sudo command of this agent is running. Try again when it ends.",
        );
      if (!store.remove(ctx.params.askId, { outcome: "withdrawn" }))
        return notFound();
      if (entry.secret) deps.onSecretWithdrawn?.(entry);
      return noContent();
    }),

    // The agent's closed asks, for any caller with the reach of its logs
    // (task ff590b5e). The agent may be killed: no live agent is required.
    "agents.askHistory": guarded((ctx) => {
      const query = parsePageQuery(ctx.query, "member");
      if (!query)
        return fail(
          400,
          "invalid_query",
          `the query takes member, before (a nextBefore) and limit (1 to ${ASK_HISTORY_LIMIT_MAX})`,
        );
      let memberUserId: string | undefined;
      if (query.filter !== undefined) {
        const member = deps.memberByName(query.filter);
        if (!member)
          return fail(
            422,
            "unknown_member",
            `No member named ${query.filter}.`,
          );
        memberUserId = member.id;
      }
      const page = deps.history.list(ctx.params.id, {
        limit: query.limit,
        ...(memberUserId !== undefined ? { memberUserId } : {}),
        ...(query.before !== undefined ? { before: query.before } : {}),
      });
      return ok({
        asks: page.items.map(closedWire),
        nextBefore: page.nextBefore,
      });
    }),

    // The agent's ask log (task 302e7ea4), with the history's reach: every
    // event of its asks, open or closed, newest first.
    "agents.askEvents": guarded((ctx) => {
      const query = parsePageQuery(ctx.query, "askId");
      if (!query)
        return fail(
          400,
          "invalid_query",
          `the query takes askId, before (a nextBefore) and limit (1 to ${ASK_HISTORY_LIMIT_MAX})`,
        );
      const page = deps.history.listEvents(ctx.params.id, {
        limit: query.limit,
        ...(query.filter !== undefined ? { askId: query.filter } : {}),
        ...(query.before !== undefined ? { before: query.before } : {}),
      });
      return ok({
        events: page.items.map(logWire),
        nextBefore: page.nextBefore,
      });
    }),

    "asks.appCreate": guarded((ctx) => {
      const app = callerApp(ctx.identity);
      if (!app) return appGone();
      return create(
        (ctx.body ?? {}) as Record<string, unknown>,
        (body) => {
          // A step is an agent's flow: the agent completes it.
          if (body.step !== undefined)
            return {
              ok: false,
              result: fail(
                400,
                "invalid_request",
                "an app cannot open a step ask",
              ),
            };
          if (!app.targetAgentId)
            return {
              ok: false,
              result: fail(
                409,
                "no_target",
                "this app was not registered by an agent, so no agent can receive the answer",
              ),
            };
          const agent = deps.agent(app.targetAgentId);
          if (!agent)
            return {
              ok: false,
              result: fail(
                404,
                "target_gone",
                "this app's message target no longer exists; its owner must point it at a live agent",
              ),
            };
          // As a chosen message target: only with a live owner agent.
          if (
            (body.member !== undefined || body.room !== undefined) &&
            !actsForAgent(ctx.identity)
          )
            return {
              ok: false,
              result: fail(
                403,
                "forbidden",
                "this app has no live owner agent, so its asks go to its owner only",
              ),
            };
          if (
            body.member === undefined &&
            body.room === undefined &&
            !app.ownerUserId
          )
            return {
              ok: false,
              result: fail(
                409,
                "no_owner",
                "this app has no owner to receive the ask",
              ),
            };
          return {
            ok: true,
            agentId: app.targetAgentId,
            agent,
            manager: app.ownerUserId,
            app: { name: app.appName, createdAt: app.createdAt },
          };
        },
        ctx.form === "text",
      );
    }),

    "asks.appList": guarded((ctx) => {
      const app = callerApp(ctx.identity);
      if (!app) return appGone();
      return ok(
        store
          .listAll()
          .filter((entry) => openedBy(entry, app))
          .map(wire),
      );
    }),

    "asks.appGet": guarded((ctx) => {
      const app = callerApp(ctx.identity);
      if (!app) return appGone();
      const entry = appOwn(app, ctx.params.askId);
      return entry ? ok(wire(entry)) : notFound();
    }),

    "asks.appEdit": guarded((ctx) => {
      const app = callerApp(ctx.identity);
      if (!app) return appGone();
      return edit(
        (ctx.body ?? {}) as Record<string, unknown>,
        ctx.params.askId,
        () => appOwn(app, ctx.params.askId),
        { app: app.appName },
      );
    }),

    "asks.appDelete": guarded((ctx) => {
      const app = callerApp(ctx.identity);
      if (!app) return appGone();
      if (!appOwn(app, ctx.params.askId)) return notFound();
      if (delivering.has(ctx.params.askId)) return answerOnItsWay("app");
      return store.remove(ctx.params.askId, {
        outcome: "withdrawn",
        app: app.appName,
      })
        ? noContent()
        : notFound();
    }),

    "asks.list": guarded((ctx) => {
      const userId = ctx.identity.userId;
      if (!userId) return ok([]);
      const seen = audienceFor(ctx.identity);
      return ok(
        store
          .listAll()
          .filter((entry) => askVisibleTo(entry, userId, seen))
          .map((entry) =>
            askMemberWire(entry, (id) => deps.memberName(id), seen, userId),
          ),
      );
    }),

    "asks.listOthers": guarded((ctx) => {
      const userId = ctx.identity.userId;
      const seen = audienceFor(ctx.identity);
      if (!userId || !seen.isOfficeOwner(userId))
        return fail(
          403,
          "forbidden",
          "Only an office owner can list other members' asks.",
        );
      return ok(
        store
          .listAll()
          .filter((entry) => askShownToOwnerAsOther(entry, userId, seen))
          .map((entry) =>
            askAgentWire(entry, (id) => deps.memberName(id), seen, userId),
          ),
      );
    }),

    "asks.reply": guarded(answer(false)),
    "asks.dismiss": guarded(answer(true)),
    "asks.simplify": guarded(simplify),
    "asks.rewrite": guarded(rewrite),
    "asks.postpone": guarded(postpone),
    "asks.ack": guarded(ackPage),
    "asks.setPriority": guarded(setPriority),
    "asks.simplifyUndo": guarded(simplifyUndo),
    // A file the ask references where it is, for the ask's member. An office
    // owner gets the file of another member's ask too.
    "asks.getFile": guarded(async (ctx) => {
      const entry = readableBy(ctx.identity, ctx.params.askId);
      if (isPolicyFailure(entry)) return unchecked(entry);
      const ref = entry?.readFiles?.find(
        (f) => f.filename === ctx.params.filename && f.path !== undefined,
      );
      return (
        (entry &&
          ref &&
          (await serveReference(entry, ref, ctx.query, ctx.req))) ??
        fail(404, "not_found", "No such file in an open ask.")
      );
    }),
  };
}
