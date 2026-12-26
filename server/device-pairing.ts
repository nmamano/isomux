// Pairing and socket lifecycle shared by the device bridges: the browser
// extension (browser-extension-service.ts) and the computer companion
// (computer-service.ts). A pairing code is single-use, lives 5 minutes, only
// in memory, one per member; a credential is saved only as its SHA-256.
import { createHash, randomBytes } from "node:crypto";

// 256 bits, base64url (43 characters).
export function deviceSecret(): string {
  return randomBytes(32).toString("base64url");
}
export const validDeviceSecret = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
export function credentialHash(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export const PAIRING_CODE_MS = 5 * 60_000;

export class PairingCodes<Meta> {
  // Keyed by the code's hash, so the map never holds a live code.
  private codes = new Map<
    string,
    { member: string; expiresAt: number; meta: Meta }
  >();
  constructor(private now: () => number = Date.now) {}
  // A new code voids the member's previous one.
  issue(member: string, meta: Meta): { code: string; expiresAt: number } {
    for (const [hash, entry] of this.codes)
      if (entry.member === member || entry.expiresAt <= this.now())
        this.codes.delete(hash);
    const code = deviceSecret();
    const expiresAt = this.now() + PAIRING_CODE_MS;
    this.codes.set(credentialHash(code), { member, expiresAt, meta });
    return { code, expiresAt };
  }
  // Whose code this is, while it is good. It stays good.
  memberOf(code: unknown): string | undefined {
    if (!validDeviceSecret(code)) return undefined;
    const entry = this.codes.get(credentialHash(code));
    return entry && entry.expiresAt > this.now() ? entry.member : undefined;
  }
  // Single use. Undefined for an unknown, expired or malformed code, or a
  // member that no longer exists.
  redeem(
    code: string,
    memberExists: (member: string) => boolean,
  ): { member: string; meta: Meta } | undefined {
    if (!validDeviceSecret(code)) return undefined;
    const hash = credentialHash(code);
    const entry = this.codes.get(hash);
    if (!entry || entry.expiresAt <= this.now() || !memberExists(entry.member))
      return undefined;
    this.codes.delete(hash);
    return { member: entry.member, meta: entry.meta };
  }
  revoke(member: string): void {
    for (const [hash, entry] of this.codes)
      if (entry.member === member) this.codes.delete(hash);
  }
}

// The socket lifecycle: the first frame must be a valid hello within
// HELLO_DEADLINE_MS; then the office pings every PING_MS and ends a
// connection silent for PONG_OVERDUE_MS.
export const HELLO_DEADLINE_MS = 5000;
export const PING_MS = 15_000;
export const PONG_OVERDUE_MS = 45_000;

export interface DeviceSocketData {
  deadline?: ReturnType<typeof setTimeout>;
  heartbeat?: ReturnType<typeof setInterval>;
  // The last message from the device, of any kind: a sign of life.
  lastSeen?: number;
  closeCode?: number;
}

export function armHelloDeadline(
  data: DeviceSocketData,
  close: () => void,
): void {
  data.deadline = setTimeout(close, HELLO_DEADLINE_MS);
}
// After a valid hello: stop the deadline, start the heartbeat.
export function startHeartbeat(data: DeviceSocketData, beat: () => void): void {
  clearTimeout(data.deadline);
  data.lastSeen = Date.now();
  data.heartbeat = setInterval(beat, PING_MS);
  data.heartbeat.unref?.();
}
// Milliseconds since the last message when over PONG_OVERDUE_MS, else
// undefined.
export function overdue(
  data: DeviceSocketData,
  now = Date.now(),
): number | undefined {
  const silent = now - (data.lastSeen ?? now);
  return silent > PONG_OVERDUE_MS ? silent : undefined;
}
export function clearSocketTimers(data: DeviceSocketData): void {
  clearTimeout(data.deadline);
  clearInterval(data.heartbeat);
}
