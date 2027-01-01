// The Isomux WhatsApp bridge (task d03a61d8): one process per linked member,
// started by server/whatsapp/supervisor.ts as
//   bun bridge.ts <memberDir> <runtimeDir>
// It links the member's WhatsApp as a linked device through Baileys, loaded
// from <runtimeDir> (the package the server downloads on the first link), and
// speaks the stdio protocol of server/whatsapp/protocol.ts: one JSON object
// per line, commands on stdin, events on stdout.
//
// This directory has its own license (LICENSE) and this is the only file that
// loads Baileys. It imports nothing from the rest of Isomux.
//
// It runs on the pinned Baileys. A member who is linked already can also run
// on the one of the release before, while the new package is not downloaded
// (installer.ts): what this file uses at its start and for a linked member has
// to be in both.
//
// What it writes to stdout is all the server sees: no message text and no
// contact number goes into a log line. Of a chat that is not routed, only its
// id, its name and the time of its messages leave this process. Of the
// history WhatsApp sends after a link, only each chat's id and time and the
// names the member saved leave it.

import { statSync } from "fs";
import { createInterface } from "readline";
import { join } from "path";

type Command =
  | { op: "routes"; chats: string[] }
  | { op: "link"; method: "qr" }
  | { op: "link"; method: "code"; phone: string }
  | { op: "logout" }
  | { op: "stop" }
  | {
      op: "send";
      requestId: string;
      chat: string;
      text: string;
      files?: { path: string; name: string; mediaType: string }[];
    };

type Event =
  | { ev: "qr"; code: string }
  | { ev: "pairing-code"; code: string }
  | { ev: "code-refused" }
  | { ev: "linked"; phone: string }
  | { ev: "open" }
  | { ev: "closed"; statusCode: number | null }
  | { ev: "log"; text: string }
  | { ev: "chat"; chat: string; name: string; group: boolean }
  | { ev: "activity"; chat: string; at: number }
  | { ev: "sent"; requestId: string; id: string; ids?: string[] }
  | { ev: "send-failed"; requestId: string; partial?: true }
  | {
      ev: "message";
      id: string;
      chat: string;
      group: boolean;
      ts: number;
      fromMe: boolean;
      sender: string;
      senderName: string | null;
      senderPhone: string | null;
      text: string;
      mentionsMe: boolean;
      quotedId: string | null;
      kind?: Kind;
      fileName?: string;
      ownSend?: true;
      media?: Media;
    };

// WhatsAppMediaRef of server/whatsapp/protocol.ts.
interface Media {
  type: "image" | "video" | "audio" | "document";
  key: string;
  path: string;
  host: string | null;
  mediaType: string;
  size: number | null;
}

// WHATSAPP_MESSAGE_KINDS of server/whatsapp/protocol.ts, which reads a kind it
// does not know as "other".
type Kind =
  | "photo"
  | "video"
  | "voice note"
  | "audio"
  | "file"
  | "sticker"
  | "contact"
  | "location"
  | "poll"
  | "event"
  | "view-once photo"
  | "view-once video"
  | "view-once voice note"
  | "view-once message"
  | "other";

