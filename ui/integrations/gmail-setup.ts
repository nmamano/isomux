// What the connect form of Gmail decides, and its last step: the agent that
// reads the email, then the routes. No component and no fetch here: the calls
// come in, so that each step can fail in a test.
//
// A sign-in with a web key leaves the page. Before it does, the page notes the
// choice of step 3 in this tab's sessionStorage (never the key), and takes the
// note once when it is back (as sign-in-return.ts does for an MCP server).

import {
  GMAIL_REPLY_MODES,
  GMAIL_WRITE_MODES,
  GMAIL_ROUTES_MAX,
  gmailMatchKey,
  type GmailKeyType,
  type GmailMatch,
  type GmailReplyMode,
  type GmailWriteMode,
  type GmailRoute,
} from "../../shared/gmail.ts";
import type {
  ProviderAccountWire,
  RoomWire,
  UnavailableEngines,
} from "../../shared/types.ts";

// ------------------------------------------------------------- Google's page

// Where the member makes the key, filled in as far as Google takes it.
export function googleKeyUrl(keyType: GmailKeyType): string {
  return `https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp&clientType=${keyType}&isAgent=true`;
}

// The kind of key for this office and this page: a web key needs a return
// address that reaches the office from here. http://localhost does that only
// for a page that is open on the same origin.
export function keyTypeFor(
  redirectUri: string | null,
  pageOrigin: string,
): GmailKeyType {
  if (redirectUri === null) return "desktop";
  const { protocol, origin } = new URL(redirectUri);
  return protocol === "https:" || origin === pageOrigin ? "web" : "desktop";
}

// ------------------------------------------------------------------- the key

export interface GmailKey {
  clientId: string;
  clientSecret: string;
  keyType: GmailKeyType;
}

// Google's file has under 1 KB.
export const KEY_FILE_MAX_BYTES = 20_000;

// Why a file is no key for this office:
//   too_large      - over KEY_FILE_MAX_BYTES
//   not_a_key      - not JSON, or without the two values
//   wrong_type     - a web key where a Desktop key is needed, or the reverse
//   return_address - a web key whose list of return addresses lacks ours. A
//                    file with no list passes.
export type KeyFileError =
  "too_large" | "not_a_key" | "wrong_type" | "return_address";

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function readKeyFile(
  text: string,
  want: { keyType: GmailKeyType; redirectUri: string | null },
): { ok: true; key: GmailKey } | { ok: false; error: KeyFileError } {
  const no = (error: KeyFileError) => ({ ok: false as const, error });
  if (text.length > KEY_FILE_MAX_BYTES) return no("too_large");
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return no("not_a_key");
  }
  if (!isObject(file)) return no("not_a_key");
  const keyType = isObject(file.web)
    ? "web"
    : isObject(file.installed)
      ? "desktop"
      : null;
  const key = file.web ?? file.installed;
  if (
    keyType === null ||
    !isObject(key) ||
    typeof key.client_id !== "string" ||
    typeof key.client_secret !== "string"
  )
    return no("not_a_key");
  if (keyType !== want.keyType) return no("wrong_type");
  if (
    keyType === "web" &&
    Array.isArray(key.redirect_uris) &&
    !key.redirect_uris.includes(want.redirectUri)
  )
    return no("return_address");
  return {
    ok: true,
    key: {
      clientId: key.client_id,
      clientSecret: key.client_secret,
      keyType,
    },
  };
}

// --------------------------------------------------------------- the choice

// Which emails: Gmail's Primary tab, Primary and Updates, or only the senders
// and labels that the member adds after the sign-in.
export const EMAIL_PICKS = ["primary", "primary_updates", "chosen"] as const;
export type EmailPick = (typeof EMAIL_PICKS)[number];

// Who reads them. `new` is the agent that the form offers, with all that the
// form showed of it: the page works nothing out again after the sign-in.
export type AgentPick =
  | { kind: "agent"; agentId: string }
  | { kind: "new"; roomId: string; engine: NewAgentEngine };
export type NewAgentEngine = "claude" | "codex";

export interface GmailChoice {
  emails: EmailPick;
  agent: AgentPick;
  // What the agent may do with its emails.
  replies: GmailReplyMode;
}

// The room of a new agent: the one that the fewest members can open, and of
// those the first in the member's order. Never the lobby. Null: no room.
export function roomForNewAgent(
  rooms: readonly RoomWire[],
  readers: Record<string, string[]>,
): string | null {
  const open = rooms.filter(
    (room) => room.type !== "lobby" && readers[room.id] !== undefined,
  );
  // A stable sort: of equal rooms, the first stays first.
  const [first] = open.toSorted(
    (a, b) => readers[a.id].length - readers[b.id].length,
  );
  return first?.id ?? null;
}

