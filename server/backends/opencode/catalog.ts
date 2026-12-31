// The model catalog of an OpenCode server: GET /api/model per folder, kept
// per server process.
import type { OpenCodeLease, OpenCodeSupervisor } from "./supervisor.ts";
import { EFFORT_LEVELS, type EffortLevel } from "../../../shared/types.ts";
import { asRecord, listData, positiveNumber, stringField } from "./records.ts";
import { openCodePaidModelsHidden } from "./transport-failures.ts";

// OpenCode 2.1.4 sends an SSE comment ": heartbeat" on /api/event every
// 15.000 s (measured 2026-10-25), and no data frame. 45 s is three missed
// heartbeats. The same bound covers the requests a turn makes before its
// stream reads: with 8 sessions on one 1.18.35 server, /event headers took at
// most 0.5 s, POST /session 1.7 s and /provider 12.8 s (2026-10-07). It is
// defined here because the catalog load also stops at it.
export const OPENCODE_EVENT_STREAM_DEADLINE_MS = 45_000;

// A turn stops waiting for the catalog at the deadline above, but the load
// goes on so a late success is kept. This bound only frees the slot of a
// load that never answers, so a later caller can try again.
export const OPENCODE_CATALOG_LOAD_LIMIT_MS = 5 * 60_000;

// A new list that lacks a kept model can be a part of the full one, so the
// loss counts only after this time, with a new read each poll.
export const OPENCODE_CATALOG_LOSS_CONFIRM_MS = 10_000;
export const OPENCODE_CATALOG_LOSS_POLL_MS = 1_000;

// How long a listing for a member waits for the list of now before it takes
// the kept one.
export const OPENCODE_CATALOG_PATIENCE_MS = 3_000;

// How often a turn asks again for a list that 2.1.4 fills a moment after a
// start or a folder open: the plugin rows of a folder, and the providers.
// The catalog load uses it too, after a 503.
export const OPENCODE_LIST_POLL_MS = 250;

// Whether a folder's plugin activation has ended, from its GET /api/plugin
// rows: every row of the folder, not only ours. 2.4.4 lists no row until
// the activation ends and then all of them, "active" or "failed"
// (core/src/plugin.ts, the inventory is set at the end of the activation);
// 2.2.x also listed "loading" rows. Our plugin is always one of the rows.
export function openCodePluginsSettled(rows: unknown[]): boolean {
  return (
    rows.length > 0 &&
    rows.every((row) => asRecord(asRecord(row).state).status !== "loading")
  );
}

export interface OpenCodeDeadlineScheduler {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(timer: unknown): void;
}

export const realDeadlineScheduler: OpenCodeDeadlineScheduler = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

// A route that serves one folder names it in the query.
export function folderPath(path: string, cwd: string): string {
  return `${path}?${new URLSearchParams({ "location[directory]": cwd })}`;
}

export interface DiscoveredOpenCodeModel {
  id: string;
  label: string;
  contextLimit?: number;
  // The catalog's input limit, for the compaction point
  // (openCodeAutoCompactTokens). Server-internal, like the rest of this type.
  inputLimit?: number;
  isFree?: boolean;
  // Only on a listing with the providerOrigin option (BackendModel).
  providerFromConfig?: boolean;
  supportedEfforts: { level: EffortLevel }[];
}

// 2.1.4 lists a model's prices as tiers. A model is free when it has at
// least one tier and every price of every tier is zero.
function openCodeModelIsFree(rawCost: unknown): boolean {
  if (!Array.isArray(rawCost) || rawCost.length === 0) return false;
  return rawCost.every((tier) => {
    const cost = asRecord(tier);
    const cache = asRecord(cost.cache);
    const values: unknown[] = [];
    for (const [record, field] of [
      [cost, "input"],
      [cost, "output"],
      [cache, "read"],
      [cache, "write"],
    ] as const) {
      if (field in record) values.push(record[field]);
    }
    return (
      values.length > 0 &&
      values.every((value) => typeof value === "number" && value === 0)
    );
  });
}

