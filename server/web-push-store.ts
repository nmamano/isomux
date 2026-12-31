// Web Push state: the deployment's VAPID key pair and the devices where
// members turned on notifications. One file, STATE_ROOT/web-push.json (mode
// 0600): it holds the VAPID private key, and an endpoint is where the server
// sends. Backups leave it out (server/backup.ts); after a restore the server
// makes new keys and members turn notifications on again.
//
// Load posture, the same as pager-settings.json:
//   - no file                 → empty; keys are made on first use
//   - unparsable / bad shape  → moved aside, start empty; if it cannot be
//                               moved aside, the store is unavailable
//   - unreadable (EACCES...)  → unavailable: calls throw
//
// LEAF: imports only the atomic writer, the crypto module and shared helpers.

import { readFileSync, renameSync } from "fs";
import { atomicWriteFileSync } from "./persistence.ts";
import { assertMemberOpen } from "./member-removal.ts";
import { errMessage } from "../shared/errors.ts";
import { base64UrlDecode, pushDeviceId } from "../shared/web-push.ts";
import type {
  PushDevice,
  PushDeviceFailure,
} from "../shared/contract-shapes.ts";
import { generateVapidKeys, type VapidKeys } from "./web-push-crypto.ts";

export interface PushDeviceRecord {
  id: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  createdAt: number;
  lastFailure?: PushDeviceFailure;
  // The relay said that this phone's address is dead.
  endedAt?: number;
}

// A member's rings (server/ask-rings.ts).
export interface RingState {
  // Asks opened before this time never ring and hold no other ask back: when
  // the member turned on their first device, or the update that brought rings.
  since: number;
  lastRingAt?: number;
  // The keys of the items a ring named and that were open at the last ring.
  rang?: string[];
}

interface WebPushFile {
  vapid?: VapidKeys & { createdAt: number };
  devices: PushDeviceRecord[];
  // By member id. An older release keeps it unread.
  rings?: Record<string, RingState>;
}

const LABEL_MAX = 80;
const ENDPOINT_MAX = 2048;

// How long an ended device stays in its member's list.
const ENDED_KEPT_MS = 90 * 24 * 60 * 60_000;

// Phones keep this name in their addresses, so it can never change.
const PUSH_RELAY_HOST = "push.isomux.com";

// The push services of the browsers that support Web Push, and the relay of
// our phone apps. The server POSTs to the saved endpoint, so any other host is
// refused at save time.
const PUSH_HOSTS: ReadonlyArray<string | RegExp> = [
  PUSH_RELAY_HOST,
  "fcm.googleapis.com",
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^([a-z0-9-]+\.)*push\.apple\.com$/,
  /^([a-z0-9-]+\.)*notify\.windows\.com$/,
];

// A phone in our app, behind the relay (push-relay/), and no browser.
export function isPushRelay(endpoint: string): boolean {
  return URL.parse(endpoint)?.hostname === PUSH_RELAY_HOST;
}

function isPushEndpoint(raw: string): boolean {
  if (raw.length > ENDPOINT_MAX) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.port !== "" || url.username !== "" || url.password !== "") {
    return false;
  }
  return PUSH_HOSTS.some((h) =>
    typeof h === "string" ? url.hostname === h : h.test(url.hostname),
  );
}

export interface PushDeviceInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  // PushDeviceReq has what they mean.
  replaces?: string;
  asked?: boolean;
}

