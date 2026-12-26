// Paired computers (the Isomux companion, internal-docs/computer-use.md).
// The credential is never saved, only its hash. Pairing codes live in
// memory (device-pairing.ts).
import { randomBytes } from "node:crypto";
import { readFileSync, renameSync } from "node:fs";
import { atomicWriteFileSync } from "./persistence";
import { browserDisplay } from "./browser-extension-display";
import { PairingCodes, credentialHash, deviceSecret } from "./device-pairing";

export type PairedComputer = {
  id: string;
  name: string;
  hash: string;
  pairedAt: number;
};
export const COMPUTER_NAME_MAX = 40;

const validHash = (hash: unknown): hash is string =>
  typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash);

// Display sanitization, then trim. Undefined when too long.
export function computerName(name: string): string | undefined {
  // browserDisplay drops control and bidi characters.
  const clean = browserDisplay("", name.slice(0, 200)).name.trim();
  return clean.length > COMPUTER_NAME_MAX ? undefined : clean;
}

export class ComputerStore {
  private records = Object.create(null) as Record<string, PairedComputer[]>;
  private codes: PairingCodes<null>;
  // An unreadable file is kept aside at the first write, never overwritten.
  private preserveSource = false;
  constructor(
    private path: string,
    private now = Date.now,
  ) {
    this.codes = new PairingCodes(() => this.now());
    try {
      const raw = JSON.parse(readFileSync(path, "utf8")) as {
        version?: unknown;
        members?: unknown;
      };
      if (
        !raw ||
        typeof raw !== "object" ||
        raw.version !== 1 ||
        !raw.members ||
        typeof raw.members !== "object" ||
        Array.isArray(raw.members)
      )
        throw new Error();
      for (const [member, entry] of Object.entries(raw.members)) {
        const list: unknown = (entry as { computers?: unknown } | null)
          ?.computers;
        if (!Array.isArray(list)) {
          this.preserveSource = true;
          continue;
        }
        const kept = (list as (Record<string, unknown> | null)[]).filter(
          (c): c is PairedComputer =>
            !!c &&
            typeof c.id === "string" &&
            /^[A-Za-z0-9_-]{1,64}$/.test(c.id) &&
            typeof c.name === "string" &&
            computerName(c.name) !== undefined &&
            validHash(c.hash) &&
            typeof c.pairedAt === "number" &&
            Number.isFinite(c.pairedAt),
        );
        if (kept.length !== list.length) this.preserveSource = true;
        if (kept.length)
          this.records[member] = kept.map((c) => ({
            id: c.id,
            name: computerName(c.name)!,
            hash: c.hash,
            pairedAt: c.pairedAt,
          }));
      }
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return;
      this.records = Object.create(null) as Record<string, PairedComputer[]>;
      this.preserveSource = true;
    }
  }
  computers(member: string): readonly Readonly<PairedComputer>[] {
    return this.records[member] ?? [];
  }
  private write(member: string, computers: PairedComputer[]): void {
    const next = { ...this.records, [member]: computers };
    if (!computers.length) delete next[member];
    let preserved: string | undefined;
    if (this.preserveSource) {
      preserved = `${this.path}.unavailable-${deviceSecret()}`;
      renameSync(this.path, preserved);
    }
    try {
      atomicWriteFileSync(
        this.path,
        JSON.stringify({
          version: 1,
          members: Object.fromEntries(
            Object.entries(next).map(([m, list]) => [m, { computers: list }]),
          ),
        }),
        0o600,
      );
    } catch (error) {
      if (preserved) renameSync(preserved, this.path);
      throw error;
    }
    this.preserveSource = false;
    this.records = next;
  }
  pair(member: string): { code: string; expiresAt: number } {
    return this.codes.issue(member, null);
  }
  private defaultName(member: string): string {
    const taken = new Set(this.computers(member).map((c) => c.name));
    let n = 1;
    while (taken.has(`Computer ${n}`)) n++;
    return `Computer ${n}`;
  }
  // The computer's name comes from the companion's hello; an empty or bad
  // one gets "Computer N". A pairing of a computer again (the companion
  // pairs only when it has lost its credential) replaces the member's
  // entries with the same name that are not connected now (`isLive`, by
  // credential hash), in the same write; a generated name replaces nothing.
  // `replaced` names the entries it replaced.
  redeem(
    code: string,
    name: string,
    memberExists: (member: string) => boolean,
    isLive: (hash: string) => boolean = () => true,
  ):
    | {
        member: string;
        computer: string;
        credential: string;
        replaced: string[];
      }
    | undefined {
    const redeemed = this.codes.redeem(code, memberExists);
    if (!redeemed) return undefined;
    const member = redeemed.member;
    const clean =
      typeof name === "string"
        ? (computerName(name) ?? computerName(name.slice(0, COMPUTER_NAME_MAX)))
        : undefined;
    const credential = deviceSecret();
    const computer: PairedComputer = {
      id: randomBytes(9).toString("base64url"),
      name: clean || this.defaultName(member),
      hash: credentialHash(credential),
      pairedAt: this.now(),
    };
    const replaced = clean
      ? this.computers(member).filter(
          (c) => c.name === clean && !isLive(c.hash),
        )
      : [];
    this.write(member, [
      ...this.computers(member).filter((c) => !replaced.includes(c)),
      computer,
    ]);
    return {
      member,
      computer: computer.id,
      credential,
      replaced: replaced.map((c) => c.id),
    };
  }
  computerForHash(
    hash: string,
  ): { member: string; computer: Readonly<PairedComputer> } | undefined {
    for (const member of Object.keys(this.records)) {
      const computer = this.records[member].find((c) => c.hash === hash);
      if (computer) return { member, computer };
    }
    return undefined;
  }
  // Returns the revoked computer's credential hash.
  revokeComputer(member: string, id: string): string | undefined {
    const computer = this.computers(member).find((c) => c.id === id);
    if (!computer) return undefined;
    this.write(
      member,
      this.computers(member).filter((c) => c !== computer),
    );
    return computer.hash;
  }
  // Whose pending code this is. It stays good.
  memberOfCode(code: unknown): string | undefined {
    return this.codes.memberOf(code);
  }
  // The member's pending code goes; what they paired stays.
  dropCode(member: string): void {
    this.codes.revoke(member);
  }
  // The member's pending code, then every computer of the member; returns
  // how many computers went. A failed write throws and leaves the computers;
  // the code is gone either way.
  revoke(member: string): number {
    this.codes.revoke(member);
    const count = this.computers(member).length;
    if (this.records[member]) this.write(member, []);
    return count;
  }
}