// One folder's model list on one OpenCode server process (/api/model takes the
// folder, and a project config can add models). A new process starts again
// from nothing. OpenCode can also change its list while it runs
// (internal-docs/opencode-oc1-scope.md), so there are two readers: a turn
// takes the kept list and never waits for a newer one, and a listing asks for
// the list of now, which then replaces the kept one.
interface FolderCatalog {
  serverKey: string;
  // The kept list, or its first load. A failed load is not kept.
  kept: Promise<DiscoveredOpenCodeModel[]> | null;
  // The kept list once it is there.
  models: DiscoveredOpenCodeModel[] | null;
  // The read in flight, and the refresh around one or more reads.
  reading: Promise<DiscoveredOpenCodeModel[]> | null;
  refreshing: Promise<DiscoveredOpenCodeModel[]> | null;
  // Every model that a read listed, by id.
  listed: Map<string, DiscoveredOpenCodeModel>;
}

const catalogs = new WeakMap<
  OpenCodeSupervisor,
  { serverKey: string; byCwd: Map<string, FolderCatalog> }
>();

function folderCatalog(
  supervisor: OpenCodeSupervisor,
  lease: OpenCodeLease,
  cwd: string,
): FolderCatalog {
  const serverKey = lease.serverKey;
  let server = catalogs.get(supervisor);
  if (!server || server.serverKey !== serverKey) {
    server = { serverKey, byCwd: new Map() };
    catalogs.set(supervisor, server);
  }
  let folder = server.byCwd.get(cwd);
  if (!folder) {
    folder = {
      serverKey,
      kept: null,
      models: null,
      reading: null,
      refreshing: null,
      listed: new Map(),
    };
    server.byCwd.set(cwd, folder);
  }
  return folder;
}

// One read of the list, shared by all who ask while it runs. A lease names
// the server of now, also one that replaced the folder's: that answer is not
// this folder's.
function readList(
  folder: FolderCatalog,
  lease: OpenCodeLease,
  cwd: string,
  scheduler: OpenCodeDeadlineScheduler,
): Promise<DiscoveredOpenCodeModel[]> {
  folder.reading ??= (async () => {
    try {
      const models = await loadCatalog(lease, cwd, scheduler);
      if (lease.serverKey !== folder.serverKey)
        throw new Error("OpenCode was replaced while it listed its models.");
      for (const model of models) folder.listed.set(model.id, model);
      return models;
    } finally {
      folder.reading = null;
    }
  })();
  return folder.reading;
}

// The list for a turn: the kept one, or the first load.
export function keptCatalog(
  supervisor: OpenCodeSupervisor,
  lease: OpenCodeLease,
  cwd: string,
  scheduler: OpenCodeDeadlineScheduler = realDeadlineScheduler,
): Promise<DiscoveredOpenCodeModel[]> {
  const folder = folderCatalog(supervisor, lease, cwd);
  if (folder.kept) return folder.kept;
  const load = readList(folder, lease, cwd, scheduler);
  folder.kept = load;
  load.then(
    (models) => {
      folder.models = models;
    },
    () => {
      folder.kept = null;
    },
  );
  return load;
}

// Asks the server for the list of now and replaces the kept one with it.
// Rejects, and leaves the kept one, when that list does not load.
export function refreshCatalog(
  supervisor: OpenCodeSupervisor,
  lease: OpenCodeLease,
  cwd: string,
  scheduler: OpenCodeDeadlineScheduler = realDeadlineScheduler,
): Promise<DiscoveredOpenCodeModel[]> {
  const folder = folderCatalog(supervisor, lease, cwd);
  const kept = folder.models;
  // The first load is the list of now.
  if (!kept) return keptCatalog(supervisor, lease, cwd, scheduler);
  folder.refreshing ??= (async () => {
    try {
      const models = await confirmedList(kept, lease, scheduler, () =>
        readList(folder, lease, cwd, scheduler),
      );
      folder.models = models;
      folder.kept = Promise.resolve(models);
      return models;
    } finally {
      folder.refreshing = null;
    }
  })();
  return folder.refreshing;
}

