import { OPENCODE_DEFAULT_MODEL } from "./types.ts";

export interface OpenCodeFreeModelCandidate {
  id: string;
  isFree?: boolean;
  hidden?: boolean;
}

export function preferredFreeOpenCodeModel<
  T extends OpenCodeFreeModelCandidate,
>(models: readonly T[], preferredId: string): T | undefined {
  // Only the preferred model's provider. Another connected provider can list
  // cost-0 models that still need a subscription: OpenCode Go refuses its
  // "-free" models without one (measured 2026-09-26).
  const provider = preferredId.slice(0, preferredId.indexOf("/") + 1);
  const free = models.filter(
    (model) =>
      !model.hidden && model.isFree === true && model.id.startsWith(provider),
  );
  // The fallback must not depend on the caller's list order: discovery sorts
  // by display label, so a copy-level label change would silently change
  // which model a new agent defaults to. Pick by stable id order instead.
  return (
    free.find((model) => model.id === preferredId) ??
    [...free].sort((a, b) => a.id.localeCompare(b.id))[0]
  );
}

// Paid-lane fallback (task 2026-12-08): the provider refused one paid model's
// request shape, so the office tries one other model of the same provider on
// the next turn. BackendModelWire carries no price and OpenCode reports none,
// so "same-or-cheaper" is this fixed family order (cheapest first), not a
// measured price: a candidate never ranks above the refused family. The office
// does not invent a price; a family missing from this list is never picked,
// and an unknown refused family allows no move at all.
export const OPENCODE_MODEL_FAMILY_ORDER: readonly string[] = [
  "nemotron",
  "mimo",
  "deepseek",
  "qwen",
  "kimi",
  "glm",
  "minimax",
  "grok",
  "gemini",
  "gpt",
  "claude",
] as const;

// The cost family of a model id, matched on the name after the provider slash
// ("opencode-go/deepseek-v4.1-flash" -> "deepseek"), or null when the office
// has no cost ordering for it.
export function openCodeModelFamily(id: string): string | null {
  const slash = id.indexOf("/");
  if (slash < 0) return null;
  const name = id.slice(slash + 1).toLowerCase();
  return (
    OPENCODE_MODEL_FAMILY_ORDER.find((family) => name.startsWith(family)) ??
    null
  );
}

// The paid model to try after `refusedId` was refused: same provider prefix,
// visible, not the refused model, and never one that already refused (a
// candidate list that only walks forward cannot move back). The wire's only
// price fact is `isFree`, so the lanes never cross: a free model moves only to
// a free model, and a paid model moves only inside the declared order (same
// family first, then cheaper). A refused model absent from the list cannot be
// classified, so it gets no move. `refusedBefore` is what the agent already
// left on this run.
export function openCodePaidFallback<T extends OpenCodeFreeModelCandidate>(
  models: readonly T[],
  refusedId: string,
  refusedBefore: readonly string[] = [],
): T | undefined {
  const slash = refusedId.indexOf("/");
  if (slash < 0) return undefined;
  const provider = refusedId.slice(0, slash + 1);
  const refused = models.find((model) => model.id === refusedId);
  if (!refused) return undefined;
  const refusedFree = refused.isFree === true;
  const sameLane = (model: T): boolean =>
    (model.isFree === true) === refusedFree;
  const candidates = models.filter(
    (model) =>
      !model.hidden &&
      model.id !== refusedId &&
      !refusedBefore.includes(model.id) &&
      model.id.startsWith(provider) &&
      sameLane(model),
  );
  // Every free lane is equally cheap: the declared order does not apply, so
  // the id order keeps the pick stable.
  if (refusedFree)
    return [...candidates].sort((a, b) => a.id.localeCompare(b.id))[0];
  const refusedFamily = openCodeModelFamily(refusedId);
  // No ordering for the refused family means no move the office can prove is
  // not dearer.
  if (refusedFamily === null) return undefined;
  const refusedRank = OPENCODE_MODEL_FAMILY_ORDER.indexOf(refusedFamily);
  const rank = (model: T): number => {
    const family = openCodeModelFamily(model.id);
    return family === null
      ? Number.POSITIVE_INFINITY
      : OPENCODE_MODEL_FAMILY_ORDER.indexOf(family);
  };
  const eligible = candidates.filter((model) => rank(model) <= refusedRank);
  const sameFamily = (model: T): boolean =>
    openCodeModelFamily(model.id) === refusedFamily;
  return [...eligible].sort(
    (a, b) =>
      Number(sameFamily(b)) - Number(sameFamily(a)) ||
      rank(a) - rank(b) ||
      a.id.localeCompare(b.id),
  )[0];
}

// The model an OpenCode agent gets when none is set: the office's preferred
// free model, then the model OpenCode marks default, then the first visible
// one. `officeFree` is true when the pick is the preferred free model, so the
// caller marks it as the office's choice (AgentInfo.officeFreeModel). The UI
// pickers and the server share it.
export function openCodeDefaultModel<
  T extends OpenCodeFreeModelCandidate & { isDefault?: boolean },
>(models: readonly T[]): { model: T; officeFree: boolean } | undefined {
  const visible = models.filter((model) => !model.hidden);
  const free = preferredFreeOpenCodeModel(visible, OPENCODE_DEFAULT_MODEL);
  if (free) return { model: free, officeFree: true };
  const model = visible.find((entry) => entry.isDefault) ?? visible[0];
  return model ? { model, officeFree: false } : undefined;
}