// The engine of a new agent: Claude, else Codex, when the sign-in that the
// member's agents use now works and the office can run the engine. Null: none.
// Undefined: the accounts do not say it yet.
export function engineForNewAgent(
  accounts: readonly ProviderAccountWire[],
  unavailable: UnavailableEngines,
): NewAgentEngine | null | undefined {
  let unknown = false;
  for (const engine of ["claude", "codex"] as const) {
    if (unavailable[engine]) continue;
    const inUse = accounts.find((w) => w.provider === engine && w.effective);
    if (
      inUse &&
      (inUse.accountStatus === "connected" ||
        inUse.apiKey ||
        inUse.cloud ||
        inUse.apiKeySource)
    )
      return engine;
    unknown ||= inUse?.accountStatus !== "not_connected";
  }
  return unknown ? undefined : null;
}

const FRONT_DESKS = 8;

// The first free front desk (0 to 7) of the room, null when it is full.
export function freeFrontDesk(
  agents: readonly { roomId: string; desk: number }[],
  roomId: string,
): number | null {
  const taken = new Set(
    agents.filter((a) => a.roomId === roomId).map((a) => a.desk),
  );
  for (let desk = 0; desk < FRONT_DESKS; desk++)
    if (!taken.has(desk)) return desk;
  return null;
}

// The agent that a new route starts on: that of the newest route.
export function newestRouteAgent(routes: readonly GmailRoute[]): string | null {
  const [newest] = routes.toSorted((a, b) => b.createdAt - a.createdAt);
  return newest?.agentId ?? null;
}

// Whether the member's routes leave no place for this one: another route takes
// the same emails, or the limit is reached. `except`: the route that changes.
export function routeConflict(
  match: GmailMatch,
  routes: readonly GmailRoute[],
  except?: string,
): "taken" | "full" | null {
  const key = gmailMatchKey(match);
  if (routes.some((r) => r.id !== except && gmailMatchKey(r.match) === key))
    return "taken";
  return except === undefined && routes.length >= GMAIL_ROUTES_MAX
    ? "full"
    : null;
}

// ------------------------------------------------------------------ the note

const NOTE_KEY = "isomux:gmailSignIn";
const NOTE_MAX_AGE_MS = 15 * 60_000;
// As in sign-in-return.ts: the clock can step back between write and read.
const CLOCK_STEP_MS = 60_000;

// What the page knows again after the sign-in: the choice of step 3, or the
// mode alone when a route that is there wanted its permission.
export type GmailNote = GmailChoice | { replies: GmailWriteMode };

// Notes it for this member. Says nothing when there is no storage.
export function writeGmailNote(userId: string, choice: GmailNote): void {
  try {
    sessionStorage.setItem(
      NOTE_KEY,
      JSON.stringify({ userId, choice, at: Date.now() }),
    );
  } catch {
    // The page then asks for the choice again after the sign-in.
  }
}

// The note, once. Null for another member's, an old one (15 minutes) and a
// broken one.
export function takeGmailNote(
  userId: string,
  now: number = Date.now(),
): GmailNote | null {
  try {
    const raw = sessionStorage.getItem(NOTE_KEY);
    clearGmailNote();
    const note: unknown = raw === null ? null : JSON.parse(raw);
    if (!isObject(note) || note.userId !== userId) return null;
    const { at } = note;
    if (
      typeof at !== "number" ||
      now - at > NOTE_MAX_AGE_MS ||
      at - now > CLOCK_STEP_MS
    )
      return null;
    // The word of a page before drafts.
    if (note.choice === "replies") return { replies: "ask" };
    return choiceOf(note.choice) ?? modeOf(note.choice);
  } catch {
    return null;
  }
}

function modeOf(value: unknown): { replies: GmailWriteMode } | null {
  if (!isObject(value) || "emails" in value) return null;
  const replies = GMAIL_WRITE_MODES.find((mode) => mode === value.replies);
  return replies ? { replies } : null;
}

function choiceOf(value: unknown): GmailChoice | null {
  if (!isObject(value) || !isObject(value.agent)) return null;
  const emails = EMAIL_PICKS.find((pick) => pick === value.emails);
  if (!emails) return null;
  const { kind, agentId, roomId, engine } = value.agent;
  const replies =
    GMAIL_REPLY_MODES.find((mode) => mode === value.replies) ?? "read";
  if (kind === "agent" && typeof agentId === "string")
    return { emails, agent: { kind, agentId }, replies };
  if (
    kind === "new" &&
    typeof roomId === "string" &&
    (engine === "claude" || engine === "codex")
  )
    return { emails, agent: { kind, roomId, engine }, replies };
  return null;
}

