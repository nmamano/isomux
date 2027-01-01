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
  PushDeviceKind,
} from "../shared/contract-shapes.ts";
import { generateVapidKeys, type VapidKeys } from "./web-push-crypto.ts";

export interface PushDeviceRecord {
  id: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  // Absent on an entry from before the field.
  kind?: PushDeviceKind;
  createdAt: number;
  lastFailure?: PushDeviceFailure;
}

// An iPhone with our app (server/phone-notifications.ts). It belongs to one
// session: the phone gets nothing after it.
export interface PhoneRecord {
  id: string;
  userId: string;
  sessionIdHash: string;
  secretHash: string;
  label: string;
  createdAt: number;
  // Sealed: only our server can open it.
  address?: string;
  lastFailure?: PushDeviceFailure;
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
  // An older release keeps it unread. In `devices` it would take an entry with
  // no endpoint for a broken file.
  phones?: PhoneRecord[];
  // By member id. An older release keeps it unread.
  rings?: Record<string, RingState>;
}

const LABEL_MAX = 80;
const ENDPOINT_MAX = 2048;

// The push services of the browsers that support Web Push. The server POSTs
// to the saved endpoint, so any other host is refused at save time.
const PUSH_HOSTS: ReadonlyArray<string | RegExp> = [
  "fcm.googleapis.com",
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^([a-z0-9-]+\.)*push\.apple\.com$/,
  /^([a-z0-9-]+\.)*notify\.windows\.com$/,
];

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
  kind?: PushDeviceKind;
}

// Validate a subscribe body: { endpoint, keys: { p256dh, auth }, label?, kind? }.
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
      message: "endpoint must be an https URL of a browser push service",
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
  const { kind } = body;
  if (kind !== undefined && kind !== "app" && kind !== "browser") {
    return { ok: false, message: 'kind must be "app" or "browser"' };
  }
  return {
    ok: true,
    input: {
      endpoint: body.endpoint,
      p256dh,
      auth,
      label: (body.label ?? "").trim().slice(0, LABEL_MAX),
      ...(kind ? { kind } : {}),
    },
  };
}

// "<number of the key>.<sealed>": wake-server/address.ts.
const WAKE_ADDRESS = /^[1-9][0-9]{0,2}\.[A-Za-z0-9_-]{40,900}$/;

export interface PhoneInput {
  secretHash: string;
  address?: string;
  label: string;
}

// Validate { secretHash, address?, label? }.
export function parsePhoneInput(
  raw: unknown,
): { ok: true; input: PhoneInput } | { ok: false; message: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, message: "body must be an object" };
  }
  const { secretHash, address, label = "" } = raw as Record<string, unknown>;
  if (
    typeof secretHash !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(secretHash)
  ) {
    return { ok: false, message: "secretHash must be a SHA-256 in base64url" };
  }
  if (
    address !== undefined &&
    (typeof address !== "string" || !WAKE_ADDRESS.test(address))
  ) {
    return { ok: false, message: "address must be a wake address of the app" };
  }
  if (typeof label !== "string") {
    return { ok: false, message: "label must be a string" };
  }
  return {
    ok: true,
    input: {
      secretHash,
      ...(address ? { address } : {}),
      label: label.trim().slice(0, LABEL_MAX),
    },
  };
}

// An entry with no word of its page: only Google's address is the one of a
// browser and of our Android app.
function kindOf(r: PushDeviceRecord | PhoneRecord): PushDeviceKind | undefined {
  if ("secretHash" in r) return "app";
  if (r.kind) return r.kind;
  return new URL(r.endpoint).hostname === "fcm.googleapis.com"
    ? undefined
    : "browser";
}