// Validate a subscribe body (PushDeviceReq).
export function parsePushDeviceInput(
  raw: unknown,
): { ok: true; input: PushDeviceInput } | { ok: false; message: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, message: "body must be an object" };
  }
  const body = raw as Record<string, unknown>;
  if (typeof body.endpoint !== "string" || !isPushEndpoint(body.endpoint)) {
    return {
      ok: false,
      message:
        "endpoint must be an https URL of a browser push service or of the Isomux relay",
    };
  }
  const keys = body.keys as Record<string, unknown> | undefined;
  const p256dh = typeof keys?.p256dh === "string" ? keys.p256dh : "";
  const auth = typeof keys?.auth === "string" ? keys.auth : "";
  const point = base64UrlDecode(p256dh);
  if (!point || point.length !== 65 || point[0] !== 4) {
    return { ok: false, message: "keys.p256dh must be a P-256 public key" };
  }
  if (base64UrlDecode(auth)?.length !== 16) {
    return { ok: false, message: "keys.auth must be 16 bytes" };
  }
  if (body.label !== undefined && typeof body.label !== "string") {
    return { ok: false, message: "label must be a string" };
  }
  if (body.replaces !== undefined && typeof body.replaces !== "string") {
    return { ok: false, message: "replaces must be a string" };
  }
  if (body.asked !== undefined && typeof body.asked !== "boolean") {
    return { ok: false, message: "asked must be a boolean" };
  }
  return {
    ok: true,
    input: {
      endpoint: body.endpoint,
      p256dh,
      auth,
      label: (body.label ?? "").trim().slice(0, LABEL_MAX),
      ...(body.replaces === undefined ? {} : { replaces: body.replaces }),
      ...(body.asked === undefined ? {} : { asked: body.asked }),
    },
  };
}

export function toPushDevice(r: PushDeviceRecord): PushDevice {
  return {
    id: r.id,
    label: r.label,
    createdAt: r.createdAt,
    ...(r.lastFailure ? { lastFailure: r.lastFailure } : {}),
    ...(r.endedAt === undefined ? {} : { ended: true }),
  };
}

function isDevice(v: unknown): v is PushDeviceRecord {
  if (typeof v !== "object" || v === null) return false;
  const d = v as Record<string, unknown>;
  return (
    typeof d.id === "string" &&
    typeof d.userId === "string" &&
    typeof d.endpoint === "string" &&
    typeof d.p256dh === "string" &&
    typeof d.auth === "string" &&
    typeof d.label === "string" &&
    typeof d.createdAt === "number"
  );
}

function isFile(v: unknown): v is WebPushFile {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const f = v as Record<string, unknown>;
  const vapid = f.vapid as Record<string, unknown> | undefined;
  return (
    (vapid === undefined ||
      (typeof vapid === "object" &&
        vapid !== null &&
        typeof vapid.publicKey === "string" &&
        typeof vapid.privateKey === "string" &&
        typeof vapid.createdAt === "number")) &&
    Array.isArray(f.devices) &&
    f.devices.every(isDevice)
  );
}

function isRingState(v: unknown): v is RingState {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.since === "number" &&
    (r.lastRingAt === undefined || typeof r.lastRingAt === "number") &&
    (r.rang === undefined ||
      (Array.isArray(r.rang) && r.rang.every((k) => typeof k === "string")))
  );
}

// The good entries of a loaded `rings`. A bad one reads as none: it must not
// cost the file its devices and keys.
function ringsOf(v: unknown): Record<string, RingState> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  return Object.fromEntries(
    Object.entries(v).filter((e): e is [string, RingState] =>
      isRingState(e[1]),
    ),
  );
}

export type WebPushLoadResult =
  | { kind: "missing" }
  | { kind: "data"; value: unknown }
  | { kind: "corrupt" }
  | { kind: "unreadable" };

export interface WebPushPersistence {
  load(): WebPushLoadResult;
  // Durable write. MUST THROW on failure.
  save(file: WebPushFile): void;
  quarantine(): boolean;
}

export function createWebPushFilePersistence(path: string): WebPushPersistence {
  return {
    load() {
      let text: string;
      try {
        text = readFileSync(path, "utf-8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          return { kind: "missing" };
        }
        console.error(`[web-push] cannot read ${path}: ${errMessage(err)}`);
        return { kind: "unreadable" };
      }
      try {
        return { kind: "data", value: JSON.parse(text) };
      } catch {
        return { kind: "corrupt" };
      }
    },
    save(file) {
      atomicWriteFileSync(path, JSON.stringify(file, null, 2), 0o600);
    },
    quarantine() {
      const aside = `${path}.corrupt-${Date.now()}`;
      try {
        renameSync(path, aside);
        console.error(`[web-push] ${path} is corrupt; moved it to ${aside}`);
        return true;
      } catch (err) {
        console.error(
          `[web-push] ${path} is corrupt and could not be moved aside: ${errMessage(err)}`,
        );
        return false;
      }
    },
  };
}