// The parts of Baileys this file uses.
interface Creds {
  // WhatsApp accepted our answer to a pairing code typed on a phone.
  registered?: boolean;
  me?: { id: string; lid?: string };
  // Set by pair-success only. A pairing code request sets me before the
  // phone has accepted anything.
  account?: unknown;
}
interface Keys {
  get(type: string, ids: string[]): Promise<Record<string, unknown>>;
  set(data: Record<string, Record<string, unknown>>): Promise<void>;
  // And methods that only Baileys calls.
}
interface AuthState {
  creds: Creds;
  keys: Keys;
}
interface Contact {
  id?: string;
  lid?: string;
  phoneNumber?: string;
  // The name the member saved. notify is the contact's own name: never used.
  // Baileys falls back to the contact's own username when the member saved
  // no name.
  name?: string;
  username?: string;
}
interface MessageKey {
  id?: string | null;
  remoteJid?: string | null;
  remoteJidAlt?: string;
  fromMe?: boolean | null;
  participant?: string | null;
  participantAlt?: string;
  // WhatsApp kept a view-once message's content from linked devices.
  isViewOnce?: boolean;
}
interface ContextInfo {
  stanzaId?: string | null;
  mentionedJid?: string[] | null;
}
// One field of a message's content: a kind of message, or a wrapper around
// another content.
interface ContentPart {
  text?: string | null;
  caption?: string | null;
  fileName?: string | null;
  ptt?: boolean | null;
  viewOnce?: boolean | null;
  url?: string | null;
  directPath?: string | null;
  mediaKey?: Uint8Array | null;
  mimetype?: string | null;
  fileLength?: number | Long | null;
  contextInfo?: ContextInfo | null;
  message?: MessageContent | null;
}
type MessageContent = {
  conversation?: string | null;
  messageContextInfo?: {
    messageAssociation?: { associationType?: number | null } | null;
  } | null;
} & { [part in PartName]?: ContentPart | null };
interface WAMessage {
  key: MessageKey;
  message?: MessageContent | null;
  messageTimestamp?: number | { toNumber(): number } | null;
  // "peer": a sync message from the member's own phone.
  category?: string;
  // CIPHERTEXT: Baileys could not decrypt it. The first parameter is then the
  // error's text.
  messageStubType?: number | null;
  messageStubParameters?: string[] | null;
}
type Long = { toNumber(): number };
// A chat of the history sync. displayName, name and username are the
// chat's names in that sync: not known to be names the member saved.
interface HistoryChat {
  id?: string | null;
  pnJid?: string | null;
  conversationTimestamp?: number | Long | null;
  displayName?: string | null;
  name?: string | null;
  username?: string | null;
}
interface Group {
  id: string;
  subject?: string;
}
interface ConnectionUpdate {
  connection?: "open" | "connecting" | "close";
  qr?: string;
  lastDisconnect?: {
    error?: { message?: string; output?: { statusCode?: number } };
  };
}
type WAVersion = [number, number, number];
// A stanza from WhatsApp.
interface Stanza {
  tag: string;
  attrs: Record<string, string | undefined>;
  content?: unknown;
}
interface Socket {
  ws: { on(event: string, fn: (node: Stanza) => void): void };
  ev: {
    on(event: "creds.update", fn: (u: Partial<Creds>) => void): void;
    on(event: "connection.update", fn: (u: ConnectionUpdate) => void): void;
    on(
      event: "contacts.upsert" | "contacts.update",
      fn: (c: Contact[]) => void,
    ): void;
    on(
      event: "groups.upsert" | "groups.update",
      fn: (g: Partial<Group>[]) => void,
    ): void;
    on(
      event: "messages.upsert",
      fn: (u: { messages: WAMessage[] }) => void,
    ): void;
    on(
      event: "messaging-history.set",
      fn: (h: { chats: HistoryChat[]; contacts: Contact[] }) => void,
    ): void;
  };
  signalRepository: {
    lidMapping: { getPNForLID(lid: string): Promise<string | null> };
  };
  groupFetchAllParticipating(): Promise<Record<string, Group>>;
  sendMessage(
    jid: string,
    content: Record<string, unknown>,
  ): Promise<{ key: MessageKey } | undefined>;
  requestPairingCode(phone: string): Promise<string>;
  logout(): Promise<void>;
  end(error: Error | undefined): void;
}
interface Baileys {
  default: (config: Record<string, unknown>) => Socket;
  useMultiFileAuthState(
    dir: string,
  ): Promise<{ state: AuthState; saveCreds: () => Promise<void> }>;
  Browsers: { ubuntu(name: string): [string, string, string] };
  fetchLatestWaWebVersion(options: {
    signal?: AbortSignal;
  }): Promise<{ version: WAVersion; isLatest: boolean }>;
  jidNormalizedUser(jid: string | undefined): string;
  // A message that counts as chat activity: not a protocol message, a
  // reaction or a poll vote.
  isRealMessage(m: WAMessage): boolean;
  areJidsSameUser(a: string | undefined, b: string | undefined): boolean;
  proto: {
    HistorySync: {
      HistorySyncType: { INITIAL_BOOTSTRAP: number; RECENT: number };
    };
    WebMessageInfo: { StubType: { CIPHERTEXT: number } };
  };
}

const [memberDir, runtimeDir] = process.argv.slice(2);
if (!memberDir || !runtimeDir) {
  process.stderr.write("usage: bridge.ts <memberDir> <runtimeDir>\n");
  process.exit(2);
}
// Credentials are readable by the office user only.
process.umask(0o077);

// stdout carries the events alone. What a library prints goes to stderr, which
// the server does not read: libsignal 6 prints whole sessions, with their keys.
// Set before Baileys loads: its own logger takes process.stdout at the load.
const writeOut = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr);
globalThis.console = Object.assign(new console.Console(process.stderr), {
  // Bun's own addition, which writes to stdout.
  write: () => 0,
});

function send(event: Event): void {
  writeOut(JSON.stringify(event) + "\n");
}

function log(text: string): void {
  send({ ev: "log", text });
}

// An error's own text for a log line, without any number long enough to be
// a phone number or a chat id.
function reason(err: unknown): string {
  const text =
    err instanceof Error
      ? err.message
      : typeof err === "object" && err && "message" in err
        ? String(err.message)
        : String(err);
  return text.replace(/\d{6,}/g, "#").slice(0, 120);
}

function exit(code: number): void {
  logUndecrypted();
  // Let stdout drain before the process ends.
  writeOut("", () => process.exit(code));
}

// Set while a socket runs (start). Baileys tells some failures only to its log.
let onLibraryError: ((err: unknown) => void) | null = null;

// Baileys logs through pino; nothing it logs leaves this process.
const silent = {
  level: "silent",
  child() {
    return silent;
  },
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error(fields?: unknown) {
    if (typeof fields === "object" && fields && "err" in fields)
      onLibraryError?.(fields.err);
  },
  fatal() {},
};

const baileys = (await import(
  Bun.resolveSync("baileys", runtimeDir)
)) as Baileys;
const { state, saveCreds } = await baileys.useMultiFileAuthState(
  join(memberDir, "auth"),
);

// The secret of each message, of any chat, which Baileys 7.3 keeps in a file
// named by the chat, the sender and the message, for good. Nothing here needs
// them.
const NOT_STORED = "message-secret";

