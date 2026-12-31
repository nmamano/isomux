// The OpenCode model an agent gets by itself: the default for an agent with no
// model set, and the search for another free model when the provider refuses
// the one the office seeded. createAgentManager (server/agent-manager.ts) wires
// it and moves the refused agent (switchRefusedFreeModel).
import { errMessage } from "../shared/errors.ts";
import { msg, type LogText } from "../shared/i18n/log-message.ts";
import type { OfficeState } from "../shared/office-state.ts";
import { openCodeDefaultModel } from "../shared/opencode-model.ts";
import type {
  AgentBackendType,
  AgentInfo,
  AgentState,
  BackendModelWire,
} from "../shared/types.ts";
import { providerDisplayName } from "./agent-auth.ts";
import type { Backend } from "./backends/types.ts";
import type { AgentEvent, ManagedAgent } from "./internal-types.ts";
import type { RefusedFreeModelReplacer } from "./welcome-opencode-model.ts";

// The OpenCode models an agent's manager can use, in the agent's folder
// (discovery). Rejects when discovery fails or times out.
export type OpenCodeModelLister = (
  agent: Readonly<AgentInfo>,
) => Promise<BackendModelWire[]>;

export interface AgentOpenCodeModelDeps {
  agents: Map<string, ManagedAgent>;
  officeState: OfficeState;
  emit: (event: AgentEvent) => void;
  getBackend: (agentType: AgentBackendType) => Backend;
  addLogEntry: (
    agentId: string,
    kind: "system" | "error",
    content: LogText,
  ) => unknown;
  updateState: (agentId: string, state: AgentState) => void;
  // Whether `work` ended within the time limit of a delivery step.
  endsInTime: (work: Promise<unknown>) => Promise<boolean>;
}

export function createAgentOpenCodeModel(deps: AgentOpenCodeModelDeps) {
  const {
    agents,
    officeState,
    emit,
    getBackend,
    addLogEntry,
    updateState,
    endsInTime,
  } = deps;

  // Marks an OpenCode agent the office seeded on free model `model`
  // (AgentInfo.officeFreeModel). Persisted.
  function setOfficeFreeModel(agentId: string, model: string): void {
    if (!agents.has(agentId)) return;
    for (const event of officeState.updateAgent(agentId, {
      officeFreeModel: model,
    }))
      emit(event);
  }

  // The search a refused office-seeded free model starts. isomux-office
  // registers it at boot; without one, the agent keeps today's error.
  let refusedFreeModelReplacer: RefusedFreeModelReplacer | null = null;
  function setRefusedFreeModelReplacer(
    replacer: RefusedFreeModelReplacer | null,
  ): void {
    refusedFreeModelReplacer = replacer;
  }
  // Lists the OpenCode models an agent can use, for an agent with no model
  // set (fillUnsetModel). isomux-office registers it at boot; tests stub it.
  let openCodeModelLister: OpenCodeModelLister | null = null;
  function setOpenCodeModelLister(lister: OpenCodeModelLister | null): void {
    openCodeModelLister = lister;
  }

  // An OpenCode agent with no model set gets the OpenCode default before a
  // session starts (task eecaaedc), and one chat line says which. False when
  // no model could be set: an error line is written and the agent is in
  // "error", so the caller must not start a session. True otherwise. Wakes
  // that run together share one discovery (unsetModelFills).
  const unsetModelFills = new Map<string, Promise<boolean>>();
  // Callers test this first and await the fill only when it holds, so a send
  // to an agent with a model keeps its timing (no added await).
  function modelUnset(managed: ManagedAgent): boolean {
    return (
      managed.info.agentType === "opencode" &&
      !managed.info.modelFamily &&
      getBackend("opencode").requiresModel === true
    );
  }
  function fillUnsetModel(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<boolean> {
    if (!modelUnset(managed)) return Promise.resolve(true);
    const inFlight = unsetModelFills.get(agentId);
    if (inFlight) return inFlight;
    const fill = runUnsetModelFill(agentId, managed).finally(() => {
      if (unsetModelFills.get(agentId) === fill)
        unsetModelFills.delete(agentId);
    });
    unsetModelFills.set(agentId, fill);
    return fill;
  }

  async function runUnsetModelFill(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<boolean> {
    const lister = openCodeModelLister;
    let pick: { model: BackendModelWire; officeFree: boolean } | undefined;
    if (lister) {
      try {
        const listing = lister({ ...managed.info });
        if (!(await endsInTime(listing)))
          throw new Error("the model list took too long");
        pick = openCodeDefaultModel(await listing);
      } catch (err) {
        console.warn(
          `[opencode] model discovery failed for ${managed.info.name}, which has no model set:`,
          errMessage(err),
        );
      }
    }
    // A kill, an engine switch or a member's pick during discovery wins.
    if (agents.get(agentId) !== managed) return false;
    if (managed.info.agentType !== "opencode" || managed.info.modelFamily)
      return true;
    const engine = providerDisplayName("opencode");
    if (pick) {
      const id = pick.model.id;
      // No session runs (the callers wake one after this), so the record
      // changes alone; the wake reads the new model.
      for (const event of officeState.updateAgent(agentId, {
        modelFamily: id,
        ...(pick.officeFree ? { officeFreeModel: id } : {}),
      }))
        emit(event);
      addLogEntry(
        agentId,
        "system",
        msg("systemEntries.unsetModelFilled", {
          model: pick.model.label || id,
          engine,
        }),
      );
      return true;
    }
    addLogEntry(
      agentId,
      "error",
      msg("systemEntries.unsetModelNone", { engine }),
    );
    updateState(agentId, "error");
    return false;
  }

  // One search per owner and refused model: the Receptionist and the Free
  // Welcome Agent of one owner share it.
  const freeModelSearches = new Map<string, Promise<string | null>>();
  // Bumped by cancelFreeModelSearches at shutdown, so a search that ends
  // later changes nothing.
  let freeModelGeneration = 0;
  function cancelFreeModelSearches(): void {
    freeModelGeneration++;
    freeModelSearches.clear();
  }

  function searchFreeModel(
    replacer: RefusedFreeModelReplacer,
    info: Readonly<AgentInfo>,
    refused: string,
  ): Promise<string | null> {
    const key = `${info.userId ?? ""}\u0000${refused}`;
    const inFlight = freeModelSearches.get(key);
    if (inFlight) return inFlight;
    const search = (async () => replacer({ ...info }, refused))().finally(
      () => {
        if (freeModelSearches.get(key) === search)
          freeModelSearches.delete(key);
      },
    );
    freeModelSearches.set(key, search);
    return search;
  }

  return {
    setOfficeFreeModel,
    refusedFreeModelReplacer: () => refusedFreeModelReplacer,
    setRefusedFreeModelReplacer,
    setOpenCodeModelLister,
    modelUnset,
    fillUnsetModel,
    // A search is still wanted while this keeps its value.
    freeModelGeneration: () => freeModelGeneration,
    cancelFreeModelSearches,
    searchFreeModel,
  };
}
