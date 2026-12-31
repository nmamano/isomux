// Our phone app around the page and the office behind it, as far as
// notifications go (internal-docs/mobile-apps.md, section 7, "Notifications on
// and off"): the app keeps one registration, the office the member's devices.
// The office half swaps devices by the order of the plan.

import { appShell } from "./app-shell.ts";
import { ApiError, setApiShim } from "../api.ts";
import { pushDeviceId } from "../../shared/web-push.ts";
import type {
  PushDevice,
  PushDeviceReq,
} from "../../shared/contract-shapes.ts";

export const OFFICE_KEY = "office-key";
export const MEMBER = "ana";
const PATH = `/api/users/${MEMBER}/push-devices`;
const endpointOf = (address: string) => `https://push.isomux.com/${address}`;
export const idOf = (address: string) => pushDeviceId(endpointOf(address));

type Want = "on" | "off" | "state" | "saved";

/** The app around the page, until the test deletes window.isomuxApp; and the
 * office's routes, until setApiShim(null). */
export function appPush() {
  const phone = {
    // The relay's address of the registration, null with none.
    address: null as string | null,
    save: false,
    replaces: undefined as string | undefined,
    // What the person or the phone says to the app's question.
    person: "yes" as "yes" | "no" | "denied" | "failed",
    // The app gives no answer while it is false.
    answers: true,
    // The wants of the page, in order.
    wants: [] as Want[],
    keys: [] as unknown[],
    // Questions that wait for their answer, now and at most.
    open: 0,
    mostOpen: 0,
    // How often the app asked the person.
    asked: 0,
    /** The phone got a new address from Apple or Google. */
    async renew(address: string) {
      phone.replaces = await idOf(phone.address!);
      phone.address = address;
      phone.save = true;
    },
  };
  const office = {
    key: OFFICE_KEY,
    devices: [] as PushDevice[],
    // Each request, "GET", "POST" or "DELETE <id>".
    calls: [] as string[],
    saved: [] as PushDeviceReq[],
    // Fails each request that starts with it.
    down: null as string | null,
    // A request that starts with it waits for the promise.
    slow: null as { call: string; until: Promise<void> } | null,
    async has(address: string, more: Partial<PushDevice> = {}) {
      const device = { id: await idOf(address), label: address, createdAt: 1 };
      office.devices.push({ ...device, ...more });
    },
    ids: () => office.devices.map(({ id }) => id),
  };

  function answerTo(want: Want): object {
    const { address, save, replaces, person } = phone;
    if (address === null) {
      if (want !== "on") return { state: "off" };
      phone.asked++;
      if (person !== "yes") return { state: person === "no" ? "off" : person };
      phone.address = `first-${phone.asked}`;
      phone.save = true;
      return answerTo(want);
    }
    const device = {
      endpoint: endpointOf(address),
      keys: { p256dh: "P", auth: "A" },
      label: "Phone",
    };
    return {
      state: person === "denied" ? "denied" : "on",
      device,
      ...(save ? { save } : {}),
      ...(replaces ? { replaces } : {}),
    };
  }

  const shell = appShell(
    ["notifications", "badge", "recording"],
    ({ type, want: asked, key }) => {
      if (type !== "notifications") return;
      const want = asked as Want;
      phone.wants.push(want);
      phone.keys.push(key);
      if (want === "saved") {
        phone.save = false;
        phone.replaces = undefined;
        return;
      }
      if (want === "off" || key !== office.key) {
        phone.address = null;
        phone.save = false;
        phone.replaces = undefined;
      }
      if (want === "off") return;
      phone.mostOpen = Math.max(phone.mostOpen, ++phone.open);
      if (!phone.answers) return;
      const answer = { type: "notifications", want, ...answerTo(want) };
      queueMicrotask(() => {
        phone.open--;
        shell.say(answer);
      });
    },
  );

  setApiShim(async (method, path, body) => {
    const id = path.slice(PATH.length + 1);
    const call = id ? `${method} ${id}` : method;
    if (path.startsWith(PATH)) office.calls.push(call);
    if (office.slow && call.startsWith(office.slow.call))
      await office.slow.until;
    if (office.down !== null && call.startsWith(office.down))
      throw new ApiError(503, "down", "down");
    if (method === "GET")
      return { publicKey: office.key, devices: [...office.devices] };
    if (method === "DELETE") {
      office.devices = office.devices.filter((d) => d.id !== id);
      return undefined;
    }
    const device = body as PushDeviceReq;
    office.saved.push(device);
    const saved: PushDevice = {
      id: await pushDeviceId(device.endpoint),
      label: device.label ?? "",
      createdAt: 1,
    };
    const { replaces, asked } = device;
    if (office.ids().includes(saved.id)) return saved;
    if (replaces && !asked && !office.ids().includes(replaces))
      throw new ApiError(409, "conflict", "conflict");
    office.devices = [
      ...office.devices.filter((d) => d.id !== replaces),
      saved,
    ];
    return saved;
  });

  return { phone, office, shell };
}