// Changes the key files' reads and writes in place: Baileys also calls methods
// that this file does not name.
function limitKeys(keys: Keys): void {
  const get = keys.get.bind(keys);
  const set = keys.set.bind(keys);
  // One id at a time. A damaged file counts as missing, and Baileys makes a new
  // session with that contact. 7.3 throws at each read of it, and 7.0.0-rc14,
  // which has no such error, left one when a stop cut its write off. A damaged
  // creds.json still throws: missing, it would be a new, unlinked device.
  keys.get = async (type, ids) => {
    if (type === NOT_STORED) return {};
    const found = await Promise.all(
      ids.map((id) =>
        get(type, [id]).catch((err: unknown) => {
          if (err instanceof Error && err.name === "AuthFileCorruptError")
            return {};
          throw err;
        }),
      ),
    );
    return Object.assign({}, ...found) as Record<string, unknown>;
  };
  keys.set = async (data) => {
    const kept = Object.entries(data).filter(([type]) => type !== NOT_STORED);
    if (kept.length > 0) await set(Object.fromEntries(kept));
  };
}
limitKeys(state.keys);

const { HistorySyncType } = baileys.proto.HistorySync;
const { CIPHERTEXT } = baileys.proto.WebMessageInfo.StubType;

// "447700900123:12@s.whatsapp.net" -> "447700900123"
const phoneOf = (jid: string) => jid.split("@")[0].split(":")[0];

// Set in start(); the cast keeps tsc from narrowing it to null below.
let sock = null as Socket | null;
let announced = false;

// The account once pairing succeeded: sent once per process. A pairing code
// request sets creds.me before the phone accepted the code, so only the
// account that pair-success saves counts.
function announceLinked(): void {
  if (announced || !state.creds.me || !state.creds.account) return;
  announced = true;
  send({ ev: "linked", phone: phoneOf(state.creds.me.id) });
}
let link: Extract<Command, { op: "link" }> | null = null;
let ending = false;
let open = false;

// The routed chats, from the server's routes commands. Nothing connects
// before the first one, and only messages from these chats leave this
// process.
let allow: Set<string> | null = null;
let startWanted = false;

// The member's saved names, by chat id (PN and LID forms), and the group
// subjects. The contact's own WhatsApp name (pushName, notify) is never kept.
const names = new Map<string, string>();
const announcedChats = new Map<string, string>();
// The replies sent, by request id (the ask id), for this process's life: a
// retry of a send that went out answers with its message ids and sends
// nothing. A send is its text, then each file as its own message; `ids`
// holds the ids of the parts that went out, in order, so a retry after a
// failure resumes at the first part that did not, and a retry while a run
// is in flight waits for that run. A restart loses this; the server keeps
// its own record of the asks whose reply went out, so only a send cut by
// the restart can go twice.
interface SendRecord {
  ids: string[];
  run: Promise<void> | null;
}
const sends = new Map<string, SendRecord>();
// The ids of every part that went out. The server learns them only after a
// send's last part, and never after a failure at a later part, so the
// message event says it (ownSend).
const sentIds = new Set<string>();

type SendFile = { path: string; name: string; mediaType: string };

// JPEG and PNG up to WhatsApp's image limit go as images; the bridge
// imports nothing from Isomux, so the number is its own
// (WHATSAPP_IMAGE_MAX_BYTES in server/whatsapp/replies.ts).
const IMAGE_MAX_BYTES = 16 * 1000 * 1000;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png"]);

// A file part as Baileys takes it, streamed from its path; null when the
// file is gone or not a file.
function fileContent(f: SendFile): Record<string, unknown> | null {
  let size: number;
  try {
    const st = statSync(f.path);
    if (!st.isFile()) return null;
    size = st.size;
  } catch {
    return null;
  }
  // Baileys falls back to image/jpeg for an image without a type.
  return IMAGE_TYPES.has(f.mediaType) && size <= IMAGE_MAX_BYTES
    ? { image: { url: f.path }, mimetype: f.mediaType }
    : { document: { url: f.path }, fileName: f.name, mimetype: f.mediaType };
}

function sendReply(cmd: Extract<Command, { op: "send" }>): void {
  const requestId = cmd.requestId;
  const files = cmd.files ?? [];
  const parts = 1 + files.length;
  let rec = sends.get(requestId);
  if (!rec) {
    rec = { ids: [], run: null };
    sends.set(requestId, rec);
  }
  const record = rec;
  const answer = () => {
    if (record.ids.length === parts)
      send({
        ev: "sent",
        requestId,
        id: record.ids[0],
        ...(files.length > 0 ? { ids: [...record.ids] } : {}),
      });
    else {
      // A failure with no part out is not a send: the next try sends it all.
      if (record.ids.length === 0) sends.delete(requestId);
      send({
        ev: "send-failed",
        requestId,
        ...(record.ids.length > 0 ? { partial: true as const } : {}),
      });
    }
  };
  if (record.ids.length === parts) return answer();
  if (!record.run) {
    const s = sock;
    // Only to a routed chat, and only on an open connection.
    if (!s || !open || !allow?.has(cmd.chat)) return answer();
    // Every part still to send, checked before the first goes out.
    const todo: Record<string, unknown>[] = [];
    for (let i = record.ids.length; i < parts; i++) {
      if (i === 0) {
        todo.push({ text: cmd.text });
        continue;
      }
      const content = fileContent(files[i - 1]);
      if (!content) return answer();
      todo.push(content);
    }
    record.run = (async () => {
      for (const content of todo) {
        const id = await s
          .sendMessage(cmd.chat, content)
          .then((m) => m?.key.id ?? null)
          .catch(() => null);
        if (!id) return;
        record.ids.push(id);
        sentIds.add(id);
      }
    })().finally(() => {
      record.run = null;
    });
  }
  void record.run.then(answer);
}

