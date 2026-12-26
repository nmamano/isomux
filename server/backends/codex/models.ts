// The Codex models: model/list, the static fallback and the effort of a run.

import { CODEX_MODELS } from "../../../shared/types.ts";
import type {
  BackendEffortOption,
  BackendModel,
  ListModelsOptions,
  ModelOption,
} from "../types.ts";
import { JsonRpcLiteClient, type JsonRpcLiteClientOptions } from "./client.ts";
import { effortUnavailableNotice } from "../effort-notice.ts";
import type { Model as CodexProtocolModel } from "./_generated/v2/Model.ts";
import type { ModelListParams } from "./_generated/v2/ModelListParams.ts";
import type { ModelListResponse } from "./_generated/v2/ModelListResponse.ts";
import { CLIENT_INFO_NAME, CLIENT_INFO_VERSION } from "./transport.ts";

// Static model options - FALLBACK only. The live set comes from
// codexBackend.listModels() (model/list RPC), which returns the
// auth-appropriate subset (ChatGPT-login vs API-key users see different
// sets) with per-model supportedReasoningEfforts. This list backs
// getModelOptions() and modelDisplayLabel() when the RPC isn't available.
export const MODEL_OPTIONS: ModelOption[] = CODEX_MODELS;

export function modelDisplayLabel(slug: string): string {
  return MODEL_OPTIONS.find((m) => m.value === slug)?.label ?? slug;
}

// Translate a Codex protocol Model into the BackendModel shape the rest of
// the system consumes. We pick `model` (the wire slug) as `id` since that's
// what gets passed to thread/start; `displayName` is the human label.
function toBackendModel(m: CodexProtocolModel): BackendModel {
  const supportedEfforts: BackendEffortOption[] = (
    m.supportedReasoningEfforts ?? []
  ).map((opt) => ({
    level: opt.reasoningEffort,
    description: opt.description,
  }));
  return {
    id: m.model,
    label: m.displayName || m.model,
    description: m.description || undefined,
    isDefault: m.isDefault,
    hidden: m.hidden,
    supportedEfforts,
    defaultEffort: m.defaultReasoningEffort,
  };
}

// The model/list client's launcher, for tests: a fake binary, its args, and
// no safety preflight (the fake runs no tools).
type CodexListModelsClientOptions = Pick<
  JsonRpcLiteClientOptions,
  "codexBin" | "args" | "skipSafetyPreflightForTestProbe"
>;

// codexBackend.listModels, with the launcher open to tests. An abort of
// opts.signal closes the client, which kills the app-server's process group
// (launcher and native grandchild). With a signal, the call settles once
// that process has ended: a change of the member's host waits for it
// (agent-host-work.ts).
export async function listCodexModels(
  opts: ListModelsOptions,
  launcher: CodexListModelsClientOptions = {},
): Promise<BackendModel[]> {
  const signal = opts.signal;
  signal?.throwIfAborted();
  // Spin up a one-shot JsonRpcLiteClient just for model/list. The pattern
  // mirrors oneShotPrompt but skips thread/start - model/list is a
  // server-level RPC, not thread-scoped. ~1-2s end-to-end including
  // subprocess spawn.
  const client = new JsonRpcLiteClient({
    ...launcher,
    cwd: opts.cwd,
    env: opts.env,
    ...(opts.officeAuth ? { officeAuth: opts.officeAuth } : {}),
  });
  const started = client.start();
  if (!signal) return listModelsOver(client, started, opts);
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      // A close() before the spawn makes start() refuse to spawn.
      void client.close();
      reject(new Error("Codex model discovery was aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([listModelsOver(client, started, opts), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
    await client.processEnded();
  }
}

// model/list over a started client, paginated until nextCursor === null.
// Closes the client whatever the outcome.
async function listModelsOver(
  client: JsonRpcLiteClient,
  started: Promise<unknown>,
  opts: ListModelsOptions,
): Promise<BackendModel[]> {
  try {
    await started;
    await client.initialize({
      clientInfo: {
        name: CLIENT_INFO_NAME,
        version: CLIENT_INFO_VERSION,
        title: null,
      },
      capabilities: {
        experimentalApi: true,
        // Decline attestation/generate: the adapter doesn't handle that server
        // request yet, so opting in would surface
        // unhandled requests. 0.144 made this capability required.
        requestAttestation: false,
        optOutNotificationMethods: null,
      },
    });
    return await listModelPages(client, opts.includeHidden ?? false);
  } finally {
    await client.close();
  }
}

// model/list on an initialized client, paginated until nextCursor === null.
export async function listModelPages(
  client: Pick<JsonRpcLiteClient, "request">,
  includeHidden: boolean,
): Promise<BackendModel[]> {
  const collected: CodexProtocolModel[] = [];
  let cursor: string | null = null;
  // Hard cap on iterations: defensive against a malformed nextCursor
  // loop. Real model lists are well under 100 entries.
  for (let i = 0; i < 32; i++) {
    const params: ModelListParams = {
      cursor: cursor ?? null,
      limit: null,
      includeHidden,
    };
    const resp = await client.request<ModelListResponse>("model/list", params);
    if (!Array.isArray(resp?.data))
      throw new Error("model/list returned no data");
    collected.push(...resp.data);
    if (!resp.nextCursor) break;
    cursor = resp.nextCursor;
  }
  return collected.map(toBackendModel);
}

// How long after its request model/list can answer before the session sends
// the stored effort. Only a first turn sent within it waits.
export const CODEX_EFFORT_LIST_TIMEOUT_MS = 3_000;

// The effort a session of `model` sends for the stored `effort`, from
// model/list (null when it was not read in time). The stored effort when the
// model lists it, or when the list does not show the model; none when the
// model lists no level. Else the model's own default effort (its first level
// when it reports none in its list), with the notice for the chat.
export function runEffortFor(
  model: string,
  effort: string,
  models: readonly BackendModel[] | null,
): { effort: string | null; notice: string | null } {
  const listed = models?.find((candidate) => candidate.id === model);
  if (!listed) return { effort, notice: null };
  const levels = listed.supportedEfforts.map(({ level }) => level);
  if (levels.length === 0) return { effort: null, notice: null };
  if (levels.includes(effort)) return { effort, notice: null };
  const fallback =
    listed.defaultEffort && levels.includes(listed.defaultEffort)
      ? listed.defaultEffort
      : levels[0];
  return {
    effort: fallback,
    notice: effortUnavailableNotice(model, effort),
  };
}