// Reads until a list can replace `kept`: it has every kept model, or the same
// ones stay missing for the confirm time.
//
// While OpenCode loads a changed plugin again it lists only a part, and
// GET /api/plugin shows no sign of it. Measured on 2.6.6: the models of the
// config are missing for 0.3 s, plus the plugin's own setup time, and so are
// the paid models of an opencode provider whose key is in the config.
async function confirmedList(
  kept: readonly DiscoveredOpenCodeModel[],
  lease: OpenCodeLease,
  scheduler: OpenCodeDeadlineScheduler,
  read: () => Promise<DiscoveredOpenCodeModel[]>,
): Promise<DiscoveredOpenCodeModel[]> {
  let limitTimer: unknown;
  const limit = new Promise<never>((_, reject) => {
    limitTimer = scheduler.setTimeout(
      () => reject(new Error("OpenCode's model list did not settle.")),
      OPENCODE_CATALOG_LOAD_LIMIT_MS,
    );
  });
  let confirmTimer: unknown;
  let confirmed = false;
  let missing = new Set<string>();
  try {
    for (;;) {
      const models = await Promise.race([read(), limit]);
      const listed = new Set(models.map(({ id }) => id));
      const lost = kept.map(({ id }) => id).filter((id) => !listed.has(id));
      if (lost.length === 0 || keyHidesThem(lease, lost, models)) return models;
      if (lost.some((id) => !missing.has(id))) {
        if (confirmTimer !== undefined) scheduler.clearTimeout(confirmTimer);
        confirmed = false;
        confirmTimer = scheduler.setTimeout(() => {
          confirmed = true;
        }, OPENCODE_CATALOG_LOSS_CONFIRM_MS);
      } else if (confirmed) return models;
      missing = new Set(lost);
      await Promise.race([
        pauseFor(scheduler, OPENCODE_CATALOG_LOSS_POLL_MS),
        limit,
      ]);
    }
  } finally {
    scheduler.clearTimeout(limitTimer);
    if (confirmTimer !== undefined) scheduler.clearTimeout(confirmTimer);
  }
}

// A key in the server's env stays through a plugin reload, so paid models that
// all went are hidden by OpenCode's Console: the key cannot pay.
function keyHidesThem(
  lease: OpenCodeLease,
  lost: readonly string[],
  models: readonly DiscoveredOpenCodeModel[],
): boolean {
  return (
    lease.hasLaunchVariable("OPENCODE_API_KEY") &&
    lost.every((id) => openCodePaidModelsHidden(id, models))
  );
}

// Every model that this server process has listed for the folder, each with
// its last row: what the server had before the list of now.
export function listedCatalog(
  supervisor: OpenCodeSupervisor,
  lease: OpenCodeLease,
  cwd: string,
): DiscoveredOpenCodeModel[] {
  return [...folderCatalog(supervisor, lease, cwd).listed.values()];
}

// The list of now for a failed turn: one read, with no wait for a loss. The
// refresh it starts brings the kept list up to date.
export function currentCatalog(
  supervisor: OpenCodeSupervisor,
  lease: OpenCodeLease,
  cwd: string,
  scheduler: OpenCodeDeadlineScheduler = realDeadlineScheduler,
): Promise<DiscoveredOpenCodeModel[]> {
  const read = readList(
    folderCatalog(supervisor, lease, cwd),
    lease,
    cwd,
    scheduler,
  );
  refreshCatalog(supervisor, lease, cwd, scheduler).catch(() => {});
  return read;
}