// The messages in arrival order.
let reading: Promise<void> = Promise.resolve();

// Never the linked account's own chat: the Add picker lists it itself, first,
// under the linked number.
function announceChat(chat: string, name: string, group: boolean): void {
  const me = state.creds.me;
  if (
    !group &&
    me &&
    (baileys.areJidsSameUser(chat, me.id) ||
      (!!me.lid && baileys.areJidsSameUser(chat, me.lid)))
  )
    return;
  if (announcedChats.get(chat) === name) return;
  announcedChats.set(chat, name);
  send({ ev: "chat", chat, name, group });
}

function onContacts(contacts: Contact[]): void {
  for (const c of contacts) {
    // A name that is the contact's own username is not one the member saved.
    if (!c.name || c.name === c.username) continue;
    const ids = [c.id, c.lid, c.phoneNumber].filter(
      (id): id is string => typeof id === "string" && id.length > 0,
    );
    for (const id of ids) names.set(baileys.jidNormalizedUser(id), c.name);
    const pn = ids.find((id) => id.endsWith("@s.whatsapp.net"));
    const chat = pn ?? ids[0];
    if (chat) announceChat(baileys.jidNormalizedUser(chat), c.name, false);
  }
}

function onGroups(groups: Partial<Group>[]): void {
  for (const g of groups) {
    if (!g.id || !g.subject) continue;
    names.set(g.id, g.subject);
    announceChat(g.id, g.subject, true);
  }
}

// A LID ("<digits>@lid") to its PN form when WhatsApp told us, or when it is
// the linked account's own; else null.
async function pnOf(
  jid: string,
  alt: string | undefined,
  s: Socket,
): Promise<string | null> {
  if (jid.endsWith("@s.whatsapp.net")) return jid;
  if (alt?.endsWith("@s.whatsapp.net")) return baileys.jidNormalizedUser(alt);
  if (!jid.endsWith("@lid")) return null;
  // The mapping need not hold the account's own LID.
  const me = state.creds.me;
  if (me?.lid && baileys.areJidsSameUser(jid, me.lid))
    return `${phoneOf(me.id)}@s.whatsapp.net`;
  try {
    const pn = await s.signalRepository.lidMapping.getPNForLID(jid);
    return pn ? baileys.jidNormalizedUser(pn) : null;
  } catch {
    return null;
  }
}

// The history sync after a link (task b86d1502): the time of each chat's
// last message, for the Add picker's order, and the member's saved names.
// Its messages are never read. A contact's name passes only when it is none
// of its chat's names in the sync: then the member's saved name replaced it.
// A contact with a PN and no saved name shows as its number (task a23a66d3),
// as after a live message.
async function onHistory(
  chats: HistoryChat[],
  contacts: Contact[],
  s: Socket,
): Promise<void> {
  const chatNames = new Map<string, (string | null | undefined)[]>();
  // Each contact chat with a PN: its id, then its PN.
  const contactChats: [string, string][] = [];
  for (const c of chats) {
    if (!c.id) continue;
    chatNames.set(c.id, [c.displayName, c.name, c.username]);
    const raw = c.id;
    const group = raw.endsWith("@g.us");
    const chat = baileys.jidNormalizedUser(raw);
    if (!group && !chat.endsWith("@s.whatsapp.net") && !chat.endsWith("@lid"))
      continue;
    const pn = group ? null : await pnOf(chat, c.pnJid ?? undefined, s);
    if (pn) contactChats.push([chat, pn]);
    const t = c.conversationTimestamp;
    const seconds =
      typeof t === "number"
        ? t
        : t && typeof t.toNumber === "function"
          ? t.toNumber()
          : 0;
    if (!(seconds > 0)) continue;
    for (const id of new Set([chat, pn ?? chat]))
      send({ ev: "activity", chat: id, at: seconds * 1000 });
  }
  // The saved names first: a contact that has one never shows as its number.
  onContacts(
    contacts.filter(
      (c) =>
        !!c.id &&
        !c.id.endsWith("@g.us") &&
        !(chatNames.get(c.id) ?? []).includes(c.name),
    ),
  );
  for (const [chat, pn] of contactChats)
    if (!names.has(pn) && !names.has(chat))
      announceChat(pn, phoneOf(pn), false);
}

// The wrappers: those of Baileys' normalizeMessageContent but a poll option's
// picture (the poll gives the line), then those it does not open.
const VIEW_ONCE_WRAPPERS = [
  "viewOnceMessage",
  "viewOnceMessageV2",
  "viewOnceMessageV2Extension",
] as const;
const WRAPPERS = [
  "ephemeralMessage",
  ...VIEW_ONCE_WRAPPERS,
  "documentWithCaptionMessage",
  "editedMessage",
  "associatedChildMessage",
  "groupStatusMessage",
  "groupStatusMessageV2",
  "audioStickerMessage",
  "lottieStickerMessage",
  "pollCreationMessageV4",
  "groupMentionedMessage",
  "botInvokeMessage",
  "botForwardedMessage",
] as const;
const WRAPPER_DEPTH = 5;

