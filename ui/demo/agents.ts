// The demo's agents: spawn, edit, place, access, messages, files.
import {
  packNotAccepted,
  parseAgentAccessGrant,
} from "../../shared/agent-access.ts";
import { hasBackRoom } from "../../shared/desks.ts";
import type {
  MoveAgentReq,
  TopicReq,
  SpawnReq,
  EditAgentReq,
  SendMessageReq,
} from "../../shared/contract-shapes.ts";
import {
  NEW_AGENT_PERMISSION_MODE,
  DEFAULT_EFFORT,
} from "../../shared/types.ts";
import { shimEmit } from "../ws.ts";
import { demoSubscriptionUsage } from "../demo-account-usage.ts";
import { ApiError } from "../api.ts";
import { DEMO_BACKEND_DEFAULTS } from "./characters.ts";
import {
  type DemoCall,
  demoInstructions,
  demoInstructionsPut,
  emitEvents,
  makeLogEntry,
  NO_ROUTE,
  state,
} from "./state.ts";
import { demoReply, demoSessionsList, pendingReplies } from "./transcripts.ts";

// The agents: spawn, edit, place, messages and what the demo has no files for.
export function agentRoutes(call: DemoCall): unknown {
  const { method, path, pathname, route, body } = call;
  switch (route) {
    // validate.cwd / validate.env - the demo has no filesystem, so every probe
    // succeeds. REST drops the resolved env path + keyCount the WS arm echoed.
    case "POST /api/validate/cwd":
      return { ok: true };
    case "POST /api/validate/env":
      return { ok: true };
    // agents.spawn - build a demo agent, broadcast agent_added + a system log,
    // RETURN { agent } (the dialog awaits the HTTP result; the old
    // agent_save_response emit is gone). username is server-derived in prod; the
    // demo user is Maya.
    case "POST /api/agents": {
      const b = (body ?? {}) as SpawnReq;
      const result = state.spawn({
        name: b.name,
        cwd: b.cwd ?? state.rooms.find((r) => r.id === b.roomId)?.cwd ?? "~",
        permissionMode:
          b.permissionMode ??
          NEW_AGENT_PERMISSION_MODE[b.agentType ?? "claude"],
        // As on the server: no desk is the back room, outside the lobby.
        desk:
          b.desk === undefined &&
          hasBackRoom(state.rooms.find((r) => r.id === b.roomId))
            ? null
            : b.desk,
        roomId: b.roomId,
        customInstructions: b.instructions,
        outfit: b.outfit,
        modelFamily: b.modelFamily,
        effort: b.effort,
        agentType: b.agentType,
        codexSandbox: b.codexSandbox,
        capabilities:
          DEMO_BACKEND_DEFAULTS[b.agentType ?? "claude"].capabilities,
        manager: "Maya",
      });
      if (!result) {
        throw new ApiError(409, "spawn_failed", "Could not spawn the agent.");
      }
      emitEvents(result.events);
      emitEvents(
        state.updateAgent(result.agent.id, {
          signIn: "office",
          subscriptionUsage: demoSubscriptionUsage(b.agentType ?? "claude"),
        }),
      );
      shimEmit({
        type: "log_entry",
        entry: makeLogEntry(
          result.agent.id,
          "system",
          `Agent "${b.name}" ready. Working in ${result.agent.cwd}. (Demo mode)`,
        ),
      });
      return { agent: result.agent };
    }
  }
  // 3d.7a - agent lifecycle, fire-and-forget mutations. The demo OfficeState
  // owns the agent_updated / agent_removed broadcasts; these routes mirror the
  // retired handleCommand cases (no agent_save_response - that is 7b's
  // response-driven trio). The FF call sites ignore the body; mapped because
  // demoApi throws on an unmapped route.
  // agents.move (POST .../move) - move + broadcast agent_updated; return { agent }.
  const agentMoveMatch = pathname.match(/^\/api\/agents\/([^/]+)\/move$/);
  if (agentMoveMatch && method === "POST") {
    const id = decodeURIComponent(agentMoveMatch[1]);
    const b = (body ?? {}) as MoveAgentReq;
    const r = state.placeAgent(id, b.targetRoomId, b.desk);
    if (r.ok) emitEvents(r.events);
    else if (r.reason !== "same_place")
      throw new ApiError(409, r.reason, "Could not move the agent.");
    return { agent: state.getAgent(id) };
  }
  // agents.abort (POST .../abort) - mirror the retired abort handleCommand:
  // cancel any pending demo reply, flip to waiting, log the interrupt. No body.
  const agentAbortMatch = pathname.match(/^\/api\/agents\/([^/]+)\/abort$/);
  if (agentAbortMatch && method === "POST") {
    const id = decodeURIComponent(agentAbortMatch[1]);
    const pending = pendingReplies.get(id);
    if (pending) {
      clearTimeout(pending);
      pendingReplies.delete(id);
    }
    shimEmit({
      type: "agent_updated",
      agentId: id,
      changes: { state: "waiting_for_response" },
    });
    shimEmit({
      type: "log_entry",
      entry: makeLogEntry(id, "system", "Agent interrupted."),
    });
    return undefined;
  }
  // agents.setTopic (PUT .../topic) / agents.regenerateTopic (DELETE .../topic).
  // The demo has no conversation to regenerate from, so DELETE sets a fixed
  // label after a simulated generation.
  const agentTopicMatch = pathname.match(/^\/api\/agents\/([^/]+)\/topic$/);
  if (agentTopicMatch && (method === "PUT" || method === "DELETE")) {
    const id = decodeURIComponent(agentTopicMatch[1]);
    if (method === "PUT") {
      const b = (body ?? {}) as TopicReq;
      // Trimmed, and a blank topic clears the label, as on the server.
      const topic = b.topic.trim();
      emitEvents(
        topic === "" ? state.resetTopic(id) : state.setTopic(id, topic),
      );
    } else {
      // The old label stays while a simulated generation runs, then the new
      // one replaces it.
      emitEvents(state.updateAgent(id, { topicState: "generating" }));
      setTimeout(() => {
        emitEvents(state.updateAgent(id, { topicState: null }));
        emitEvents(state.setTopic(id, "Planning the team offsite agenda"));
      }, 4000);
    }
    return undefined;
  }
  // agents.setAccess (PUT /api/agents/:id/access) - the slider stop, written
  // as the server's applyAccess writes it.
  const accessMatch = pathname.match(/^\/api\/agents\/([^/]+)\/access$/);
  if (method === "PUT" && accessMatch) {
    const id = decodeURIComponent(accessMatch[1]);
    if (typeof body === "object" && body !== null && "pack" in body)
      throw new ApiError(422, "invalid_request", packNotAccepted("pack"));
    const grant = parseAgentAccessGrant(body);
    if (!grant)
      throw new ApiError(
        422,
        "invalid_request",
        "access must be a stop (chat, office, folder, web, standard, privileged)",
      );
    if (!state.getAgent(id))
      throw new ApiError(404, "agent_not_found", "Agent not found");
    emitEvents(
      state.updateAgent(id, {
        access: grant.access,
        privileged: grant.access === "privileged",
      }),
    );
    return { agent: state.getAgent(id) };
  }
  // agents.revive (POST .../revive) - unreachable in the demo (no killed agents
  // -> no chips), but demoApi throws on an unmapped route, so map it; mirror the
  // retired handleCommand's clean failure.
  if (method === "POST" && /^\/api\/agents\/[^/]+\/revive$/.test(pathname)) {
    throw new ApiError(
      400,
      "revive_unsupported",
      "Revive is not supported in the demo.",
    );
  }
  // agents.{read,set}Instructions - an agent's text.
  const agentInstructionsMatch = pathname.match(
    /^\/api\/agents\/([^/]+)\/instructions$/,
  );
  if (agentInstructionsMatch && (method === "GET" || method === "PUT")) {
    const id = decodeURIComponent(agentInstructionsMatch[1]);
    const agent = state.getAgent(id);
    if (!agent) throw new ApiError(404, "agent_not_found", "Agent not found");
    if (method === "GET") return demoInstructions(agent.customInstructions);
    return demoInstructionsPut(body, agent.customInstructions, (text) => {
      emitEvents(state.editAgent(id, { customInstructions: text ?? "" }));
      return state.getAgent(id)?.customInstructions ?? null;
    });
  }
  // agents.kill (DELETE /api/agents/:id) + agents.update (PATCH /api/agents/:id).
  const agentIdMatch = pathname.match(/^\/api\/agents\/([^/]+)$/);
  if (agentIdMatch && (method === "DELETE" || method === "PATCH")) {
    const id = decodeURIComponent(agentIdMatch[1]);
    if (method === "PATCH") {
      const {
        instructions,
        instructionsVersion: _version,
        ...changes
      } = (body ?? {}) as EditAgentReq;
      // OfficeState.editAgent wants customInstructions string|undefined; the REST
      // type allows null. The dialog clears via "", never null, so coerce to
      // preserve parity.
      emitEvents(
        state.editAgent(id, {
          ...changes,
          // A null clear takes the default, as on the server with no model
          // list.
          effort: changes.effort === null ? DEFAULT_EFFORT : changes.effort,
          customInstructions: instructions ?? undefined,
        }),
      );
      // A rename carries the agent's tasks along, as on the server.
      emitEvents(state.syncAssigneeName(id));
      return { agent: state.getAgent(id) };
    }
    emitEvents(state.kill(id));
    return undefined;
  }
  if (
    method === "GET" &&
    /^\/api\/agents\/[^/]+\/system-prompt$/.test(pathname)
  ) {
    return {
      prompt:
        "# Isomux demo agent\n\nThis read-only preview shows the full system prompt for the selected agent.",
    };
  }
  if (method === "POST" && pathname === "/api/agents/system-prompt-preview") {
    const draft =
      body as import("../../shared/contract-shapes.ts").AgentSystemPromptPreviewReq;
    return {
      prompt: `# Isomux demo agent: ${draft.name}\n\nEngine: ${draft.agentType}\n\nInstructions:\n${draft.instructions}\n\nMemory:\n${draft.memory ?? ""}`,
    };
  }
  // 3d.6a - conversation (send/edit/cancel/sendNow/newConversation/resume/
  // listSessions). The demo simulates a chat reply for sendMessage (the retired
  // send_message handleCommand); the rest are no-ops the demo never exercises but
  // must map (demoApi throws on an unmapped route). The turn "streams" via the
  // same shimEmit log_entry events; the { messageId } ack is ignored by the UI.
  // agents.listSessions (GET .../sessions): the past sessions some agents
  // have (DEMO_PAST_SESSIONS).
  const sessionsMatch = pathname.match(/^\/api\/agents\/([^/]+)\/sessions$/);
  if (method === "GET" && sessionsMatch) {
    return demoSessionsList(sessionsMatch[1]);
  }
  // agents.sendMessage (POST .../messages) - log the user message, show
  // "thinking", then reply after a beat. username is server-derived in prod, so
  // the demo user message carries no username label.
  const messagesMatch = pathname.match(/^\/api\/agents\/([^/]+)\/messages$/);
  if (messagesMatch && method === "POST") {
    const id = decodeURIComponent(messagesMatch[1]);
    const b = (body ?? {}) as SendMessageReq;
    shimEmit({
      type: "log_entry",
      entry: makeLogEntry(id, "user_message", b.text ?? ""),
    });
    const prev = pendingReplies.get(id);
    if (prev) clearTimeout(prev);
    shimEmit({
      type: "agent_updated",
      agentId: id,
      changes: { state: "thinking" },
    });
    pendingReplies.set(
      id,
      setTimeout(() => {
        pendingReplies.delete(id);
        shimEmit({
          type: "log_entry",
          entry: makeLogEntry(id, "text", demoReply(id)),
        });
        shimEmit({
          type: "agent_updated",
          agentId: id,
          changes: { state: "waiting_for_response" },
        });
      }, 800),
    );
    return { messageId: "demo" };
  }
  // agents.editMessage (PATCH .../messages/:logEntryId) - no-op in the demo.
  if (
    method === "PATCH" &&
    /^\/api\/agents\/[^/]+\/messages\/[^/]+$/.test(pathname)
  ) {
    return { messageId: "demo" };
  }
  // agents.cancelQueued (DELETE .../queue/:messageId) - no-op (no demo queue).
  if (
    method === "DELETE" &&
    /^\/api\/agents\/[^/]+\/queue\/[^/]+$/.test(pathname)
  ) {
    return undefined;
  }
  // agents.sendNow / newConversation / resume - no-ops the demo never exercises.
  if (
    method === "POST" &&
    /^\/api\/agents\/[^/]+\/(send-now|new-conversation|resume)$/.test(pathname)
  ) {
    return undefined;
  }
  // 3d.6b - editor (open/save/close). The demo has no filesystem: open returns a
  // placeholder (echoing the requested path so the client keys its tab), save is a
  // no-op ack, close (watch teardown) is a no-op. Unreachable in practice (demo
  // agents emit no edit affordances) but must map - demoApi throws on an unmapped
  // route.
  if (method === "GET" && /^\/api\/agents\/[^/]+\/file$/.test(pathname)) {
    const p = new URLSearchParams(path.split("?")[1] ?? "").get("path") ?? "";
    return {
      path: p,
      content: "// File contents are not available in the demo.\n",
      mtime: 0,
      language: "plaintext",
      size: 0,
      rev: 1,
    };
  }
  if (method === "PUT" && /^\/api\/agents\/[^/]+\/file$/.test(pathname)) {
    return { ok: true, mtime: 0, rev: 1 };
  }
  if (
    method === "DELETE" &&
    /^\/api\/agents\/[^/]+\/file\/watch$/.test(pathname)
  ) {
    return undefined;
  }
  return NO_ROUTE;
}