// One load of the list from the server.
//
// OpenCode 2.4.4 answers GET /api/model before a folder's plugins are
// active (upstream #63814): first no model, then the models of the plugins
// that loaded first (the built-in free ones), and the full list only when
// the folder's activation ends (measured 2026-12-03, task be6635ff). Every
// provider and model comes from a plugin, so the load first waits until
// GET /api/plugin lists the folder's rows, all settled, and then reads the
// list. That list is final (core/src/plugin.ts publishes the inventory in
// one batch), so an empty one fails at once: a turn with no provider signed
// in does not wait. A 503 ("service_starting" just after a start) is asked
// again. Both waits end at the wait a turn gives the catalog, each with its
// own error.
async function loadCatalog(
  lease: OpenCodeLease,
  cwd: string,
  scheduler: OpenCodeDeadlineScheduler,
): Promise<DiscoveredOpenCodeModel[]> {
  const controller = new AbortController();
  const timer = scheduler.setTimeout(
    () => controller.abort(),
    OPENCODE_CATALOG_LOAD_LIMIT_MS,
  );
  let capped = false;
  const cap = scheduler.setTimeout(() => {
    capped = true;
  }, OPENCODE_EVENT_STREAM_DEADLINE_MS);
  const get = async (path: string): Promise<Response> =>
    await fetch(new URL(folderPath(path, cwd), lease.baseUrl), {
      headers: { authorization: lease.authHeader },
      signal: controller.signal,
    });
  // Asks again after a pause, or throws `error` at the cap.
  const again = async (error: () => Error): Promise<void> => {
    if (!capped)
      await pauseFor(scheduler, OPENCODE_LIST_POLL_MS, controller.signal);
    if (capped || controller.signal.aborted) throw error();
  };
  const pluginsPending = () =>
    new Error("OpenCode plugins did not finish loading for this folder.");
  const unavailable = () => new Error("OpenCode HTTP 503 at /api/model.");
  const noModel = () => new Error("OpenCode listed no model yet.");
  // What the load waited on when the load limit aborts a request.
  let last: (() => Error) | null = pluginsPending;
  const request = async (path: string): Promise<Response> => {
    try {
      return await get(path);
    } catch (error) {
      if (last && controller.signal.aborted) throw last();
      throw error;
    }
  };
  try {
    for (;;) {
      const response = await request("/api/plugin");
      if (response.status === 503) {
        await response.body?.cancel().catch(() => undefined);
        await again(pluginsPending);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`OpenCode HTTP ${response.status} at /api/plugin.`);
      }
      if (openCodePluginsSettled(listData(await response.json()))) break;
      await again(pluginsPending);
    }
    last = null;
    for (;;) {
      // A row carries its provider's settings, which can hold an API key.
      // Reduce it to scalars right here and never log, store or forward the
      // raw body.
      const response = await request("/api/model");
      if (response.status === 503) {
        await response.body?.cancel().catch(() => undefined);
        last = unavailable;
        await again(unavailable);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`OpenCode HTTP ${response.status} at /api/model.`);
      }
      const models = allowDiscoveredModels(await response.json());
      if (models.length > 0) return models;
      throw noModel();
    }
  } finally {
    scheduler.clearTimeout(timer);
    scheduler.clearTimeout(cap);
  }
}

