// The stdio protocol between the server and a WhatsApp bridge child
// (server/whatsapp/bridge.ts): one JSON object per line, commands on the
// child's stdin, events on its stdout.

export type BridgeCommand =
  // The routed chats. A bridge connects only after the first one (an empty
  // list counts), and passes on messages from these chats only.
  | { op: "routes"; chats: string[] }
  | { op: "link"; method: "qr" }
  | { op: "link"; method: "code"; phone: string }
  | { op: "logout" }
  | { op: "stop" }
  // An approved reply (slice 2b). requestId is the ask id: the bridge keeps
  // the ids it sent for its life, so a retry with the same id answers with
  // the first message id and sends nothing.
  // With files (task 7ba3ea5d): the text goes first, then each file as its
  // own message, in order. path is a copy in the agent's files dir. A retry
  // with the same id resumes at the first part that did not go out.
  | {
      op: "send";
      requestId: string;
      chat: string;
      text: string;
      files?: BridgeSendFile[];
    };

// One file of a send: JPEG and PNG up to WHATSAPP_IMAGE_MAX_BYTES go as an
// image, every other file as a document with its name.
export interface BridgeSendFile {
  path: string;
  name: string;
  mediaType: string;
}

export type BridgeEvent =
  | { ev: "qr"; code: string }
  | { ev: "pairing-code"; code: string }
  // WhatsApp refused the request for a pairing code, or did not answer it. The
  // bridge ends after it.
  | { ev: "code-refused" }
  // The phone accepted the link and the credentials are saved.
  | { ev: "linked"; phone: string }
  | { ev: "open" }
  // Baileys' disconnect status code (DISCONNECT below), null when it gave none.
  | { ev: "closed"; statusCode: number | null }
  // A redacted status line for the server log.
  | { ev: "log"; text: string }
  // A chat seen since the link, for the Add picker: the member's saved name
  // or the group subject, never the contact's own WhatsApp name. No text.
  | { ev: "chat"; chat: string; name: string; group: boolean }
  // A message in a chat, routed or not, for the Add picker's order: the time
  // it was sent (ms). No text, no sender.
  | { ev: "activity"; chat: string; at: number }
  // The answer to a send: the WhatsApp message id, or a failure.
  // id is the text's message id; ids holds every part's, the text first.
  | { ev: "sent"; requestId: string; id: string; ids?: string[] }
  // partial: some parts went out before the failure.
  | { ev: "send-failed"; requestId: string; partial?: true }
  | BridgeMessage;

// What a message that is not plain text is. "view-once message" is one whose
// content WhatsApp keeps from linked devices; "other" is a business, payment
// or invite message.
export const WHATSAPP_MESSAGE_KINDS = [
  "photo",
  "video",
  "voice note",
  "audio",
  "file",
  "sticker",
  "contact",
  "location",
  "poll",
  "event",
  "view-once photo",
  "view-once video",
  "view-once voice note",
  "view-once message",
  "other",
] as const;
export type WhatsAppMessageKind = (typeof WHATSAPP_MESSAGE_KINDS)[number];

// A kind from the bridge or from a file. One this version does not know is
// "other": the message still gives its line.
export const messageKindOf = (kind: string): WhatsAppMessageKind =>
  WHATSAPP_MESSAGE_KINDS.find((k) => k === kind) ?? "other";

const MEDIA_KEY_BYTES = 32;
const MEDIA_KEY_CHARS = 44;
const MEDIA_PATH_MAX = 2048;
const MEDIA_HOST_MAX = 255;
const MEDIA_TYPE_MAX = 100;

// Where a message's file is and the key that opens it. host is null when the
// message names none.
export interface WhatsAppMediaRef {
  type: "image" | "video" | "audio" | "document";
  // 32 bytes, base64.
  key: string;
  path: string;
  host: string | null;
  mediaType: string;
  // As the sender says it: a hint only.
  size: number | null;
}

// The length, and the one base64 form of the bytes.
const isMediaKey = (bytes: Buffer, key: string): boolean =>
  bytes.length === MEDIA_KEY_BYTES && bytes.toString("base64") === key;

// A reference from the bridge or from the chat log's file, or undefined when
// a field is not of its form.
export function mediaRefOf(v: unknown): WhatsAppMediaRef | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const { type, key, path, host, mediaType, size } = v as Record<
    string,
    unknown
  >;
  if (
    (type !== "image" &&
      type !== "video" &&
      type !== "audio" &&
      type !== "document") ||
    typeof key !== "string" ||
    key.length !== MEDIA_KEY_CHARS ||
    !isMediaKey(Buffer.from(key, "base64"), key) ||
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.length > MEDIA_PATH_MAX ||
    !isStringOrNull(host) ||
    (host !== null && host.length > MEDIA_HOST_MAX) ||
    typeof mediaType !== "string" ||
    mediaType.length > MEDIA_TYPE_MAX ||
    (size !== null &&
      !(typeof size === "number" && Number.isFinite(size) && size >= 0))
  )
    return undefined;
  return { type, key, path, host, mediaType, size };
}