export function toPushDevice(r: PushDeviceRecord | PhoneRecord): PushDevice {
  const kind = kindOf(r);
  return {
    id: r.id,
    label: r.label,
    ...(kind ? { kind } : {}),
    createdAt: r.createdAt,
    ...(r.lastFailure ? { lastFailure: r.lastFailure } : {}),
    ...("secretHash" in r && !r.address ? { noAddress: true as const } : {}),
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

function isPhone(v: unknown): v is PhoneRecord {
  if (typeof v !== "object" || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.id === "string" &&
    typeof p.userId === "string" &&
    typeof p.sessionIdHash === "string" &&
    typeof p.secretHash === "string" &&
    typeof p.label === "string" &&
    typeof p.createdAt === "number" &&
    (p.address === undefined || typeof p.address === "string")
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

export interface WebPushStore {
  // The key pair, made and saved on first use.
  vapid(): Promise<VapidKeys>;
  list(userId: string): PushDeviceRecord[];
  get(id: string): PushDeviceRecord | null;
  // Save the device for this member. The same endpoint saved by another
  // member moves to this one: a device belongs to who turned it on last.
  // `stillAllowed` is asked in the step of the write; a no rejects.
  upsert(
    userId: string,
    input: PushDeviceInput,
    stillAllowed?: () => boolean,
  ): Promise<PushDeviceRecord>;
  // The member turned it off. False when they have no device with this id.
  remove(userId: string, id: string): boolean;
  // The devices the member turned off since the server started: the name and
  // when. In memory only; one that the push service dropped is not here.
  removals(userId: string): readonly { label: string; at: number }[];
  removeMember(userId: string): void;
  // The members with a device.
  memberIds(): string[];
  phones(userId: string): PhoneRecord[];
  phone(id: string): PhoneRecord | null;
  phoneOfSecret(secretHash: string): PhoneRecord | null;
  // Saves the phone of this session. It takes the place of an older one of the
  // same session, or with the same secret.
  savePhone(
    userId: string,
    sessionIdHash: string,
    input: PhoneInput,
    stillAllowed?: () => boolean,
  ): Promise<PhoneRecord>;
  // Our server said that the app is gone from the phone.
  dropPhoneAddress(id: string): void;
  setPhoneFailure(id: string, failure: PushDeviceFailure | null): void;
  // The phones whose session is over.
  dropPhones(isOver: (phone: PhoneRecord) => boolean): void;
  // Null for a member with no entry.
  ring(userId: string): RingState | null;
  // The ring that went out. Nothing for a member with no entry.
  saveRing(userId: string, lastRingAt: number, rang: readonly string[]): void;
  // At boot: an entry from now on for each member with a device and none.
  startRings(): void;
  // Delivery: the push service said the subscription is gone.
  drop(id: string): void;
  setFailure(id: string, failure: PushDeviceFailure | null): void;
}

export function createWebPushStore(
  persistence: WebPushPersistence,
  now: () => number = Date.now,
  // Called after a write that took devices away, for any reason.
  devicesGone: () => void = () => {},
): WebPushStore {
  let file: WebPushFile = { devices: [] };
  let available = true;
  let making: Promise<VapidKeys> | null = null;
  const removals = new Map<string, { label: string; at: number }[]>();

  const loaded = persistence.load();
  if (loaded.kind === "unreadable") {
    available = false;
  } else if (loaded.kind === "corrupt") {
    available = persistence.quarantine();
  } else if (loaded.kind === "data") {
    if (isFile(loaded.value))
      file = {
        ...loaded.value,
        phones: Array.isArray(loaded.value.phones)
          ? loaded.value.phones.filter(isPhone)
          : [],
        rings: ringsOf(loaded.value.rings),
      };
    else available = persistence.quarantine();
  }

  const ensureAvailable = () => {
    if (!available) throw new WebPushUnavailableError();
  };

  const write = (next: WebPushFile) => {
    persistence.save(next);
    file = next;
  };

  const ringOf = (userId: string): RingState | null =>
    file.rings && Object.hasOwn(file.rings, userId) ? file.rings[userId] : null;

  const phonesNow = () => file.phones ?? [];

  // The member's first device or phone: their rings start now.
  const ringsFrom = (userId: string, since: number) =>
    file.devices.some((d) => d.userId === userId) ||
    phonesNow().some((p) => p.userId === userId)
      ? {}
      : { rings: { ...file.rings, [userId]: { since } } };

  const changePhone = (id: string, change: Partial<PhoneRecord>) => {
    write({
      ...file,
      phones: phonesNow().map((p) => (p.id === id ? { ...p, ...change } : p)),
    });
  };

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
      return file.devices.filter((d) => d.userId === userId);
    },

    get(id) {
      ensureAvailable();
      return file.devices.find((d) => d.id === id) ?? null;
    },

    async upsert(userId, input, stillAllowed) {
      ensureAvailable();
      const id = await pushDeviceId(input.endpoint);
      assertMemberOpen(userId);
      if (stillAllowed && !stillAllowed()) throw new PushDeviceRefusedError();
      // The same registration, saved again: it is not new to its push service.
      const before = file.devices.find(
        (d) =>
          d.id === id &&
          d.userId === userId &&
          d.p256dh === input.p256dh &&
          d.auth === input.auth,
      );
      const record: PushDeviceRecord = {
        id,
        userId,
        endpoint: input.endpoint,
        p256dh: input.p256dh,
        auth: input.auth,
        label: input.label,
        ...(input.kind ? { kind: input.kind } : {}),
        createdAt: before?.createdAt ?? now(),
      };
      write({
        ...file,
        devices: [...file.devices.filter((d) => d.id !== id), record],
        ...ringsFrom(userId, record.createdAt),
      });
      return record;
    },

    remove(userId, id) {
      ensureAvailable();
      const mine = (d: { id: string; userId: string }) =>
        d.id === id && d.userId === userId;
      const device = file.devices.find(mine) ?? phonesNow().find(mine);
      if (!device) return false;
      write({
        ...file,
        devices: file.devices.filter((d) => d !== device),
        phones: phonesNow().filter((p) => p !== device),
      });
      removals.set(userId, [
        ...(removals.get(userId) ?? []),
        { label: device.label, at: now() },
      ]);
      devicesGone();
      return true;
    },

    removals: (userId) => removals.get(userId) ?? [],

    removeMember(userId) {
      ensureAvailable();
      const devices = file.devices.filter((d) => d.userId !== userId);
      const { [userId]: ring, ...rings } = file.rings ?? {};
      const phones = phonesNow().filter((p) => p.userId !== userId);
      const had =
        devices.length !== file.devices.length ||
        phones.length !== phonesNow().length;
      if (ring || had) write({ ...file, devices, phones, rings });
      removals.delete(userId);
      if (had) devicesGone();
    },

    memberIds() {
      ensureAvailable();
      return [
        ...new Set([...file.devices, ...phonesNow()].map((d) => d.userId)),
      ];
    },

    phones(userId) {
      ensureAvailable();
      return phonesNow().filter((p) => p.userId === userId);
    },

    phone(id) {
      ensureAvailable();
      return phonesNow().find((p) => p.id === id) ?? null;
    },

    phoneOfSecret(secretHash) {
      ensureAvailable();
      return phonesNow().find((p) => p.secretHash === secretHash) ?? null;
    },

    async savePhone(userId, sessionIdHash, input, stillAllowed) {
      ensureAvailable();
      const id = await pushDeviceId(input.secretHash);
      assertMemberOpen(userId);
      if (stillAllowed && !stillAllowed()) throw new PushDeviceRefusedError();
      const before = phonesNow().find((p) => p.id === id);
      const record: PhoneRecord = {
        id,
        userId,
        sessionIdHash,
        secretHash: input.secretHash,
        label: input.label,
        createdAt: before?.createdAt ?? now(),
        ...(input.address ? { address: input.address } : {}),
      };
      write({
        ...file,
        phones: [
          ...phonesNow().filter(
            (p) => p.id !== id && p.sessionIdHash !== sessionIdHash,
          ),
          record,
        ],
        ...ringsFrom(userId, record.createdAt),
      });
      return record;
    },

    dropPhoneAddress(id) {
      ensureAvailable();
      changePhone(id, { address: undefined });
    },

    setPhoneFailure(id, failure) {
      ensureAvailable();
      const current = phonesNow().find((p) => p.id === id);
      if (!current || (current.lastFailure ?? null) === failure) return;
      changePhone(id, { lastFailure: failure ?? undefined });
    },

    dropPhones(isOver) {
      ensureAvailable();
      const phones = phonesNow().filter((p) => !isOver(p));
      if (phones.length === phonesNow().length) return;
      write({ ...file, phones });
      devicesGone();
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
        [...file.devices, ...phonesNow()]
          .filter((d) => !ringOf(d.userId))
          .map((d) => [d.userId, { since }]),
      );
      if (Object.keys(added).length > 0)
        write({ ...file, rings: { ...file.rings, ...added } });
    },

    drop(id) {
      ensureAvailable();
      const before = file.devices.length;
      withDevices(file.devices.filter((d) => d.id !== id));
      if (file.devices.length !== before) devicesGone();
    },

    setFailure(id, failure) {
      ensureAvailable();
      const current = file.devices.find((d) => d.id === id);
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