// A pause that an abort ends early.
export function pauseFor(
  scheduler: OpenCodeDeadlineScheduler,
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      scheduler.clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = scheduler.setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

// stopIfStarted: a server this listing starts stops when it ends, instead of
// after the idle wait (OpenCodeLease.releaseAndStopIfStarted).
// The list of now. Without currentOnly the kept one stands in when that fails
// or takes longer than the patience; the load goes on.
// providerOrigin: each model also says whether its provider is set up in
// config (providerFromConfig), from one more read; without that answer the
// models come back without the field.
export async function discoverOpenCodeModels(
  supervisor: OpenCodeSupervisor,
  cwd: string,
  options: {
    stopIfStarted?: boolean;
    providerOrigin?: boolean;
    // Never the kept list: rejects when the list of now does not load.
    currentOnly?: boolean;
    signal?: AbortSignal;
    scheduler?: OpenCodeDeadlineScheduler;
  } = {},
): Promise<DiscoveredOpenCodeModel[]> {
  const { scheduler = realDeadlineScheduler } = options;
  const lease = await supervisor.acquire();
  try {
    const kept = folderCatalog(supervisor, lease, cwd).models;
    const load = refreshCatalog(supervisor, lease, cwd, scheduler);
    const models =
      options.currentOnly || !kept
        ? await load
        : await withinPatience(load, kept, scheduler);
    if (!options.providerOrigin) return models;
    const activations = await readProviderActivations(
      lease,
      cwd,
      options.signal,
    );
    if (!activations) return models;
    // Copies: the kept list serves turns, which do not read the field.
    return models.map((model) => {
      const activation = activations.get(model.id.split("/")[0]);
      return activation === undefined
        ? model
        : { ...model, providerFromConfig: activation === "enabled" };
    });
  } finally {
    if (options.stopIfStarted) lease.releaseAndStopIfStarted();
    else lease.release();
  }
}

async function withinPatience(
  load: Promise<DiscoveredOpenCodeModel[]>,
  kept: DiscoveredOpenCodeModel[],
  scheduler: OpenCodeDeadlineScheduler,
): Promise<DiscoveredOpenCodeModel[]> {
  const ended = new AbortController();
  try {
    return await Promise.race([
      load.catch(() => kept),
      pauseFor(scheduler, OPENCODE_CATALOG_PATIENCE_MS, ended.signal).then(
        () => kept,
      ),
    ]);
  } finally {
    ended.abort();
  }
}

// GET /api/provider for one folder: provider id -> activation. 2.2.5 says
// "enabled" for a provider set up in config, "auto" for one it found from an
// env key or a sign-in (probed 2026-11-24). One request: the catalog load
// for the folder already waited until its plugins were active (2.4.4 does
// not wait for them in this route). Any failure gives null, and
// the error is dropped: a row carries its provider's settings, which can hold
// an API key, so each row is reduced to its two scalars here.
export async function readProviderActivations(
  lease: OpenCodeLease,
  cwd: string,
  signal?: AbortSignal,
  scheduler: OpenCodeDeadlineScheduler = realDeadlineScheduler,
): Promise<Map<string, string> | null> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = scheduler.setTimeout(stop, OPENCODE_EVENT_STREAM_DEADLINE_MS);
  if (signal?.aborted) stop();
  else signal?.addEventListener("abort", stop, { once: true });
  try {
    const response = await fetch(
      new URL(folderPath("/api/provider", cwd), lease.baseUrl),
      {
        headers: { authorization: lease.authHeader },
        signal: controller.signal,
      },
    );
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const activations = new Map<string, string>();
    for (const row of listData(await response.json()).map(asRecord)) {
      const id = stringField(row, "id");
      const activation = stringField(row, "activation");
      if (id && activation) activations.set(id, activation);
    }
    return activations;
  } catch {
    return null;
  } finally {
    scheduler.clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

// The rows of GET /api/model: 2.1.4 lists the enabled models of the
// providers it can use (gate E4a).
export function allowDiscoveredModels(raw: unknown): DiscoveredOpenCodeModel[] {
  const byId = new Map<string, DiscoveredOpenCodeModel>();
  for (const model of listData(raw).map(asRecord)) {
    if (model.enabled !== true || model.status !== "active") continue;
    const providerId = stringField(model, "providerID");
    if (!providerId || !safeCatalogId(providerId)) continue;
    // Verbatim: 2.2.5 never prefixes the provider, and a key may start with
    // it on its own (OpenRouter's "openrouter/auto").
    const modelId = stringField(model, "modelID") ?? stringField(model, "id");
    if (!modelId || !safeCatalogModelId(modelId)) continue;
    const id = `${providerId}/${modelId}`;
    const modelLabel = safeCatalogLabel(model.name, modelId);
    const contextLimit = positiveNumber(asRecord(model.limit), "context");
    const inputLimit = positiveNumber(asRecord(model.limit), "input");
    const variants = new Set(
      (Array.isArray(model.variants) ? model.variants.map(asRecord) : [])
        .map((variant) => variant.id)
        .filter((value): value is string => typeof value === "string"),
    );
    const supportedEfforts = EFFORT_LEVELS.filter(({ level }) =>
      variants.has(level),
    ).map(({ level }) => ({ level }));
    if (!byId.has(id)) {
      byId.set(id, {
        id,
        // The two house providers prefix every model; "OpenCode Zen - " or
        // "OpenCode Go - " on each row is noise - the picker groups
        // them as pay-as-you-go and subscription instead. Other providers
        // keep the prefix - it disambiguates same-named models across them.
        label:
          providerId === "opencode" || providerId === "opencode-go"
            ? modelLabel
            : `${providerId} - ${modelLabel}`,
        ...(contextLimit !== null ? { contextLimit } : {}),
        ...(inputLimit !== null ? { inputLimit } : {}),
        ...(openCodeModelIsFree(model.cost) ? { isFree: true } : {}),
        supportedEfforts,
      });
    }
  }
  const compare = (
    left: DiscoveredOpenCodeModel,
    right: DiscoveredOpenCodeModel,
  ) => {
    if (left.label !== right.label) return left.label < right.label ? -1 : 1;
    if (left.id === right.id) return 0;
    return left.id < right.id ? -1 : 1;
  };
  return [...byId.values()].sort(compare);
}

function safeCatalogId(value: string): boolean {
  return value.length <= 128 && /^[a-zA-Z0-9._:-]+$/.test(value);
}

// A model key may hold slashes ("meta-llama/llama-3.1-70b") and OpenRouter's
// "~" aliases; no empty, "." or ".." segment.
function safeCatalogModelId(value: string): boolean {
  return (
    value.length <= 128 &&
    value
      .split("/")
      .every(
        (segment) =>
          /^[a-zA-Z0-9._:~-]+$/.test(segment) &&
          segment !== "." &&
          segment !== "..",
      )
  );
}

function safeCatalogLabel(value: unknown, fallback: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 200 ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127;
    }) ||
    /(authorization|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|password|secret|bearer)/i.test(
      value,
    )
  )
    return fallback;
  return value;
}