export class WebPushUnavailableError extends Error {
  constructor() {
    super("the web push store is unavailable");
    this.name = "WebPushUnavailableError";
  }
}

// `stillAllowed` of an upsert said no.
export class PushDeviceRefusedError extends Error {
  constructor() {
    super("the device is not allowed any more");
    this.name = "PushDeviceRefusedError";
  }
}

// The device replaces one that is not in the member's list.
export class PushDeviceNotReplacedError extends Error {
  constructor() {
    super("the device to replace is not in the member's list");
    this.name = "PushDeviceNotReplacedError";
  }
}

// An ended device counts as removed: only listAll shows it, and a member can
// remove it or replace it.
export interface WebPushStore {
  // The key pair, made and saved on first use.
  vapid(): Promise<VapidKeys>;
  list(userId: string): PushDeviceRecord[];
  // Also the ended ones.
  listAll(userId: string): PushDeviceRecord[];
  get(id: string): PushDeviceRecord | null;
  // Save the device for this member. The same endpoint saved by another
  // member moves to this one: a device belongs to who turned it on last. An
  // ended one is live again.
  // With `replaces`: a device that this member has already stays as it is.
  // Else the new one takes the place of the old one, when the old one is in
  // this member's list (also as ended) or when the member asked for it. Else
  // it rejects with PushDeviceNotReplacedError. The old one leaves another
  // member's list only when it has the same `auth`.
  // `stillAllowed` is asked in the step of the write; a no rejects.
  upsert(
    userId: string,
    input: PushDeviceInput,
    stillAllowed?: () => boolean,
  ): Promise<PushDeviceRecord>;
  // False when the member has no device with this id.
  remove(userId: string, id: string): boolean;
  removeMember(userId: string): void;
  // The members with a device.
  memberIds(): string[];
  // Null for a member with no entry.
  ring(userId: string): RingState | null;
  // The ring that went out. Nothing for a member with no entry.
  saveRing(userId: string, lastRingAt: number, rang: readonly string[]): void;
  // At boot: an entry from now on for each member with a device and none.
  startRings(): void;
  // Delivery: the push service said the subscription is gone.
  drop(id: string): void;
  // Delivery: the relay said that the phone's address is dead.
  end(id: string): void;
  setFailure(id: string, failure: PushDeviceFailure | null): void;
}

