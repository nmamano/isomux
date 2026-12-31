// Which of a member's Claude and Codex agents run on one tab of the Model
// providers page (task 92c30c31). Each engine runs on exactly one of the two
// sign-ins: the wire the server marks `effective`. OpenCode is not here: it
// can use several keys at once.

import type {
  ProviderAccountProvider,
  ProviderAccountScope,
  ProviderAccountWire,
  ProviderCredential,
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

// What the viewer's agents of an engine sign in with after one credential of
// the Model providers page is removed (task e45ae707). "variable": a model key
// from a variable or a secret.
export type ProviderRemovalEffect =
  // The accounts do not say which credential the engine uses: no claim.
  | { state: "unknown" }
  // The engine does not use this credential: nothing changes.
  | { state: "unused" }
  // The agents go on with this one.
  | {
      state: "moves";
      scope: ProviderAccountScope;
      credential: ProviderCredential | "variable";
    }
  // The agents have no sign-in left.
  | { state: "none" };

// The credentials of one scope, in the order the engine takes them
// (server/env-loader.ts). `unread`: a sign-in whose status says nothing, as
// its check failed or another sign-in waits.
function credentialsOf(
  wire: ProviderAccountWire,
): { credential: ProviderCredential | "variable"; unread?: true }[] {
  return [
    ...(wire.cloud ? [{ credential: "cloud" as const }] : []),
    ...(wire.apiKey ? [{ credential: "api-key" as const }] : []),
    ...(wire.apiKeySource ? [{ credential: "variable" as const }] : []),
    ...(wire.accountStatus === "connected"
      ? [{ credential: "sign-in" as const }]
      : wire.accountStatus === "unavailable" ||
          wire.loginStatus === "waiting_external"
        ? [{ credential: "sign-in" as const, unread: true as const }]
        : []),
  ];
}

// Two cases the wires do not show. An expired Codex sign-in keeps the
// personal scope on, as an expired Claude one does, but only Claude's says
// so (signInEnd): a Codex key removed over one reads as a move to the
// office. And the server's own cloud under an office entry is not on the
// wire while the entry is there.
export function providerRemovalEffect(
  accounts: readonly ProviderAccountWire[],
  removed: {
    provider: ProviderAccountProvider;
    scope: ProviderAccountScope;
    credential: ProviderCredential;
  },
): ProviderRemovalEffect {
  const wires = accounts.filter((wire) => wire.provider === removed.provider);
  const inUse = wires.find((wire) => wire.effective);
  if (!inUse) return { state: "unknown" };
  if (inUse.scope !== removed.scope) return { state: "unused" };
  const [first, next] = credentialsOf(inUse);
  if (first?.credential !== removed.credential) return { state: "unused" };
  if (first.unread) return { state: "unknown" };
  const goesOn = (
    scope: ProviderAccountScope,
    to: typeof first,
  ): ProviderRemovalEffect =>
    to.unread
      ? { state: "unknown" }
      : { state: "moves", scope, credential: to.credential };
  if (next) return goesOn(removed.scope, next);
  // An own scope with nothing left goes off, and the office's applies. The
  // member's own folder keeps it on, and so does an expired sign-in.
  if (
    removed.scope === "office" ||
    inUse.explicitDirectory ||
    (removed.credential !== "sign-in" && inUse.signInEnd?.state === "expired")
  )
    return { state: "none" };
  const office = wires.find((wire) => wire.scope === "office");
  if (!office) return { state: "unknown" };
  const [officeFirst] = credentialsOf(office);
  return officeFirst ? goesOn("office", officeFirst) : { state: "none" };
}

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