// The content that gives a line without a text. A reaction, a poll vote, a
// delete, an edit, an album's header (its photos come as their own messages)
// and the other protocol messages are not here: they give none.
const KIND_OF_PART = {
  imageMessage: "photo",
  videoMessage: "video",
  ptvMessage: "video",
  audioMessage: "audio",
  documentMessage: "file",
  stickerMessage: "sticker",
  stickerPackMessage: "sticker",
  contactMessage: "contact",
  contactsArrayMessage: "contact",
  locationMessage: "location",
  liveLocationMessage: "location",
  pollCreationMessage: "poll",
  pollCreationMessageV2: "poll",
  pollCreationMessageV3: "poll",
  pollCreationMessageV5: "poll",
  eventMessage: "event",
  templateMessage: "other",
  highlyStructuredMessage: "other",
  buttonsMessage: "other",
  listMessage: "other",
  interactiveMessage: "other",
  templateButtonReplyMessage: "other",
  buttonsResponseMessage: "other",
  listResponseMessage: "other",
  interactiveResponseMessage: "other",
  productMessage: "other",
  orderMessage: "other",
  invoiceMessage: "other",
  groupInviteMessage: "other",
  sendPaymentMessage: "other",
  requestPaymentMessage: "other",
  paymentInviteMessage: "other",
  richResponseMessage: "other",
  // WhatsApp keeps its content from linked devices.
  placeholderMessage: "other",
} as const satisfies Record<string, Kind>;
const PART_NAMES = Object.keys(KIND_OF_PART) as (keyof typeof KIND_OF_PART)[];

type PartName =
  (typeof WRAPPERS)[number] | keyof typeof KIND_OF_PART | "extendedTextMessage";

// WAProto's MessageAssociation types that make a message a second copy or a
// part of another one: event cover, HD video, poll media, HD image, sticker
// annotation, motion photo, HEVC video. One HD photo is one line.
const COPY_ASSOCIATIONS = new Set([3, 5, 7, 10, 11, 12, 19]);

// The server fetches the file (media.ts); the bridge passes on where it is.
const MEDIA_TYPE_OF_KIND: { [K in Kind]?: Media["type"] } = {
  photo: "image",
  video: "video",
  "voice note": "audio",
  audio: "audio",
  file: "document",
};

function mediaOf(kind: Kind, part: ContentPart): Media | null {
  const type = MEDIA_TYPE_OF_KIND[kind];
  const url = part.url ? URL.parse(part.url) : null;
  const path = part.directPath || (url && url.pathname + url.search);
  if (!type || !part.mediaKey?.length || !path) return null;
  const size = part.fileLength;
  return {
    type,
    key: Buffer.from(part.mediaKey).toString("base64"),
    path,
    host: url?.hostname ?? null,
    mediaType: part.mimetype ?? "",
    size: typeof size === "number" ? size : (size?.toNumber() ?? null),
  };
}

interface ReadContent {
  text: string;
  kind?: Kind;
  fileName?: string;
  media?: Media;
  context: ContextInfo | null;
}

// What a message says, or null when it gives no line.
function readContent(m: WAMessage): ReadContent | null {
  let content = m.message ?? null;
  let viewOnce = m.key.isViewOnce === true;
  let copy = false;
  for (let depth = 0; content; depth++) {
    const type =
      content.messageContextInfo?.messageAssociation?.associationType;
    if (typeof type === "number" && COPY_ASSOCIATIONS.has(type)) copy = true;
    const at: MessageContent = content;
    const wrapper = WRAPPERS.find((w) => at[w]);
    if (!wrapper || depth === WRAPPER_DEPTH) break;
    if (VIEW_ONCE_WRAPPERS.some((w) => w === wrapper)) viewOnce = true;
    content = at[wrapper]?.message ?? null;
  }
  const text = content?.conversation ?? content?.extendedTextMessage?.text;
  if (typeof text === "string" && text.length > 0)
    return { text, context: content?.extendedTextMessage?.contextInfo ?? null };
  if (copy) return null;

  const name = PART_NAMES.find((n) => content?.[n]);
  const part = name && content?.[name];
  if (!part)
    return viewOnce
      ? { text: "", kind: "view-once message", context: null }
      : null;
  const context = part.contextInfo ?? null;
  const kind: Kind =
    name === "audioMessage" && part.ptt ? "voice note" : KIND_OF_PART[name];
  // Business messages and polls come in a view-once wrapper too. The caption
  // stays out: the server keeps the lines.
  if (viewOnce || part.viewOnce === true)
    switch (kind) {
      case "photo":
      case "video":
      case "voice note":
        return { text: "", kind: `view-once ${kind}`, context };
      case "audio":
        return { text: "", kind: "view-once message", context };
    }
  const media = mediaOf(kind, part);
  return {
    text: typeof part.caption === "string" ? part.caption : "",
    kind,
    ...(kind === "file" && typeof part.fileName === "string" && part.fileName
      ? { fileName: part.fileName }
      : {}),
    ...(media ? { media } : {}),
    context,
  };
}