// The kinds whose file the office saves: never a view-once message's.
const SAVED_KINDS: ReadonlySet<unknown> = new Set<WhatsAppMessageKind>([
  "photo",
  "video",
  "voice note",
  "audio",
  "file",
]);

// Whether a message of this kind has a file that the office fetches.
export const hasSavedFile = (kind: WhatsAppMessageKind | undefined): boolean =>
  SAVED_KINDS.has(kind);

// The file reference of a message or a log line of this kind, as a field.
export function mediaField(
  kind: unknown,
  media: unknown,
): { media?: WhatsAppMediaRef } {
  const ref = SAVED_KINDS.has(kind) ? mediaRefOf(media) : undefined;
  return ref ? { media: ref } : {};
}

// A message in a routed chat: a text, or a kind with its caption (or "") as
// the text. fileName: a document's name, from its sender. ownSend: this
// bridge sent it for an agent. sender is the participant in a group and
// the chat otherwise; senderName is the member's saved name for it, or null.
// senderPhone is its number when WhatsApp gives one (null for a LID-only
// participant). mentionsMe: it mentions the linked account. quotedId: the
// message it replies to.
export interface BridgeMessage {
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
  kind?: WhatsAppMessageKind;
  fileName?: string;
  ownSend?: true;
  // Never on a view-once message or an own send.
  media?: WhatsAppMediaRef;
}

// The Baileys DisconnectReason codes the supervisor acts on.
export const DISCONNECT = {
  loggedOut: 401,
  timedOut: 408,
  connectionReplaced: 440,
  restartRequired: 515,
} as const;

export function encodeCommand(cmd: BridgeCommand): string {
  return JSON.stringify(cmd) + "\n";
}

// One stdout line to an event; null for a line that is not a valid event.
export function parseBridgeEvent(line: string): BridgeEvent | null {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const e = v as Record<string, unknown>;
  switch (e.ev) {
    case "qr":
    case "pairing-code":
      return typeof e.code === "string" ? { ev: e.ev, code: e.code } : null;
    case "linked":
      return typeof e.phone === "string"
        ? { ev: "linked", phone: e.phone }
        : null;
    case "code-refused":
    case "open":
      return { ev: e.ev };
    case "closed":
      return e.statusCode === null || typeof e.statusCode === "number"
        ? { ev: "closed", statusCode: e.statusCode }
        : null;
    case "log":
      return typeof e.text === "string" ? { ev: "log", text: e.text } : null;
    case "chat":
      return typeof e.chat === "string" &&
        typeof e.name === "string" &&
        typeof e.group === "boolean"
        ? { ev: "chat", chat: e.chat, name: e.name, group: e.group }
        : null;
    case "activity":
      return typeof e.chat === "string" &&
        typeof e.at === "number" &&
        Number.isFinite(e.at)
        ? { ev: "activity", chat: e.chat, at: e.at }
        : null;
    case "sent": {
      if (typeof e.requestId !== "string" || typeof e.id !== "string")
        return null;
      const ids =
        Array.isArray(e.ids) && e.ids.every((id) => typeof id === "string")
          ? e.ids
          : null;
      return {
        ev: "sent",
        requestId: e.requestId,
        id: e.id,
        ...(ids ? { ids } : {}),
      };
    }
    case "send-failed":
      return typeof e.requestId === "string"
        ? {
            ev: "send-failed",
            requestId: e.requestId,
            ...(e.partial === true ? { partial: true as const } : {}),
          }
        : null;
    case "message":
      return parseMessage(e);
    default:
      return null;
  }
}

const isStringOrNull = (v: unknown): v is string | null =>
  v === null || typeof v === "string";

// Only the known fields: a contact's own WhatsApp name (pushName) or any
// other field the bridge might add never passes.
function parseMessage(e: Record<string, unknown>): BridgeMessage | null {
  const { id, chat, group, ts, fromMe, sender, senderName, senderPhone } = e;
  const { text, mentionsMe, quotedId, kind, fileName, ownSend, media } = e;
  if (
    typeof id !== "string" ||
    typeof chat !== "string" ||
    typeof group !== "boolean" ||
    typeof ts !== "number" ||
    typeof fromMe !== "boolean" ||
    typeof sender !== "string" ||
    !isStringOrNull(senderName) ||
    !isStringOrNull(senderPhone) ||
    typeof text !== "string" ||
    typeof mentionsMe !== "boolean" ||
    !isStringOrNull(quotedId) ||
    (kind !== undefined && typeof kind !== "string")
  )
    return null;
  return {
    ev: "message",
    id,
    chat,
    group,
    ts,
    fromMe,
    sender,
    senderName,
    senderPhone,
    text,
    mentionsMe,
    quotedId,
    ...(kind !== undefined ? { kind: messageKindOf(kind) } : {}),
    ...(typeof fileName === "string" && fileName ? { fileName } : {}),
    ...(ownSend === true ? { ownSend: true as const } : {}),
    ...mediaField(kind, media),
  };
}
