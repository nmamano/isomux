// Paired browsers and computers: the real pairing codes and stores (server/device-pairing.ts, browser-extension-store.ts, computer-store.ts).
// The TLA+ original is formal/sign-in/SignInCore.tla, SignInDevices.
import { BrowserExtensionStore } from "../../../server/browser-extension-store.ts";
import { ComputerStore } from "../../../server/computer-store.ts";
import {
  credentialHash,
  PAIRING_CODE_MS,
} from "../../../server/device-pairing.ts";
import { modelClock } from "../stand-ins/clock.ts";

// The configuration.
const MAX_STEPS: number = 6;
const MAX_CODES: number = 3;
const MAX_DEVICES: number = 2;
const EXPIRE: boolean = false;
const ORIGIN = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

type Member = "olga" | "max";
type Kind = "browser" | "computer";
type Slot = 0 | 1 | 2;

const now = () => modelClock.now;
const browsers = new BrowserExtensionStore("/browser-connections.json", now);
const computers = new ComputerStore("/computers.json", now);
let steps = 0;
let live: Record<Member, boolean> = { olga: true, max: true };
const agentManager: Member = "max"; // the agent that may make a code for its manager
let codes: { code: string; of: Member; kind: Kind }[] = [];
let devices: { credential: string; of: Member; kind: Kind }[] = [];
let spent: string[] = [];
let replaced: string[] = [];
let dead: string[] = [];
let faults = {
  twice: false,
  replaced: false,
  deleted: false,
  other: false,
  agent: false,
};

const exists = (member: string) => live[member as Member] === true;
const holderOf = (device: { credential: string; kind: Kind }) => {
  const hash = credentialHash(device.credential);
  return device.kind === "browser"
    ? browsers.memberForHash(hash, ORIGIN)
    : computers.computerForHash(hash)?.member;
};
const step = (allowed: boolean, make: () => boolean | void) => {
  if (steps === MAX_STEPS || !allowed) return;
  if (make() !== false) steps = steps + 1;
};

const mint = (member: Member, kind: Kind) => {
  const { code } =
    kind === "browser" ? browsers.pair(member) : computers.pair(member);
  replaced = [
    ...replaced,
    ...codes
      .filter(
        (c) => c.of === member && c.kind === kind && !replaced.includes(c.code),
      )
      .map((c) => c.code),
  ];
  codes = [...codes, { code, of: member, kind }];
};
// A member makes a code in their own session; an agent makes one for its manager.
export const mintCode = (member: Member, kind: Kind) =>
  step(codes.length < MAX_CODES && live[member], () => mint(member, kind));
export const agentMintsCode = (kind: Kind, asked: Member) =>
  step(codes.length < MAX_CODES && live[agentManager], () => {
    const member = agentManager;
    if (asked !== member || !live[member]) return false;
    if (member !== agentManager) faults = { ...faults, agent: true };
    mint(member, kind);
  });
export const codesExpire = () =>
  step(EXPIRE && codes.length > 0, () => {
    modelClock.now = modelClock.now + PAIRING_CODE_MS + 1;
  });

export const redeem = (which: Slot) =>
  step(devices.length < MAX_DEVICES && codes[which] !== undefined, () => {
    const { code, of, kind } = codes[which];
    let done: { member: string; credential: string } | undefined;
    try {
      done =
        kind === "browser"
          ? browsers.redeem(code, ORIGIN, exists)
          : computers.redeem(code, "", exists);
    } catch {
      done = undefined;
    }
    if (!done) return false;
    devices = [...devices, { credential: done.credential, of, kind }];
    faults = {
      ...faults,
      twice: faults.twice || spent.includes(code),
      replaced: faults.replaced || replaced.includes(code),
      deleted: faults.deleted || dead.includes(code),
      other: faults.other || done.member !== of,
    };
    spent = [...spent, code];
  });

const endAll = (member: Member) => {
  browsers.revoke(member);
  computers.revoke(member);
};
const madeFor = (member: Member) => [
  ...codes.filter((c) => c.of === member).map((c) => c.code),
  ...devices.filter((d) => d.of === member).map((d) => d.credential),
];
export const deleteMember = (member: Member) =>
  step(live[member], () => {
    dead = [...dead, ...madeFor(member).filter((made) => !dead.includes(made))];
    live = { ...live, [member]: false };
    endAll(member);
  });
export const restoreMember = (member: Member) =>
  step(!live[member], () => {
    live = { ...live, [member]: true };
  });
export const revokeMember = (member: Member) =>
  step(madeFor(member).length > 0, () => endAll(member));
export const unpair = (which: Slot) =>
  step(devices[which] !== undefined, () => {
    const device = devices[which];
    const hash = credentialHash(device.credential);
    if (device.kind === "browser") {
      const found = browsers.browserForHash(hash);
      return (
        found !== undefined &&
        browsers.revokeBrowser(found.member, found.browser.id) !== undefined
      );
    }
    const found = computers.computerForHash(hash);
    return (
      found !== undefined &&
      computers.revokeComputer(found.member, found.computer.id) !== undefined
    );
  });

export const codeSingleUse = (): boolean => !faults.twice;
export const replacedCodeDead = (): boolean => !faults.replaced;
export const deletedCodesDead = (): boolean => !faults.deleted;
export const pairingBindsMinter = (): boolean => !faults.other;
export const agentMintsForManager = (): boolean => !faults.agent;
export const deletedDevicesDead = (): boolean =>
  devices.every((device) => {
    const holder = holderOf(device);
    return (
      !dead.includes(device.credential) ||
      holder === undefined ||
      !live[holder as Member]
    );
  });