const timestampMs = (t: WAMessage["messageTimestamp"]): number => {
  if (typeof t === "number") return t * 1000;
  if (t && typeof t.toNumber === "function") return t.toNumber() * 1000;
  return Date.now();
};

// The messages that could not be decrypted, by id, each under its first reason:
// Baileys asks for one again, and gives it again when that fails too. After a
// link problem many can fail, so the log gets one line per reason and window.
const UNDECRYPTED_WINDOW_MS = 60_000;
const NEVER_GIVEN = "WhatsApp keeps some messages from linked devices";
const undecrypted = new Map<string, { why: string; group: boolean }>();

// The parts of a content that are no message. In a group the sender's key is a
// part of its own: it can arrive when the message fails, and the reverse.
const NO_MESSAGE_PARTS = new Set([
  "senderKeyDistributionMessage",
  "fastRatchetKeySenderKeyDistributionMessage",
  "messageContextInfo",
]);

// Why a message was not decrypted, or null for a second delivery of one that
// arrived. The texts are those of both Baileys releases and their libsignal.
function whyUndecrypted(params: string[]): string | null {
  const [text, detail] = params;
  if (!text) return "no reason given";
  if (/key used already|duplicated? ?message|old counter/i.test(text))
    return null;
  if (text === "Message absent from node")
    return detail === "sender_drop" || detail === "hosted"
      ? NEVER_GIVEN
      : "WhatsApp sent no content";
  if (
    /no session|SessionNotFound|no matching sessions|no sender ?key ?record|sender key state missing/i.test(
      text,
    )
  )
    return "no key for the sender";
  if (/bad ?mac|authentication failed/i.test(text))
    return "the key does not match";
  // It can hold an address, and a short number in it too.
  return reason(text).replace(/\d+/g, "#");
}

function noteUndecrypted(m: WAMessage, id: string, group: boolean): void {
  if (m.messageStubType !== CIPHERTEXT || m.category === "peer") return;
  const parts = Object.entries(m.message ?? {});
  if (parts.some(([name, part]) => part != null && !NO_MESSAGE_PARTS.has(name)))
    return;
  const why = whyUndecrypted(m.messageStubParameters ?? []);
  if (why === null || undecrypted.has(id)) return;
  if (undecrypted.size === 0) setTimeout(logUndecrypted, UNDECRYPTED_WINDOW_MS);
  undecrypted.set(id, { why, group });
}

function logUndecrypted(): void {
  const byReason = Map.groupBy(undecrypted.values(), ({ why }) => why);
  undecrypted.clear();
  for (const [why, failed] of byReason) {
    const groups = failed.filter(({ group }) => group).length;
    const count =
      `${failed.length} message${failed.length === 1 ? "" : "s"}` +
      (groups > 0 ? ` (${groups} in groups)` : "");
    log(
      why === NEVER_GIVEN
        ? `${count} did not come: ${why}`
        : `${count} could not be decrypted: ${why}. WhatsApp may try again.`,
    );
  }
}

async function onMessage(m: WAMessage, s: Socket): Promise<void> {
  const key = m.key;
  const raw = key.remoteJid;
  if (!key.id || !raw || !allow) return;
  const group = raw.endsWith("@g.us");
  let chat = baileys.jidNormalizedUser(raw);
  let pn: string | null = null;
  if (!group) {
    if (!chat.endsWith("@s.whatsapp.net") && !chat.endsWith("@lid")) return;
  }
  // Routed or not: a link that decrypts nothing shows in any chat.
  noteUndecrypted(m, key.id, group);
  if (!group) pn = await pnOf(chat, key.remoteJidAlt, s);
  // The Add picker's order: the time of each message, routed or not, under
  // each form of the chat's id (the picker lists a contact under either).
  if (baileys.isRealMessage(m)) {
    const at = timestampMs(m.messageTimestamp);
    for (const id of new Set([chat, pn ?? chat]))
      send({ ev: "activity", chat: id, at });
  }
  if (!group) {
    // A row may hold either form of a contact's id; the PN form wins.
    if (pn && !allow.has(chat)) chat = pn;
    // A contact with no saved name shows as its number.
    if (pn && !names.has(pn) && !names.has(chat))
      announceChat(pn, phoneOf(pn), false);
  }
  if (!allow.has(chat)) return;

  const content = readContent(m);
  if (!content) return;
  const { text, kind, fileName, media, context } = content;

  const fromMe = key.fromMe === true;
  const me = state.creds.me;
  // Every id the sender is known by, for the saved-name lookup.
  let ids: string[];
  let senderPhone: string | null;
  if (fromMe && me) {
    ids = [baileys.jidNormalizedUser(me.id)];
    senderPhone = phoneOf(me.id);
  } else {
    const who = group ? key.participant : chat;
    if (!who) return;
    const id = baileys.jidNormalizedUser(who);
    const alt = group ? key.participantAlt : key.remoteJidAlt;
    const pn = await pnOf(id, alt, s);
    ids = group && pn ? [pn, id] : [id, ...(pn ? [pn] : [])];
    senderPhone = pn ? phoneOf(pn) : null;
  }
  const sender = ids[0];
  const senderName =
    ids.map((id) => names.get(id)).find((n) => n !== undefined) ?? null;
  const mentioned = context?.mentionedJid ?? [];
  const mentionsMe =
    !!me &&
    mentioned.some(
      (j) =>
        baileys.areJidsSameUser(j, me.id) ||
        (!!me.lid && baileys.areJidsSameUser(j, me.lid)),
    );
  send({
    ev: "message",
    id: key.id,
    chat,
    group,
    ts: timestampMs(m.messageTimestamp),
    fromMe,
    sender,
    senderName,
    senderPhone,
    text,
    mentionsMe,
    quotedId: context?.stanzaId ?? null,
    ...(kind ? { kind } : {}),
    ...(fileName ? { fileName } : {}),
    // Read after the awaits: sendMessage has answered by then. The office
    // has the file of its own send.
    ...(fromMe && sentIds.has(key.id)
      ? { ownSend: true as const }
      : media
        ? { media }
        : {}),
  });
}