// A sign-in that carries no choice: "Sign in again" and "New key".
export function clearGmailNote(): void {
  try {
    sessionStorage.removeItem(NOTE_KEY);
  } catch {
    // No storage, no note.
  }
}

// ------------------------------------------------------------- the last step

export interface SaveCalls {
  // Makes the new agent under this name. Gives its id, "name_taken", or
  // "no_model": the login's Codex has no model for an agent with no shell.
  // Rejects for every other answer.
  makeAgent(
    name: string,
    pick: Extract<AgentPick, { kind: "new" }>,
  ): Promise<{ id: string } | "name_taken" | "no_model">;
  // Gives the id of the route, or "no_permission": Google has not given the
  // permission of its mode. Rejects when the route was not saved.
  makeRoute(route: {
    name: string;
    agentId: string;
    match: GmailMatch;
    replyMode?: GmailReplyMode;
  }): Promise<{ id: string } | "no_permission">;
}

// Why a save did not work. "no_model" needs another engine or login, and
// "no_permission" a sign-in at Google: a new try does not help.
export type SaveFailure = "failed" | "no_model" | "no_permission";

export interface SaveResult {
  // The agent of the routes: the picked one or the new one. Null when the new
  // one was not made.
  agentId: string | null;
  // The routes that were not saved, in order. Empty: all went well.
  missing: { name: string; match: GmailMatch }[];
  // The new agent was refused for this.
  noModel?: true;
  // The first missing route was refused for this.
  noPermission?: true;
  // The last route that was saved.
  routeId?: string;
}

// The free names of a new agent in order, past the names that the member sees.
function* newAgentNames(names: readonly string[]): Generator<string> {
  const taken = new Set(names.map((name) => name.toLowerCase()));
  for (let n = 1; ; n++) {
    const name = n === 1 ? "Mail" : `Mail ${n}`;
    if (!taken.has(name.toLowerCase())) yield name;
  }
}

// The name that the form shows.
export const newAgentName = (names: readonly string[]): string =>
  newAgentNames(names).next().value as string;

// The most names that a new agent tries: "Mail", "Mail 2" and on.
export const NEW_AGENT_NAMES_MAX = 20;

// Makes the agent when it is a new one, then each route. It stops at the first
// step that fails, and repeats only the making of an agent whose name was
// taken. Never rejects.
export async function saveGmailChoice(
  {
    agent,
    routes,
    names,
    replyMode,
  }: {
    agent: AgentPick;
    routes: readonly { name: string; match: GmailMatch }[];
    // The names of the agents that the member sees.
    names: readonly string[];
    // Absent: read only.
    replyMode?: GmailReplyMode;
  },
  calls: SaveCalls,
): Promise<SaveResult> {
  let agentId: string | null = null;
  let saved = 0;
  let routeId: string | undefined;
  try {
    if (agent.kind === "agent") agentId = agent.agentId;
    else {
      let tries = 0;
      for (const name of newAgentNames(names)) {
        if (tries++ === NEW_AGENT_NAMES_MAX) break;
        const made = await calls.makeAgent(name, agent);
        if (made === "name_taken") continue;
        if (made === "no_model")
          return { agentId, missing: [...routes], noModel: true };
        agentId = made.id;
        break;
      }
    }
    if (agentId !== null)
      for (const { name, match } of routes) {
        const made = await calls.makeRoute({
          name,
          agentId,
          match,
          ...(replyMode && replyMode !== "read" ? { replyMode } : {}),
        });
        if (made === "no_permission")
          return {
            agentId,
            missing: routes.slice(saved),
            noPermission: true,
          };
        routeId = made.id;
        saved++;
      }
  } catch {
    // The form names what is missing.
  }
  return {
    agentId,
    missing: routes.slice(saved),
    ...(routeId === undefined ? {} : { routeId }),
  };
}

// ------------------------------------------------------------------- the log

// The sender of a log row, "Name <address>" or an address alone: the address
// is in the last <...>, as a name can hold "<".
export function splitSender(sender: string): {
  name: string;
  address: string;
} {
  const at = sender.lastIndexOf("<");
  if (at === -1 || !sender.endsWith(">"))
    return { name: "", address: sender.trim() };
  return {
    name: sender.slice(0, at).trim(),
    address: sender.slice(at + 1, -1).trim(),
  };
}
