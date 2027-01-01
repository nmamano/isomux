// Our phone app around the page and the office behind it, as far as
// notifications go (internal-docs/mobile-apps.md, section 7, "Notifications on
// and off"): the app keeps one registration, the office each member's devices.

import { appShell } from "./app-shell.ts";
import { ApiError, NoConnectionError, setApiShim } from "../api.ts";
import { pushDeviceId } from "../../shared/web-push.ts";
import type {
  PushDevice,
  PushDeviceReq,
  SignOutReq,
} from "../../shared/contract-shapes.ts";

export const OFFICE_KEY = "office-key";
export const ANA = { userId: "u-ana", username: "ana" };
export const BO = { userId: "u-bo", username: "bo" };
const PATH = /^\/api\/users\/([^/]+)\/push-devices(?:\/(.+))?$/;
const endpointOf = (address: string) =>
  `https://fcm.googleapis.com/fcm/send/${address}`;
export const idOf = (address: string) => pushDeviceId(endpointOf(address));

type Want = "on" | "off" | "state";

// How the office takes a sign-out. "lost" and "unsent": the page gets no
// answer, and the session is over or not. "proxy": the page of a proxy before
// the office, which does not say either. "locked": of a locked office. "over":
// the session had ended before.
export type SignOutAnswer =
  "ok" | "refused" | "locked" | "over" | "lost" | "unsent" | "proxy";

export function signOutError(answer: SignOutAnswer): Error | null {
  switch (answer) {
    case "ok":
      return null;
    case "refused":
      return new ApiError(409, "would_strand_office", "the last owner", {
        code: "would_strand_office",
        message: "the last owner",
      });
    case "locked":
      return new ApiError(503, "http_503", "locked", undefined, true);
    case "over":
      return new ApiError(401, "unauthenticated", "signed out", {
        code: "unauthenticated",
        message: "signed out",
      });
    case "proxy":
      return new ApiError(520, "http_520", "unknown");
    default:
      return new NoConnectionError();
  }
}

/** The app around the page, until the test deletes window.isomuxApp; and the
 * office's routes, until setApiShim(null). */
export function appPush() {
  const phone = {
    // Google's address of the registration, null with none. Google gives a new
    // one when the test sets another.
    address: null as string | null,
    // What the person or the phone says to the app's question.
    person: "yes" as "yes" | "no" | "denied" | "failed",
    // Of "failed".
    reason: undefined as string | undefined,
    // The app gives no answer while it is false.
    answers: true,
    // The wants of the page, in order.
    wants: [] as Want[],
    // Questions that wait for their answer, now and at most.
    open: 0,
    mostOpen: 0,
    // How often the app asked the person.
    asked: 0,
  };
  const office = {
    key: OFFICE_KEY,
    // By the name in the address. A device is in one list only.
    lists: { ana: [], bo: [] } as Record<string, PushDevice[]>,
    // Each request, "GET", "POST", "DELETE <id>" or "SIGN OUT".
    calls: [] as string[],
    saved: [] as PushDeviceReq[],
    signOut: "ok" as SignOutAnswer,
    // The body of each sign-out.
    signOuts: [] as (SignOutReq | undefined)[],
    isSignedIn: true,
    // Fails each request that starts with it.
    down: null as string | null,
    // A request that starts with it waits for the promise.
    slow: null as { call: string; until: Promise<void> } | null,
    async has(address: string, name = ANA.username) {
      const id = await idOf(address);
      office.lists[name].push({
        id,
        label: address,
        createdAt: 1,
        kind: "app",
      });
    },
    ids: (name = ANA.username) => office.lists[name].map(({ id }) => id),
  };

  function answerTo(want: Want): object {
    const { address, person, reason } = phone;
    if (address === null) {
      if (want !== "on") return { state: "off" };
      phone.asked++;
      if (person !== "yes")
        return { state: person === "no" ? "off" : person, reason };
      phone.address = `first-${phone.asked}`;
      return answerTo(want);
    }
    return {
      state: person === "denied" ? "denied" : "on",
      device: {
        endpoint: endpointOf(address),
        keys: { p256dh: "P", auth: "A" },
        label: "Phone",
      },
    };
  }

  const shell = appShell(
    ["notifications", "recording"],
    ({ type, want: asked, key }) => {
      if (type !== "notifications") return;
      const want = asked as Want;
      phone.wants.push(want);
      if (want === "off" || key !== office.key) phone.address = null;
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
    const isSignOut = method === "DELETE" && path === "/api/sessions/current";
    const [, name, id] = PATH.exec(path) ?? [];
    if (!name && !isSignOut) throw new ApiError(404, "not_found", path);
    const call = isSignOut ? "SIGN OUT" : id ? `${method} ${id}` : method;
    office.calls.push(call);
    if (office.slow && call.startsWith(office.slow.call))
      await office.slow.until;
    if (office.down !== null && call.startsWith(office.down))
      throw new ApiError(503, "down", "down");
    if (!office.isSignedIn) throw signOutError("over")!;
    const drop = (gone: string, from: string[]) => {
      for (const each of from)
        office.lists[each] = office.lists[each].filter((d) => d.id !== gone);
    };
    if (isSignOut) {
      const req = body as SignOutReq | undefined;
      office.signOuts.push(req);
      if (office.signOut === "ok" || office.signOut === "lost") {
        office.isSignedIn = false;
        for (const gone of req?.pushDevices ?? []) drop(gone, [ANA.username]);
      }
      const error = signOutError(office.signOut);
      if (error) throw error;
      return undefined;
    }
    if (method === "GET")
      return { publicKey: office.key, devices: [...office.lists[name]] };
    if (method === "DELETE") {
      if (!office.ids(name).includes(id))
        throw new ApiError(404, "not_found", "not found");
      drop(id, [name]);
      return undefined;
    }
    const device = body as PushDeviceReq;
    office.saved.push(device);
    const saved: PushDevice = {
      id: await pushDeviceId(device.endpoint),
      label: device.label ?? "",
      createdAt: 1,
      ...(device.kind ? { kind: device.kind } : {}),
    };
    drop(saved.id, Object.keys(office.lists));
    office.lists[name].push(saved);
    return saved;
  });

  return { phone, office, shell };
}