// WhatsApp refuses to link a device that reports an old WA Web version
// (Baileys issue #2679), and the version Baileys bundles goes stale between
// its releases: the current one comes from web.whatsapp.com.
const VERSION_TIMEOUT_MS = 10_000;
async function waVersion(): Promise<WAVersion | undefined> {
  try {
    const got = await baileys.fetchLatestWaWebVersion({
      signal: AbortSignal.timeout(VERSION_TIMEOUT_MS),
    });
    if (got.isLatest) {
      log(`WA Web version ${got.version.join(".")}`);
      return got.version;
    }
  } catch {
    // The bundled version below.
  }
  log("the current WA Web version was not read: Baileys' bundled one is used");
  return undefined;
}

// WhatsApp's own words ("bad-request", "primary_hello") are safe in the log;
// any other text can hold a number, a key or an id.
const isErrorWord = (text: string) => /^[a-z-]{1,32}$/.test(text);
const isStageWord = (text: string) => /^[a-z_]{1,32}$/.test(text);

// Why our answer to the phone failed, in fixed words. 7.3.1 logs the error
// itself, with the code of a refusal in `data`; 7.4.0 only its name and texts.
function whyFinishFailed(err: unknown): string {
  const { message, data } = Object(err) as {
    message?: unknown;
    data?: unknown;
  };
  const text =
    typeof err === "number"
      ? String(err)
      : typeof message === "string"
        ? message
        : "";
  if (isErrorWord(text)) return text;
  if (/^timed out/i.test(text)) return "no answer";
  // Or the WebSocket's close code alone, when it closes during the finish.
  if (
    /^(connection (closed|terminated)|websocket error|[1-4]\d{3}$)/i.test(text)
  )
    return "the connection closed";
  if (Number.isInteger(data) && Number(data) >= 100 && Number(data) <= 599)
    return `WhatsApp refused it (${Number(data)})`;
  // Baileys' text for a refusal with no words, in 7.4.0 with no code either.
  if (text === "Unknown error" && data === undefined)
    return "WhatsApp refused it";
  return "an error in the library";
}

// A line for each step after the pairing code was shown, until the account is
// linked: the phone's entry arrives, Baileys answers it (the finish), and
// WhatsApp accepts the answer or not. A code typed wrong can be accepted here
// and refused by the phone. The function it returns is for the close.
function logCodeSteps(socket: Socket): () => void {
  const say = (text: string) => log(`pairing code: ${text}`);
  // An entry whose finish has no result yet.
  let entered = false;
  const failed = (why: string) => {
    if (!entered) return;
    entered = false;
    say(`the finish failed: ${why}`);
  };
  socket.ws.on("CB:notification,type:link_code_companion_reg", (node) => {
    if (state.creds.account) return;
    const children = Array.isArray(node.content)
      ? (node.content as Stanza[])
      : [];
    const stage =
      children.find((c) => c.tag === "link_code_companion_reg")?.attrs.stage ??
      "";
    if (stage === "primary_hello") {
      entered = true;
      say("the phone's entry arrived");
    } else say(isStageWord(stage) ? `stage ${stage}` : "another stage");
  });
  // The type that Baileys 7.4.0 reads. A QR link can get it too.
  socket.ws.on("CB:notification,type:passkey_prologue_request", () => {
    if (state.creds.account) return;
    log(
      `${link?.method === "qr" ? "QR code" : "pairing code"}: WhatsApp asked for a passkey to finish the link`,
    );
  });
  // Only the update says it: the credentials keep `registered` from an earlier
  // entry. 7.3.1 can send them whole for another reason (edge_routing), which
  // then reads as an accept.
  socket.ev.on("creds.update", (update) => {
    if (!entered || !update.registered) return;
    entered = false;
    say("WhatsApp accepted the finish");
  });
  onLibraryError = (err) => failed(whyFinishFailed(err));
  return () => failed("the connection closed");
}

// How long a pairing code request waits for WhatsApp's answer.
const CODE_TIMEOUT_MS = 30_000;