export function createWebPushStore(
  persistence: WebPushPersistence,
  now: () => number = Date.now,
): WebPushStore {
  let file: WebPushFile = { devices: [] };
  let available = true;
  let making: Promise<VapidKeys> | null = null;

  const loaded = persistence.load();
  if (loaded.kind === "unreadable") {
    available = false;
  } else if (loaded.kind === "corrupt") {
    available = persistence.quarantine();
  } else if (loaded.kind === "data") {
    if (isFile(loaded.value))
      file = { ...loaded.value, rings: ringsOf(loaded.value.rings) };
    else available = persistence.quarantine();
  }

  const ensureAvailable = () => {
    if (!available) throw new WebPushUnavailableError();
  };

  const kept = (devices: PushDeviceRecord[]) =>
    devices.filter(
      (d) => d.endedAt === undefined || now() - d.endedAt < ENDED_KEPT_MS,
    );
  const live = () => file.devices.filter((d) => d.endedAt === undefined);

  const write = (changed: WebPushFile) => {
    const next = { ...changed, devices: kept(changed.devices) };
    persistence.save(next);
    file = next;
  };

  const ringOf = (userId: string): RingState | null =>
    file.rings && Object.hasOwn(file.rings, userId) ? file.rings[userId] : null;

  const withDevices = (devices: PushDeviceRecord[]) => {
    if (devices.length !== file.devices.length) write({ ...file, devices });
  };

  return {
    async vapid() {
      ensureAvailable();
      if (file.vapid) {
        return {
          publicKey: file.vapid.publicKey,
          privateKey: file.vapid.privateKey,
        };
      }
      // One key pair even when two requests ask at once.
      making ??= (async () => {
        try {
          const keys = await generateVapidKeys();
          write({ ...file, vapid: { ...keys, createdAt: now() } });
          return keys;
        } finally {
          making = null;
        }
      })();
      return making;
    },

    list(userId) {
      ensureAvailable();
      return live().filter((d) => d.userId === userId);
    },

    listAll(userId) {
      ensureAvailable();
      return kept(file.devices).filter((d) => d.userId === userId);
    },

    get(id) {
      ensureAvailable();
      return live().find((d) => d.id === id) ?? null;
    },

    async upsert(userId, input, stillAllowed) {
      ensureAvailable();
      const id = await pushDeviceId(input.endpoint);
      assertMemberOpen(userId);
      if (stillAllowed && !stillAllowed()) throw new PushDeviceRefusedError();
      const { replaces } = input;
      if (replaces !== undefined) {
        const here = live().find((d) => d.id === id && d.userId === userId);
        // The answer to an earlier try was lost.
        if (here) return here;
        const mine = kept(file.devices).some(
          (d) => d.id === replaces && d.userId === userId,
        );
        if (!mine && !input.asked) throw new PushDeviceNotReplacedError();
      }
      const record: PushDeviceRecord = {
        id,
        userId,
        endpoint: input.endpoint,
        p256dh: input.p256dh,
        auth: input.auth,
        label: input.label,
        createdAt: now(),
      };
      // The member's first device: their rings start now.
      const first = !live().some((d) => d.userId === userId);
      write({
        ...file,
        devices: [
          ...file.devices.filter((d) => {
            if (d.id === id) return false;
            if (d.id !== replaces) return true;
            // An id is no secret: only the same phone, which keeps its secret,
            // takes a device out of another member's list.
            return d.userId !== userId && d.auth !== input.auth;
          }),
          record,
        ],
        ...(first
          ? { rings: { ...file.rings, [userId]: { since: record.createdAt } } }
          : {}),
      });
      return record;
    },

    remove(userId, id) {
      ensureAvailable();
      const before = file.devices.length;
      withDevices(
        file.devices.filter((d) => !(d.id === id && d.userId === userId)),
      );
      return file.devices.length !== before;
    },

    removeMember(userId) {
      ensureAvailable();
      const devices = file.devices.filter((d) => d.userId !== userId);
      const { [userId]: ring, ...rings } = file.rings ?? {};
      if (ring || devices.length !== file.devices.length)
        write({ ...file, devices, rings });
    },

    memberIds() {
      ensureAvailable();
      return [...new Set(live().map((d) => d.userId))];
    },

    ring(userId) {
      ensureAvailable();
      return ringOf(userId);
    },

    saveRing(userId, lastRingAt, rang) {
      ensureAvailable();
      const entry = ringOf(userId);
      if (!entry) return;
      write({
        ...file,
        rings: {
          ...file.rings,
          [userId]: { since: entry.since, lastRingAt, rang: [...rang] },
        },
      });
    },

    startRings() {
      ensureAvailable();
      const since = now();
      const added = Object.fromEntries(
        live()
          .filter((d) => !ringOf(d.userId))
          .map((d) => [d.userId, { since }]),
      );
      if (Object.keys(added).length > 0)
        write({ ...file, rings: { ...file.rings, ...added } });
    },

    drop(id) {
      ensureAvailable();
      withDevices(file.devices.filter((d) => d.id !== id));
    },

    end(id) {
      ensureAvailable();
      const current = live().find((d) => d.id === id);
      if (!current) return;
      const { lastFailure: _lastFailure, ...rest } = current;
      const ended: PushDeviceRecord = { ...rest, endedAt: now() };
      write({
        ...file,
        devices: file.devices.map((d) => (d.id === id ? ended : d)),
      });
    },

    setFailure(id, failure) {
      ensureAvailable();
      const current = live().find((d) => d.id === id);
      if (!current || (current.lastFailure ?? null) === failure) return;
      const next: PushDeviceRecord = { ...current };
      if (failure) next.lastFailure = failure;
      else delete next.lastFailure;
      write({
        ...file,
        devices: file.devices.map((d) => (d.id === id ? next : d)),
      });
    },
  };
}
