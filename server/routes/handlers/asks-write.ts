// The create and the edit of an ask.

import type { StepCheck } from "../../step-asks.ts";
import { ok, created, fail } from "../executor.ts";
import { randomUUID } from "crypto";
import { basename, extname } from "path";
import { mimeTypeForFilename } from "../../mime-types.ts";
import {
  ASK_TAGS,
  automateOffered,
  isValidPriority,
  type AskEntry,
  type AskReadFile,
  type AskStep,
  type InstructionsScope,
  type TaskPriority,
} from "../../../shared/types.ts";
import {
  MAX_READ_FILE_BYTES,
  readFileRefusal,
  TERMINAL_COMMAND_MAX_LEN,
  type CommandCheck,
  type PathRefusal,
} from "../../affordance-checks.ts";
import {
  askAgentId,
  ASK_AFFORDANCE_KEYS,
  ASK_AFFORDANCES_MAX,
  ASK_MAX_OPEN_PER_AGENT,
  ASK_PAGES_MAX_OPEN_PER_SOURCE,
  ASK_PROMPT_MAX,
  ASK_RULE_LINE_MAX,
  type AskAffordanceEdit,
  type AskAffordances,
  checkOptions,
  checkRecommended,
  checkPromptField,
} from "../../asks.ts";
import {
  askMemberIds,
  askRoomAudience,
  ASK_MEMBERS_MAX,
  instructionsLineFault,
} from "../../ask-audience.ts";
import {
  AGENT_LINK_PREFIX,
  OFFICE_LINK_PATHS,
  ASK_LINK_PREFIX,
  askLinkFor,
  outsideLinkFor,
} from "../../../shared/office-links.ts";
import type { AsksDeps } from "./asks.ts";
import type { HandlerResult, AskHandlerContext } from "./asks-context.ts";

const COMMAND_REFUSALS: Record<
  Exclude<CommandCheck, { ok: true }>["kind"],
  string
> = {
  empty: "a command must not be empty",
  too_long: `a command must be at most ${TERMINAL_COMMAND_MAX_LEN} characters`,
  multi_line: "a command must be one line; join steps with && or ;",
  control_byte: "a command must not contain control characters other than Tab",
};

// A video or audio file in an ask is referenced where it is, not copied, and
// has no size cap; any other read file is copied.
const referencedInPlace = (path: string) =>
  /^(video|audio)\//.test(mimeTypeForFilename(basename(path)));

// An ask's refused path as an HTTP error (readFileRefusal).
function pathRefused(
  refusal: Pick<PathRefusal, "kind" | "path" | "size" | "message">,
  code: "invalid_edit_file" | "invalid_read_file",
): HandlerResult {
  const r = readFileRefusal(refusal, code, "ask");
  return fail(r.status, r.code, r.error);
}