async function start(): Promise<void> {
  const version = await waVersion();
  const socket = baileys.default({
    auth: state,
    logger: silent,
    ...(version ? { version } : {}),
    browser: baileys.Browsers.ubuntu("Isomux"),
    // Online presence would stop the phone's push notifications.
    markOnlineOnConnect: false,
    // The first sync and its recent part only, for each chat's time
    // (onHistory): never the full history.
    syncFullHistory: false,
    shouldSyncHistoryMessage: ({ syncType }: { syncType?: number | null }) =>
      syncType === HistorySyncType.INITIAL_BOOTSTRAP ||
      syncType === HistorySyncType.RECENT,
  });
  sock = socket;
  const codeStepsEnd = logCodeSteps(socket);
  let codeAsked = false;
  // Ends a code request that waits for its answer. WhatsApp did not accept the
  // code, so the phone would refuse it.
  let refuseCode: ((why: string) => void) | null = null;

  socket.ev.on("creds.update", () => {
    // Pairing succeeded once the account is in the saved credentials.
    void saveCreds().then(announceLinked, () =>
      send({ ev: "log", text: "the credentials were not saved" }),
    );
  });

  socket.ev.on("contacts.upsert", onContacts);
  socket.ev.on("contacts.update", (c) => onContacts(c));
  socket.ev.on("groups.upsert", onGroups);
  socket.ev.on("groups.update", onGroups);
  socket.ev.on("messaging-history.set", ({ chats, contacts }) => {
    reading = reading
      .then(() => onHistory(chats ?? [], contacts ?? [], socket))
      .catch(() => log("the chat history was not read"));
  });
  // Live and offline messages. The history sync's messages are not read.
  socket.ev.on("messages.upsert", ({ messages }) => {
    // One at a time: a LID lookup must not let a later message leave first.
    for (const m of messages)
      reading = reading
        .then(() => onMessage(m, socket))
        .catch(() => send({ ev: "log", text: "a message was not read" }));
  });

  socket.ev.on("connection.update", (u) => {
    if (u.qr && link?.op === "link") {
      if (link.method === "qr") send({ ev: "qr", code: u.qr });
      else if (!codeAsked) {
        codeAsked = true;
        const timer = setTimeout(
          () => refuseCode?.("no answer"),
          CODE_TIMEOUT_MS,
        );
        refuseCode = (why) => {
          refuseCode = null;
          clearTimeout(timer);
          // The server ends this process at the event: the reason goes first.
          log(`WhatsApp did not give a pairing code: ${why}`);
          send({ ev: "code-refused" });
          ending = true;
          socket.end(undefined);
          exit(0);
        };
        socket.requestPairingCode(link.phone).then(
          (code) => {
            if (!refuseCode) return;
            refuseCode = null;
            clearTimeout(timer);
            send({ ev: "pairing-code", code });
            log("pairing code shown");
          },
          (err) => refuseCode?.(reason(err)),
        );
      }
    }
    if (u.connection === "open") {
      open = true;
      announceLinked();
      send({ ev: "open" });
      send({ ev: "log", text: "connection open" });
      // The group subjects, for the Add picker.
      socket
        .groupFetchAllParticipating()
        .then((groups) => onGroups(Object.values(groups)))
        .catch(() => send({ ev: "log", text: "the groups were not read" }));
    }
    if (u.connection === "close") {
      open = false;
      const statusCode = u.lastDisconnect?.error?.output?.statusCode ?? null;
      const why = u.lastDisconnect?.error;
      log(
        `connection closed (${statusCode ?? "no code"}${why ? `: ${reason(why)}` : ""})`,
      );
      codeStepsEnd();
      refuseCode?.("the connection closed");
      if (!ending) send({ ev: "closed", statusCode });
      exit(0);
    }
  });
}

// A linked member connects once the first routes command arrived; a new
// link waits for its method too.
let starting = false;
function maybeStart(): void {
  if (starting || !allow || !startWanted) return;
  starting = true;
  start().catch((err) => {
    log(`the connection did not start: ${reason(err)}`);
    exit(1);
  });
}
if (state.creds.me) startWanted = true;

for await (const line of createInterface({ input: process.stdin })) {
  let cmd: Command;
  try {
    cmd = JSON.parse(line) as Command;
  } catch {
    continue;
  }
  if (cmd.op === "routes") {
    if (!Array.isArray(cmd.chats)) continue;
    allow = new Set(cmd.chats.filter((c) => typeof c === "string"));
    maybeStart();
  } else if (cmd.op === "link") {
    if (starting) continue;
    link = cmd;
    startWanted = true;
    maybeStart();
  } else if (cmd.op === "send") {
    if (
      typeof cmd.requestId === "string" &&
      typeof cmd.chat === "string" &&
      typeof cmd.text === "string" &&
      (cmd.files === undefined ||
        (Array.isArray(cmd.files) &&
          cmd.files.every(
            (f) =>
              typeof f?.path === "string" &&
              typeof f.name === "string" &&
              typeof f.mediaType === "string",
          )))
    )
      sendReply(cmd);
  } else if (cmd.op === "logout") {
    if (!sock) exit(0);
    else {
      // The close that follows reports loggedOut and ends the process.
      sock.logout().catch(() => exit(0));
      setTimeout(() => exit(0), 3_000);
    }
  } else if (cmd.op === "stop") {
    ending = true;
    sock?.end(undefined);
    exit(0);
  }
}
// The server closed stdin: it is gone.
ending = true;
sock?.end(undefined);
exit(0);
