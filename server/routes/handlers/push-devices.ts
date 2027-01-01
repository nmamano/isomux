// Push device handlers (opIds pushDevices.{list,add,remove,test}): the
// devices where a member turned on notifications for their pages.
//
// Self-only, the same gate as pagerSettings.*: the caller's cookie session or
// that member's own API token (cap user:env + selfUserOrApi), acting on the
// caller's userId. No response carries an endpoint or a device key.
//
// LEAF over the executor, the web push store and the delivery service.

import {
  authorizeAtWrite,
  ok,
  fail,
  noContent,
  type RouteHandler,
  memberIdOf,
} from "../executor.ts";
import type {
  PushDevicesRes,
  PushTestRes,
} from "../../../shared/contract-shapes.ts";
import {
  parsePhoneInput,
  parsePushDeviceInput,
  toPushDevice,
  WebPushUnavailableError,
  type WebPushStore,
} from "../../web-push-store.ts";
import { isP256PublicKey } from "../../web-push-crypto.ts";
import { MemberClosedError } from "../../member-removal.ts";

export interface PushDevicesDeps {
  store: WebPushStore;
  sendTest(userId: string, deviceId: string): Promise<PushTestRes | null>;
  // A device or phone of the member is saved (server/push-start.ts). Never
  // throws.
  deviceOn(userId: string): void;
}

// Every failure is answered here, never rethrown: the executor logs a thrown
// error in full, and an error here may quote an endpoint. MemberClosedError
// goes on: the executor answers it and logs nothing.
function guarded(handler: RouteHandler): RouteHandler {
  return async (ctx) => {
    try {
      return await handler(ctx);
    } catch (err) {
      if (err instanceof MemberClosedError) throw err;
      if (err instanceof WebPushUnavailableError) {
        return fail(500, "web_push_unavailable", err.message);
      }
      console.error("[web-push] a push device request failed");
      return fail(500, "web_push_failed");
    }
  };
}

export function pushDevicesHandlers(
  deps: PushDevicesDeps,
): Record<string, RouteHandler> {
  const handlers: Record<string, RouteHandler> = {
    "pushDevices.list": async (ctx) => {
      const userId = memberIdOf(ctx);
      const res: PushDevicesRes = {
        publicKey: (await deps.store.vapid()).publicKey,
        devices: [...deps.store.list(userId), ...deps.store.phones(userId)].map(
          toPushDevice,
        ),
      };
      return ok(res);
    },

    "pushDevices.add": async (ctx) => {
      const userId = memberIdOf(ctx);
      const parsed = parsePushDeviceInput(ctx.body ?? {});
      if (!parsed.ok) return fail(422, "invalid_request", parsed.message);
      if (!(await isP256PublicKey(parsed.input.p256dh))) {
        return fail(422, "invalid_request", "keys.p256dh is not on P-256");
      }
      const atWrite = authorizeAtWrite(ctx);
      try {
        const record = await deps.store.upsert(
          userId,
          parsed.input,
          atWrite.stillAllowed,
        );
        deps.deviceOn(userId);
        return ok(toPushDevice(record));
      } catch (err) {
        const refused = atWrite.refusal();
        if (refused) return refused;
        throw err;
      }
    },

    "pushPhones.add": async (ctx) => {
      const userId = memberIdOf(ctx);
      const parsed = parsePhoneInput(ctx.body ?? {});
      if (!parsed.ok) return fail(422, "invalid_request", parsed.message);
      const session = ctx.callerSessionIdHash;
      if (!session) return fail(403, "session_only");
      const atWrite = authorizeAtWrite(ctx);
      try {
        const record = await deps.store.savePhone(
          userId,
          session,
          parsed.input,
          atWrite.stillAllowed,
        );
        deps.deviceOn(userId);
        return ok(toPushDevice(record));
      } catch (err) {
        const refused = atWrite.refusal();
        if (refused) return refused;
        throw err;
      }
    },

    "pushDevices.remove": (ctx) => {
      const userId = memberIdOf(ctx);
      if (!deps.store.remove(userId, ctx.params.id)) {
        return fail(404, "not_found");
      }
      return noContent();
    },

    "pushDevices.test": async (ctx) => {
      const userId = memberIdOf(ctx);
      const res = await deps.sendTest(userId, ctx.params.id);
      return res ? ok(res) : fail(404, "not_found");
    },
  };
  return Object.fromEntries(
    Object.entries(handlers).map(([opId, h]) => [opId, guarded(h)]),
  );
}