// An agent's or an app's create and edit of an ask, and the checks of its
// fields.
export function askWrites(deps: AsksDeps, context: AskHandlerContext) {
  const { store } = deps;
  const {
    delivering,
    wire,
    audience,
    atRuleStage,
    notFound,
    invalidPriority,
    secretRequest,
    sudoRequest,
    computerPrompt,
    AUTOMATE_SCOPES,
    answerOnItsWay,
    messagingDraft,
    running,
  } = context;

  const invalidLink = () =>
    fail(
      422,
      "invalid_link",
      `link must be one of: ${OFFICE_LINK_PATHS.join(", ")}, ${ASK_LINK_PREFIX}<askId> for one ask, ${AGENT_LINK_PREFIX}<agentId> for an agent the member can reach, or an https URL of a page outside the office`,
    );
  // An office page or agent, or an outside https page (task 0355f4b7).
  const linkValid = (link: unknown) =>
    askLinkFor(link) !== null || outsideLinkFor(link) !== null;
  // A link to an agent's chat names an agent every member of the ask can
  // reach; a page link needs no check past its form.
  const linkReachable = (link: unknown, memberUserIds: readonly string[]) => {
    const parsed = askLinkFor(link);
    if (!parsed || !("agentId" in parsed)) return true;
    const target = deps.agent(parsed.agentId);
    return (
      !!target &&
      memberUserIds.length > 0 &&
      memberUserIds.every((userId) =>
        deps.memberCanSeeRoom(userId, target.roomId),
      )
    );
  };
  const invalidMembers = (message: string) =>
    fail(422, "invalid_members", message);
  const invalidOptions = (message: string) =>
    fail(422, "invalid_options", message);
  const tooManyPages = () =>
    fail(
      429,
      "too_many_pages",
      `At most ${ASK_PAGES_MAX_OPEN_PER_SOURCE} open paged asks per agent or app. Delete one first.`,
    );
  const tooManyAsks = () =>
    fail(
      429,
      "too_many_asks",
      `At most ${ASK_MAX_OPEN_PER_AGENT} open asks per agent. Delete one first.`,
    );

  const invalidAffordances = (message: string) =>
    fail(422, "invalid_affordances", message);

  // The lists a create or edit sends, before any path is looked at: each a
  // list of strings, an empty list only on an edit (it removes the list), and
  // at most ASK_AFFORDANCES_MAX in total with the lists an edit keeps.
  function affordanceLists(
    body: Record<string, unknown>,
    prev: AskEntry | null,
  ):
    | { ok: true; lists: { [K in keyof AskAffordances]?: string[] } }
    | { ok: false; result: HandlerResult } {
    const lists: { [K in keyof AskAffordances]?: string[] } = {};
    let total = 0;
    for (const key of ASK_AFFORDANCE_KEYS) {
      const value = body[key];
      if (value === undefined) {
        total += prev?.[key]?.length ?? 0;
        continue;
      }
      if (!Array.isArray(value) || !value.every((v) => typeof v === "string"))
        return {
          ok: false,
          result: invalidAffordances(`${key} must be a list of strings`),
        };
      if (value.length === 0 && !prev)
        return {
          ok: false,
          result: invalidAffordances(`${key} must not be empty`),
        };
      lists[key] = value;
      total += value.length;
    }
    if (total > ASK_AFFORDANCES_MAX)
      return {
        ok: false,
        result: invalidAffordances(
          `an ask takes at most ${ASK_AFFORDANCES_MAX} commands and files in total`,
        ),
      };
    return { ok: true, lists };
  }

  // The chat's checks on every sent item, then the copies of the read
  // files and the references: a refusal before the copies leaves the files
  // dir as it was. A sent empty list becomes null (remove).
  async function resolveAffordances(
    agentId: string,
    lists: { [K in keyof AskAffordances]?: string[] },
  ): Promise<
    | { ok: true; affordances: AskAffordanceEdit }
    | { ok: false; result: HandlerResult }
  > {
    const gone = {
      ok: false as const,
      result: fail(404, "not_found", "No such agent."),
    };
    const out: AskAffordanceEdit = {};
    const commands: string[] = [];
    for (const raw of lists.commands ?? []) {
      const checked = deps.affordances.checkCommand(raw);
      if (!checked.ok)
        return {
          ok: false,
          result: fail(422, "invalid_command", COMMAND_REFUSALS[checked.kind]),
        };
      commands.push(checked.command);
    }
    const editFiles = [];
    for (const raw of lists.editFiles ?? []) {
      const probe = await deps.affordances.probeEditFile(agentId, raw);
      if (!probe) return gone;
      if (!probe.ok)
        return { ok: false, result: pathRefused(probe, "invalid_edit_file") };
      editFiles.push(probe.file);
    }
    const readPaths: { path: string; size: number }[] = [];
    for (const raw of lists.readFiles ?? []) {
      const probe = await deps.affordances.probeReadFile(agentId, raw, {
        capped: false,
      });
      if (!probe) return gone;
      if (!probe.ok)
        return { ok: false, result: pathRefused(probe, "invalid_read_file") };
      if (!referencedInPlace(probe.path) && probe.size > MAX_READ_FILE_BYTES)
        return {
          ok: false,
          result: pathRefused(
            { kind: "too_large", path: probe.path, size: probe.size },
            "invalid_read_file",
          ),
        };
      readPaths.push(probe);
    }
    const readFiles: AskReadFile[] = [];
    for (const { path, size } of readPaths) {
      if (referencedInPlace(path)) {
        const originalName = basename(path);
        readFiles.push({
          // A fresh name: an edit that sends the file again gets a new URL.
          filename: `${randomUUID()}${extname(path)}`,
          originalName,
          mediaType: mimeTypeForFilename(originalName),
          size,
          path,
        });
        continue;
      }
      const copied = await deps.affordances.copyReadFile(agentId, path);
      if (!copied) return gone;
      if (!copied.ok)
        return {
          ok: false,
          result:
            copied.kind === "save_failed"
              ? fail(
                  422,
                  "invalid_read_file",
                  `could not save a copy of ${path}`,
                )
              : pathRefused(copied, "invalid_read_file"),
        };
      readFiles.push(copied.attachment);
    }
    if (lists.commands) out.commands = commands.length > 0 ? commands : null;
    if (lists.editFiles)
      out.editFiles = editFiles.length > 0 ? editFiles : null;
    if (lists.readFiles)
      out.readFiles = readFiles.length > 0 ? readFiles : null;
    return { ok: true, affordances: out };
  }

  // The tag the agent recommends and its text (task 1466ea8b), as sent. On
  // a create, absent is none; on an edit, absent keeps and "" removes (the
  // tag's "" removes its text too). The text needs a tag; on an edit the
  // caller checks the kept one.
  const tagWithOption =
    "recommendedTag and recommended are two picks; send one";
  const textWithoutTag = "recommendedText goes with a recommendedTag";
  const tagRefused = "this ask takes no recommendedTag";
  const checkTagFields = (
    body: Record<string, unknown>,
    mode: "create" | "edit",
  ):
    | {
        ok: true;
        recommendedTag?: string | null;
        recommendedText?: string | null;
      }
    | { ok: false; message: string } => {
    const { recommendedTag: tag, recommendedText: text } = body;
    let recommendedTag: string | null | undefined;
    if (tag !== undefined) {
      if (mode === "edit" && tag === "") recommendedTag = null;
      else if (
        typeof tag !== "string" ||
        !(ASK_TAGS as readonly string[]).includes(tag)
      )
        return {
          ok: false,
          message: `recommendedTag must be one of: ${ASK_TAGS.join(", ")}`,
        };
      else recommendedTag = tag;
    }
    let recommendedText: string | null | undefined;
    if (text !== undefined) {
      if (typeof text !== "string")
        return { ok: false, message: "recommendedText must be a string" };
      if (text.length > ASK_PROMPT_MAX)
        return {
          ok: false,
          message: `recommendedText must be at most ${ASK_PROMPT_MAX} characters`,
        };
      recommendedText = mode === "edit" && text === "" ? null : text;
      if (mode === "create" && recommendedTag === undefined)
        return { ok: false, message: textWithoutTag };
    }
    return { ok: true, recommendedTag, recommendedText };
  };

  // The agent's suggested rule (task 33891b5b; task 4898c572): automateText,
  // the instructions line as it would be saved, and automateScope, where.
  // Absent keeps (none on a create), automateText "" removes both on an
  // edit. A scope needs the line, sent or kept; member scope needs the
  // agent's manager. Only on an ask the agent could decide alone next time
  // (automateOffered). Every refusal is 422 invalid_automate, as the tag's
  // are 422.
  const invalidAutomate = (message: string) =>
    fail(422, "invalid_automate", message);
  const checkAutomateText = (
    body: Record<string, unknown>,
    mode: "create" | "edit",
    offered: boolean,
    agentId: string,
    prev: AskEntry | null = null,
  ):
    | {
        ok: true;
        automateText?: string | null;
        automateScope?: InstructionsScope;
      }
    | { ok: false; result: HandlerResult } => {
    const refuse = (message: string) => ({
      ok: false as const,
      result: invalidAutomate(message),
    });
    const text = body.automateText;
    const scope = body.automateScope;
    if (text === undefined && scope === undefined) return { ok: true };
    if (text !== undefined && typeof text !== "string")
      return refuse("automateText must be a string");
    if (scope !== undefined && !AUTOMATE_SCOPES.includes(scope as string))
      return refuse("automateScope is one of agent, room, member");
    if (typeof text === "string" && text !== "")
      switch (instructionsLineFault(text)) {
        case "blank":
          return refuse("automateText is the line to save, or empty");
        case "lines":
          return refuse("automateText is one line");
        case "long":
          return refuse(
            `automateText must be at most ${ASK_RULE_LINE_MAX} characters`,
          );
        case "hidden":
          return refuse("automateText has characters that do not show");
        default:
          break;
      }
    const removed = mode === "edit" && text === "";
    // The line the ask holds after this create or edit.
    const line =
      typeof text === "string" && text !== ""
        ? text
        : removed || mode === "create"
          ? undefined
          : prev?.automateText;
    if (scope !== undefined && line === undefined)
      return refuse("automateScope needs automateText");
    if (removed && scope === undefined) return { ok: true, automateText: null };
    if (!offered)
      return refuse(
        "this ask takes no automateText: the agent cannot decide asks like it alone",
      );
    if (scope === "member" && !audience.agentManagerId?.(agentId))
      return refuse("automateScope member needs an agent with a manager");
    return {
      ok: true,
      ...(typeof text === "string" && text !== ""
        ? { automateText: text }
        : {}),
      ...(scope !== undefined
        ? { automateScope: scope as InstructionsScope }
        : {}),
    };
  };

  type Asker =
    | {
        ok: true;
        agentId: string;
        agent: NonNullable<ReturnType<AsksDeps["agent"]>>;
        // The default member: the agent's manager, or the app's owner.
        manager: string | null;
        app?: { name: string; createdAt: number };
      }
    | { ok: false; result: HandlerResult };

  // A create, from an agent or an app: the body's own checks, then the agent
  // the ask is for (resolve), then the checks that need that agent.
  const create = async (
    body: Record<string, unknown>,
    resolve: (body: Record<string, unknown>) => Asker,
    // The body came from the text/plain form: member and room are lists.
    fromText: boolean,
  ): Promise<HandlerResult> => {
    const checked = checkPromptField(body);
    if (!checked.ok) return fail(400, "invalid_text", checked.message);
    // Who it is for (task 9461c464): the manager, named members or the room.
    const room = body.room !== undefined;
    if (
      room &&
      (body.member !== undefined ||
        !(fromText ? body.room === "1" : body.room === true))
    )
      return invalidMembers(
        fromText
          ? "use room=1, and no member with it"
          : "room must be true, and no member with it",
      );
    let names: string[] | undefined;
    if (typeof body.member === "string") names = [body.member];
    else if (Array.isArray(body.member)) {
      const list: unknown[] = body.member;
      if (
        list.length === 0 ||
        list.length > ASK_MEMBERS_MAX ||
        !list.every((n): n is string => typeof n === "string" && n !== "")
      )
        return invalidMembers(
          `member must list 1 to ${ASK_MEMBERS_MAX} usernames`,
        );
      if (new Set(list.map((n) => n.toLowerCase())).size !== list.length)
        return invalidMembers("member names the same member twice");
      names = list;
    } else if (body.member !== undefined)
      return fail(
        422,
        "invalid_request",
        "member must be a username or a list of usernames",
      );
    const shared = room || (names !== undefined && names.length > 1);
    if (shared && body.step !== undefined)
      return invalidMembers("a step ask is for one member");
    if (body.link !== undefined && !linkValid(body.link)) return invalidLink();
    let options: string[] | undefined;
    if (body.options !== undefined) {
      const checkedOptions = checkOptions(body.options);
      if (!checkedOptions.ok) return invalidOptions(checkedOptions.message);
      options = checkedOptions.options;
    }
    let recommended: string | undefined;
    if (body.recommended !== undefined) {
      const checkedMark = checkRecommended(body.recommended, options);
      if (!checkedMark.ok) return invalidOptions(checkedMark.message);
      recommended = checkedMark.recommended;
    }
    const tag = checkTagFields(body, "create");
    if (!tag.ok) return invalidOptions(tag.message);
    if (tag.recommendedTag !== undefined && recommended !== undefined)
      return invalidOptions(tagWithOption);

    if (body.priority !== undefined && !isValidPriority(body.priority))
      return invalidPriority();
    // A paged ask (task 74e8fc07): it rings until a member acks or answers it.
    const page = body.page !== undefined;
    if (page && !(fromText ? body.page === "1" : body.page === true))
      return fail(
        400,
        "invalid_request",
        fromText ? "use page=1 to page" : "page must be true",
      );
    const lists = affordanceLists(body, null);
    if (!lists.ok) return lists.result;
    const asker = resolve(body);
    if (!asker.ok) return asker.result;
    const { agentId, agent } = asker;
    // An app's ask and a step ask are never automated (automateOffered).
    const automateText = checkAutomateText(
      body,
      "create",
      body.step === undefined && !asker.app,
      agentId,
    );
    if (!automateText.ok) return automateText.result;
    // Everyone it is for, the stored member first.
    let memberUserIds: string[];
    if (room) {
      const everyone = askRoomAudience(agent.roomId, audience);
      if (everyone.length === 0)
        return fail(
          422,
          "no_audience",
          "Every member who can reach this room hides it. Name members with member= instead.",
        );
      // The stored member, for an older server: the manager when they are
      // in the audience, else the first by id.
      const first =
        asker.manager && everyone.includes(asker.manager)
          ? asker.manager
          : [...everyone].sort()[0];
      memberUserIds = [first, ...everyone.filter((id) => id !== first)];
    } else if (names !== undefined) {
      memberUserIds = [];
      for (const name of names) {
        const member = deps.memberByName(name);
        if (!member)
          return fail(422, "unknown_member", `No member named ${name}.`);
        if (!deps.memberCanSeeRoom(member.id, agent.roomId))
          return fail(
            422,
            "member_no_access",
            `${member.name} cannot reach this agent's room.`,
          );
        memberUserIds.push(member.id);
      }
    } else {
      if (!asker.manager)
        return fail(
          409,
          "no_manager",
          "This agent has no manager. Name a member with member=<username>.",
        );
      if (!deps.memberCanSeeRoom(asker.manager, agent.roomId))
        return fail(
          422,
          "member_no_access",
          "That member cannot reach this agent's room.",
        );
      memberUserIds = [asker.manager];
    }
    const memberUserId = memberUserIds[0];
    if (body.link !== undefined && !linkReachable(body.link, memberUserIds))
      return invalidLink();
    // A step ask's link is the step's tab, set here.
    let step: Extract<StepCheck, { ok: true }> | undefined;
    if (body.step !== undefined) {
      if (body.link !== undefined)
        return fail(
          400,
          "invalid_request",
          "a step ask takes no link: Isomux sets it",
        );
      const checkedStep = await deps.steps.check({
        step: body.step,
        agentId,
        roomId: agent.roomId,
        managerUserId: agent.managerUserId,
        memberUserId,
        memberNamed: names !== undefined,
      });
      if (!checkedStep.ok)
        return fail(checkedStep.status, checkedStep.code, checkedStep.message);
      step = checkedStep;
    }
    if (store.listForAgent(agentId).length >= ASK_MAX_OPEN_PER_AGENT)
      return tooManyAsks();
    const resolved = await resolveAffordances(agentId, lists.lists);
    if (!resolved.ok) return resolved.result;
    // Again after the reads: another ask may have come meanwhile.
    if (store.listForAgent(agentId).length >= ASK_MAX_OPEN_PER_AGENT)
      return tooManyAsks();
    const result = store.create({
      agentId,
      memberUserId,
      ...(room ? { room: true as const } : {}),
      ...(!room && memberUserIds.length > 1
        ? { otherMemberUserIds: memberUserIds.slice(1) }
        : {}),
      prompt: checked.prompt,
      ...(body.link !== undefined ? { link: body.link as string } : {}),
      ...(step?.link !== undefined ? { link: step.link } : {}),
      ...(step ? { step: step.step } : {}),
      ...(options ? { options } : {}),
      ...(recommended !== undefined ? { recommended } : {}),
      ...(tag.recommendedTag ? { recommendedTag: tag.recommendedTag } : {}),
      ...(tag.recommendedText ? { recommendedText: tag.recommendedText } : {}),
      ...(automateText.automateText
        ? { automateText: automateText.automateText }
        : {}),
      ...(automateText.automateScope
        ? { automateScope: automateText.automateScope }
        : {}),
      ...(body.priority !== undefined
        ? { priority: body.priority }
        : page
          ? { priority: "P1" as const }
          : {}),
      ...(page ? { page: { recipients: memberUserIds } } : {}),
      // On a create every sent list is non-empty, so none is null.
      affordances: resolved.affordances as AskAffordances,
      // An app's ask has no opening session: the agent did not ask it.
      ...(asker.app
        ? { app: asker.app }
        : agent.sessionId
          ? { sessionId: agent.sessionId }
          : {}),
    });
    if (!result.ok)
      return result.code === "too_many_pages" ? tooManyPages() : tooManyAsks();
    for (const userId of memberUserIds)
      deps.recordMemberHeardFrom?.(userId, agentId);
    return created(wire(result.entry));
  };

  // An edit, from an agent or an app: find gives the caller's own entry.
  const edit = async (
    body: Record<string, unknown>,
    askId: string,
    find: () => AskEntry | null,
    // The editing app, for the edit's event; absent when the agent edits.
    actor?: { app: string },
  ): Promise<HandlerResult> => {
    // An absent or empty prompt keeps it: an empty text/plain body is "".
    const sent = body.text !== undefined ? body.text : body.prompt;
    let prompt: string | undefined;
    if (
      (body.text !== undefined && body.prompt !== undefined) ||
      (sent !== undefined && sent !== "")
    ) {
      const checked = checkPromptField(body);
      if (!checked.ok) return fail(400, "invalid_text", checked.message);
      prompt = checked.prompt;
    }
    // Absent keeps the link and "" removes it.
    if (body.link !== undefined && body.link !== "" && !linkValid(body.link))
      return invalidLink();
    // Absent keeps the options and [] removes them.
    let options: string[] | null | undefined;
    if (Array.isArray(body.options) && body.options.length === 0)
      options = null;
    else if (body.options !== undefined) {
      const checkedOptions = checkOptions(body.options);
      if (!checkedOptions.ok) return invalidOptions(checkedOptions.message);
      options = checkedOptions.options;
    }
    // Absent keeps the priority; null and "" remove it.
    let priority: TaskPriority | null | undefined;
    if (body.priority === null || body.priority === "") priority = null;
    else if (body.priority !== undefined) {
      if (!isValidPriority(body.priority)) return invalidPriority();
      priority = body.priority;
    }
    // Who it is for is fixed at create (task 9461c464).
    if (body.member !== undefined || body.room !== undefined)
      return invalidMembers("an ask's members cannot be edited");
    // So is the alarm (task 74e8fc07).
    if (body.page !== undefined)
      return fail(
        400,
        "invalid_request",
        "page is set at create only. Delete the ask and open a new one.",
      );
    const prev = find();
    if (!prev) return notFound();
    // A reply draft is fixed once the member can see it.
    if (prev.messaging)
      return messagingDraft(
        "A reply draft cannot be edited. Delete it and draft a new one.",
      );
    if (prev.secret)
      return secretRequest(
        "A secret request cannot be edited. Delete it to withdraw it.",
      );
    if (prev.sudo)
      return sudoRequest(
        "A sudo request cannot be edited. Delete it to withdraw it.",
      );
    if (prev.computer) return computerPrompt();
    // The rule stage (task 1b4dfa91): the prompt is what the member
    // answered, so the edit takes the rule only.
    if (
      atRuleStage(prev) &&
      Object.entries(body).some(
        ([key, value]) =>
          key !== "step" &&
          value !== undefined &&
          !((key === "text" || key === "prompt") && value === ""),
      )
    )
      return fail(
        409,
        "answered",
        "This ask is answered. Send only step: an instructions-line step with the rule.",
      );
    // The agent's edit replaces a step ask's step with one of the same kind
    // (task 9e392b0a), checked as at create; the link goes with the kind, so
    // it stays. A rule ask's line and scope are such an edit (task 33891b5b).
    // The rule of "... and automate" goes into the answered ask itself (task
    // 1b4dfa91), never before the answer: the one step an edit adds.
    let step: AskStep | undefined;
    if (body.step !== undefined) {
      const sent = body.step;
      const ruleStage = atRuleStage(prev) && prev.step === undefined;
      if (prev.automateRequest !== undefined && !ruleStage && !prev.step)
        return fail(
          409,
          "not_answered",
          "Add the rule after the member answers the ask.",
        );
      if (!prev.step && !ruleStage)
        return fail(
          400,
          "invalid_request",
          "an ask with no step cannot get one. Delete it and open a step ask.",
        );
      const kind = prev.step?.kind ?? "instructions-line";
      if (
        typeof sent !== "object" ||
        sent === null ||
        !("kind" in sent) ||
        sent.kind !== kind
      )
        return fail(
          400,
          "invalid_request",
          ruleStage
            ? "the rule takes only an instructions-line step"
            : `the step's kind cannot change: send a ${kind} step, or delete the ask and open a new one`,
        );
      // A step the member did before this edit closes the ask as done:
      // the new step's done check would count only what comes after.
      if (
        prev.step &&
        (await deps.steps.isStepDone({ ...prev, step: prev.step }))
      )
        return fail(409, "step_done", "this step is done");
      const agent = deps.agent(prev.agentId);
      if (!agent || !prev.memberUserId) return notFound();
      const checkedStep = await deps.steps.check({
        step: body.step,
        agentId: prev.agentId,
        roomId: agent.roomId,
        managerUserId: agent.managerUserId,
        memberUserId: prev.memberUserId,
        memberNamed: true,
      });
      if (!checkedStep.ok)
        return fail(checkedStep.status, checkedStep.code, checkedStep.message);
      step = checkedStep.step;
    }
    if (prev.step && body.link !== undefined)
      return fail(400, "invalid_request", "a step ask's link cannot be edited");
    if (
      body.link !== undefined &&
      body.link !== "" &&
      !linkReachable(body.link, askMemberIds(prev, audience))
    )
      return invalidLink();
    // The mark goes with the options: sent options without one clear it,
    // and "" removes it.
    let recommended: string | null | undefined;
    if (body.recommended === undefined)
      recommended = options === undefined ? undefined : null;
    else if (body.recommended === "") recommended = null;
    else {
      const checkedMark = checkRecommended(
        body.recommended,
        options === undefined ? prev.options : (options ?? undefined),
      );
      if (!checkedMark.ok) return invalidOptions(checkedMark.message);
      recommended = checkedMark.recommended;
    }
    // A new pick replaces the old one (task 1466ea8b): an option mark
    // removes the tag and its text, a tag removes the mark; both is refused.
    const tag = checkTagFields(body, "edit");
    if (!tag.ok) return invalidOptions(tag.message);
    if (
      typeof tag.recommendedTag === "string" &&
      typeof recommended === "string"
    )
      return invalidOptions(tagWithOption);
    if (
      typeof tag.recommendedText === "string" &&
      (tag.recommendedTag === null ||
        (tag.recommendedTag === undefined && prev.recommendedTag === undefined))
    )
      return invalidOptions(textWithoutTag);
    if (typeof recommended === "string") {
      tag.recommendedTag = null;
      tag.recommendedText = null;
    } else if (typeof tag.recommendedTag === "string") recommended = null;
    // An ask with no agent takes no answer but a dismiss.
    if (typeof tag.recommendedTag === "string" && askAgentId(prev) === null)
      return invalidOptions(tagRefused);
    const automateText = checkAutomateText(
      body,
      "edit",
      automateOffered(prev),
      prev.agentId,
      prev,
    );
    if (!automateText.ok) return automateText.result;
    const lists = affordanceLists(body, prev);
    if (!lists.ok) return lists.result;
    // Paths resolve for the agent that holds the ask.
    const resolved = await resolveAffordances(prev.agentId, lists.lists);
    if (!resolved.ok) return resolved.result;
    // After the last await: an Apply that started while the edit waited
    // runs the step as it was.
    if (step && running.has(askId))
      return fail(409, "action_in_flight", "This action is running.");
    // An answer on its way closes the ask by its id: an edit now would take
    // the answer to the text before it (task 41d23a98).
    if (delivering.has(askId)) return answerOnItsWay(actor ? "app" : "agent");
    // The rule stage's last act: the agent attaches an instructions-line
    // step whose line the target instructions already hold — it acted
    // before editing, as the rule stage asks. The ask then closes as done
    // with the rule saved: left open, it pins a card whose only offer is a
    // save that is already true, until the member taps or the agent deletes.
    if (
      step &&
      step.kind === "instructions-line" &&
      atRuleStage(prev) &&
      prev.step === undefined
    ) {
      const satisfied = await deps.steps.isStepDone({ ...prev, step });
      if (satisfied) {
        // The step goes on the entry first, so the close's record carries
        // the rule (askClosureFor reads the entry's step).
        const edited = store.edit(
          askId,
          prompt ?? prev.prompt,
          body.link === "" ? null : (body.link as string | undefined),
          options,
          resolved.affordances,
          recommended,
          priority,
          actor,
          {
            recommendedTag: tag.recommendedTag,
            recommendedText: tag.recommendedText,
            automateText: automateText.automateText,
            automateScope: automateText.automateScope,
            step,
          },
        );
        if (!edited) return notFound();
        try {
          const closed = store.remove(askId, { outcome: "done" });
          if (closed) return ok(wire(closed));
          return notFound();
        } catch (err) {
          console.error(
            `[asks] ${askId}'s satisfied rule could not close its ask:`,
            err,
          );
          return ok(wire(edited));
        }
      }
    }
    const entry = store.edit(
      askId,
      prompt ?? prev.prompt,
      body.link === "" ? null : (body.link as string | undefined),
      options,
      resolved.affordances,
      recommended,
      priority,
      actor,
      {
        recommendedTag: tag.recommendedTag,
        recommendedText: tag.recommendedText,
        automateText: automateText.automateText,
        automateScope: automateText.automateScope,
        ...(step ? { step } : {}),
      },
    );
    return entry ? ok(wire(entry)) : notFound();
  };

  return { create, edit };
}
