// Which of a member's Claude and Codex agents run on one tab of the Model
// providers page (task 92c30c31). Each engine runs on exactly one of the two
// sign-ins: the wire the server marks `effective`. OpenCode is not here: it
// can use several keys at once.

import type {
  ProviderAccountProvider,
  ProviderAccountScope,
  ProviderAccountWire,
} from "../../shared/types.ts";

export type ProviderScopeUse =
  // The accounts do not say which sign-in an engine uses: no claim.
  | { state: "unknown" }
  | { state: "notUsed" }
  // In use here. `broken`: the engines whose sign-in here does not work.
  // Claude is before Codex in both lists.
  | {
      state: "used";
      works: ProviderAccountProvider[];
      broken: ProviderAccountProvider[];
    };

const ENGINES = ["claude", "codex"] as const;

// "unavailable" is no broken sign-in: the check failed, so nothing says that
// the engine needs one.
const isBroken = (wire: ProviderAccountWire) =>
  wire.accountStatus === "not_connected" &&
  !wire.apiKey &&
  !wire.cloud &&
  !wire.apiKeySource;

export function providerScopeUse(
  accounts: readonly ProviderAccountWire[],
  scope: ProviderAccountScope,
): ProviderScopeUse {
  // One wire per engine, the sign-in it uses.
  const inUse = ENGINES.flatMap(
    (engine) =>
      accounts.find((wire) => wire.provider === engine && wire.effective) ?? [],
  );
  const here = inUse.filter((wire) => wire.scope === scope);
  if (here.length > 0)
    return {
      state: "used",
      works: here.filter((w) => !isBroken(w)).map((w) => w.provider),
      broken: here.filter(isBroken).map((w) => w.provider),
    };
  return { state: inUse.length === ENGINES.length ? "notUsed" : "unknown" };
}
