// What a provider's failure means for the member: the sign-in, the key, or the
// model.
import { openCodeProviderLine } from "./errors.ts";
import type { OpenCodeLease } from "./supervisor.ts";
import { joinLogText, type LogText } from "../../../shared/i18n/log-message.ts";
import { providerText } from "../provider-text.ts";
import {
  folderPath,
  OPENCODE_LIST_POLL_MS,
  type DiscoveredOpenCodeModel,
} from "./catalog.ts";
import { asRecord, listData } from "./records.ts";
import {
  OPENCODE_AUTH_FAILURE,
  OPENCODE_KEY_PROVIDERS,
  openCodeModelUnavailableFailure,
  openCodePaidModelsHidden,
  splitModel,
} from "./transport-failures.ts";
import type {
  OpenCodeProviderFailure,
  SafeOpenCodeError,
} from "./transport-types.ts";

// What the reading of a provider's failure takes from its turn.
export interface ProviderAccess {
  cwd: string;
  model: string;
  lease: OpenCodeLease | null;
  eventStreamDeadlineMs: number;
  stopped: () => boolean;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  pause: (ms: number, signal?: AbortSignal) => Promise<void>;
  // Every model that the server has listed, also one that went since, and the
  // server's list of now, each within the catalog's wait.
  listedCatalog: () => Promise<DiscoveredOpenCodeModel[]>;
  currentCatalog: () => Promise<DiscoveredOpenCodeModel[]>;
}

export interface SignInFailure {
  error: LogText;
  authNeeded: boolean;
  pickModel?: true;
}

export async function classifyProviderFailure(
  at: ProviderAccess,
  error: SafeOpenCodeError,
  signal: AbortSignal,
): Promise<OpenCodeProviderFailure> {
  if (error.statusCode === 403) return "model_refused";
  if (error.statusCode === 401 || error.name === "provider.auth")
    return "authentication";
  if (error.name !== "provider.no-route") return null;
  // R4: 2.1.4 lists no provider for a moment after a start, and an
  // unknown model fails at once. An empty list is waited for, as the
  // catalog is; a list that stays empty decides nothing.
  try {
    for (let waited = 0; ; waited += OPENCODE_LIST_POLL_MS) {
      // A Stop or a close ends the wait: nothing reads the answer.
      if (signal.aborted || at.stopped()) return null;
      const providers = listData(
        await at
          .request(folderPath("/api/provider", at.cwd), {
            signal,
          })
          .then((r) => r.json()),
      ).map(asRecord);
      if (providers.length > 0) {
        const provider = splitModel(at.model)[0];
        // A connected provider without the model: OpenCode no longer has
        // it, or hides it (unlistedModelFailure).
        // 2.2.5 says "enabled" for a provider set up in config and "auto"
        // for one found from an env key or a sign-in; a provider with no
        // key has no row (probed 2026-11-24). "disabled" and unknown
        // values stay not connected on purpose.
        const connected = providers.some(
          (row) =>
            row.id === provider &&
            CONNECTED_ACTIVATIONS.has(String(row.activation)),
        );
        if (!connected) return "provider_not_connected";
        const failure = await unlistedModelFailure(at, provider);
        // The catalog wait can be long.
        return signal.aborted || at.stopped() ? null : failure;
      }
      if (waited >= at.eventStreamDeadlineMs) return null;
      await at.pause(OPENCODE_LIST_POLL_MS, signal);
    }
  } catch {
    return null;
  }
}

// A model that a connected provider cannot route. OpenCode's own providers
// can hide their paid models (openCodePaidModelsHidden), also while the server
// runs, so what the server listed before tells more than its list of now.
async function unlistedModelFailure(
  at: ProviderAccess,
  provider: string,
): Promise<
  | "model_gone"
  | "model_unlisted_without_key"
  | "model_unlisted_with_key"
  | "model_unroutable"
> {
  if (!OPENCODE_KEY_PROVIDERS.has(provider)) return "model_gone";
  // A list that does not load says nothing about the model.
  const [listed, current] = await Promise.all([
    at.listedCatalog().catch(() => []),
    at.currentCatalog().catch(() => []),
  ]);
  const isWanted = (row: DiscoveredOpenCodeModel) => row.id === at.model;
  // No key brings a free model back.
  if ([...listed, ...current].some((row) => isWanted(row) && row.isFree))
    return "model_gone";
  // It came back after the prompt, for example after a top-up.
  if (current.some(isWanted)) return "model_unroutable";
  if (!openCodePaidModelsHidden(at.model, current)) return "model_gone";
  if (at.lease?.hasLaunchVariable("OPENCODE_API_KEY") !== true)
    // Paid models before: the server has access that its env does not show,
    // such as a sign-in.
    return openCodePaidModelsHidden(at.model, listed)
      ? "model_unlisted_without_key"
      : "model_unroutable";
  return current.some((row) =>
    OPENCODE_KEY_PROVIDERS.has(splitModel(row.id)[0]),
  )
    ? "model_unlisted_with_key"
    : "model_unroutable";
}

// The sign-in line and its OPENCODE_API_KEY guidance only when that key
// would fix the failure: a model of a provider the key serves that is not
// free, on a server started without the key. Otherwise a free model's
// refusal, a rejected key or another provider's failure would read as
// missing sign-in (task 10a09ec8). OpenCode's own words go with either.
export async function signInFailure(
  at: ProviderAccess,
  error: SafeOpenCodeError,
  failure: "authentication" | "provider_not_connected",
): Promise<SignInFailure> {
  const provider = splitModel(at.model)[0];
  const words = providerText(error.message);
  const withWords = (line: LogText): LogText =>
    words === null
      ? line
      : joinLogText([line, openCodeProviderLine(provider, words)], "\n");
  if (await needsOpenCodeKey(at, provider))
    return { error: withWords(OPENCODE_AUTH_FAILURE), authNeeded: true };
  // A model of a connected provider fixes the turn.
  if (failure === "provider_not_connected")
    return {
      error: withWords(
        openCodeModelUnavailableFailure(at.model, words !== null),
      ),
      authNeeded: false,
      pickModel: true,
    };
  // Without OpenCode's words, another model is the fix that needs no
  // config.
  if (words === null)
    return {
      error: `OpenCode could not sign in to the provider of model \`${at.model}\`.`,
      authNeeded: false,
      pickModel: true,
    };
  return { error: openCodeProviderLine(provider, words), authNeeded: false };
}

async function needsOpenCodeKey(
  at: ProviderAccess,
  provider: string,
): Promise<boolean> {
  if (!OPENCODE_KEY_PROVIDERS.has(provider)) return false;
  if (at.lease?.hasLaunchVariable("OPENCODE_API_KEY") === true) return false;
  // A catalog that does not load, or a model it does not list, is not free.
  const models = await at.listedCatalog().catch(() => []);
  return models.find((model) => model.id === at.model)?.isFree !== true;
}

// GET /api/provider activations of a connected provider.
const CONNECTED_ACTIVATIONS = new Set(["enabled", "auto"]);
