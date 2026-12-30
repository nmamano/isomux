// The files of WhatsApp messages (task cd526c01, part 2). WhatsApp keeps a
// message's file encrypted on its media server, and the message holds the
// path and the key. The office fetches and decrypts it when it delivers the
// message (inbound.ts).
//
// The reference comes from an outside sender. It never chooses where the
// office connects, and the bytes count only when the key signed them.

import {
  createDecipheriv,
  createHmac,
  hkdfSync,
  timingSafeEqual,
} from "crypto";
import type { WhatsAppMediaRef, WhatsAppMessageKind } from "./protocol.ts";

// Telegram's own limit for a bot, so the two apps take the same files. It is
// the limit of the plain file.
export const WHATSAPP_FILE_MAX_BYTES = 20 * 1024 * 1024;
export const WHATSAPP_MEDIA_HOST = "mmg.whatsapp.net";
export const WHATSAPP_DOWNLOAD_TIMEOUT_MS = 60_000;

const BLOCK_BYTES = 16;
const TAG_BYTES = 10;
// The padding adds 1 to 16 bytes, and the signature follows.
const ENCRYPTED_MAX_BYTES = WHATSAPP_FILE_MAX_BYTES + BLOCK_BYTES + TAG_BYTES;
const MEDIA_HOST_RE = /^(?:[a-z0-9-]+\.)*whatsapp\.net$/;
const KEY_INFO: Record<WhatsAppMediaRef["type"], string> = {
  image: "WhatsApp Image Keys",
  video: "WhatsApp Video Keys",
  audio: "WhatsApp Audio Keys",
  document: "WhatsApp Document Keys",
};

export interface WhatsAppDownloadDeps {
  fetch(url: string, init: RequestInit): Promise<Response>;
  timeoutMs?: number;
}

// The https address of the file on a WhatsApp host, or null.
function mediaUrl(ref: WhatsAppMediaRef): string | null {
  if (!ref.path.startsWith("/")) return null;
  const named = ref.host?.toLowerCase() ?? "";
  const host = MEDIA_HOST_RE.test(named) ? named : WHATSAPP_MEDIA_HOST;
  const url = `https://${host}${ref.path}`;
  // The host as the fetch reads it: name and port.
  return URL.parse(url)?.host === host ? url : null;
}

// The body, or null when it is longer than an encrypted file can be.
async function readBody(res: Response): Promise<Buffer | null> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, size);
    size += value.length;
    if (size > ENCRYPTED_MAX_BYTES) {
      void reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
}

// The plain file, or null when the key did not sign these bytes. Throws when
// they are signed and still do not decrypt.
function open(ref: WhatsAppMediaRef, sealed: Buffer): Buffer | null {
  if (sealed.length < BLOCK_BYTES + TAG_BYTES) return null;
  const keys = Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(ref.key, "base64"),
      "",
      KEY_INFO[ref.type],
      112,
    ),
  );
  const iv = keys.subarray(0, 16);
  const body = sealed.subarray(0, -TAG_BYTES);
  const tag = createHmac("sha256", keys.subarray(48, 80))
    .update(iv)
    .update(body)
    .digest()
    .subarray(0, TAG_BYTES);
  if (!timingSafeEqual(tag, sealed.subarray(-TAG_BYTES))) return null;
  const aes = createDecipheriv("aes-256-cbc", keys.subarray(16, 48), iv);
  return Buffer.concat([aes.update(body), aes.final()]);
}

// The file's bytes, "too_large" when it is over the limit, or null: not on the
// server any more, not what the key signed, or no answer in time. Never throws.
// The log says why, never where the file is or its key.
export async function downloadWhatsAppMedia(
  ref: WhatsAppMediaRef,
  deps: WhatsAppDownloadDeps,
): Promise<Uint8Array | "too_large" | null> {
  const failed = (why: string): null => {
    console.warn(`[whatsapp] a message's file was not fetched: ${why}`);
    return null;
  };
  const tooLarge = (): "too_large" => {
    failed("over the size limit");
    return "too_large";
  };
  const url = mediaUrl(ref);
  if (!url) return failed("its path is not valid");
  // The sender's size is a hint: the body is counted too.
  if (ref.size !== null && ref.size > WHATSAPP_FILE_MAX_BYTES)
    return tooLarge();
  const abort = new AbortController();
  // Until the whole body is there, not the headers only.
  const timer = setTimeout(
    () => abort.abort(),
    deps.timeoutMs ?? WHATSAPP_DOWNLOAD_TIMEOUT_MS,
  );
  try {
    const res = await deps.fetch(url, {
      headers: { Origin: "https://web.whatsapp.com" },
      // A redirect would let the answer choose the next host.
      redirect: "error",
      signal: abort.signal,
    });
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      return failed(`HTTP ${res.status}`);
    }
    const sealed = await readBody(res);
    if (!sealed) return tooLarge();
    const plain = open(ref, sealed);
    if (!plain) return failed("the signature is wrong");
    if (plain.length > WHATSAPP_FILE_MAX_BYTES) return tooLarge();
    return plain;
  } catch {
    return failed(
      abort.signal.aborted ? "no answer in time" : "the download failed",
    );
  } finally {
    clearTimeout(timer);
  }
}

// By media type, without its parameters. The sender's own string never gives
// a part of a name.
const EXTENSIONS = new Map([
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
  ["image/webp", ".webp"],
  ["video/mp4", ".mp4"],
  ["video/3gpp", ".3gp"],
  ["video/quicktime", ".mov"],
  ["audio/ogg", ".ogg"],
  ["audio/mpeg", ".mp3"],
  ["audio/mp4", ".m4a"],
  ["audio/aac", ".aac"],
  ["audio/wav", ".wav"],
]);

// The name the file is saved under: a document's own, else one from the kind
// and the media type ("photo.jpg", "voice.ogg").
export function mediaFileName(
  kind: WhatsAppMessageKind,
  mediaType: string,
  fileName?: string,
): string {
  const extension = EXTENSIONS.get(
    mediaType.split(";")[0].trim().toLowerCase(),
  );
  switch (kind) {
    case "photo":
      return `photo${extension ?? ".jpg"}`;
    case "video":
      return `video${extension ?? ".mp4"}`;
    case "voice note":
      return `voice${extension ?? ".ogg"}`;
    case "audio":
      return `audio${extension ?? ""}`;
    default:
      return fileName ?? "document";
  }
}
