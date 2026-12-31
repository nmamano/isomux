// A push-device-off ask (task e45ae707), through the real server: push turned
// off for one of the manager's devices. The agent gives a part of the
// device's name, or none; the member picks the device on the card, and Apply
// sends its id. The agent learns no device name and not whether one matches.
// The ask closes when the member removed a device that matches, or has none.
//
// Seam: startTestServer() with a stub webPushFetch.

import { beforeEach, describe, expect, it } from "bun:test";
import { actionAskOffice, outcome } from "./action-ask-office.ts";
import { webPushStore } from "../office-managers.ts";
import { signOutEnds } from "../office-sign-out.ts";
import type { PushDevice } from "../../shared/contract-shapes.ts";

const start = actionAskOffice();

// The push service refuses every subscription. A 403 drops a device at once;
// a 404 or 410 keeps one from the last 10 minutes (NEW_DEVICE_MS in
// server/web-push-delivery.ts).
let refuses = false;
beforeEach(() => {
  refuses = false;
});

const KEYS = {
  p256dh:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
};

async function office() {
  const o = await start({
    startServer: {
      webPushFetch: async () =>
        new Response(null, { status: refuses ? 403 : 201 }),
    },
  });
  type Who = keyof typeof o.members;
  const path = (who: Who) => `/api/users/${o.members[who].name}/push-devices`;
  let made = 0;
  return {
    ...o,
    // Push on for a device of the member: its id.
    async device(label: string, who: Who = "Morgan"): Promise<string> {
      const res = await o.asSession(o.members[who].session, "POST", path(who), {
        endpoint: `https://web.push.apple.com/device-${++made}`,
        keys: KEYS,
        label,
      });
      expect(res.status).toBe(200);
      return (res.body as PushDevice).id;
    },
    async remove(id: string) {
      const res = await o.asSession(
        o.members.Morgan.session,
        "DELETE",
        `${path("Morgan")}/${id}`,
      );
      expect(res.status).toBe(204);
    },
    // The Test button: with `refuses`, the server drops the device.
    async test(id: string) {
      const res = await o.asSession(
        o.members.Morgan.session,
        "POST",
        `${path("Morgan")}/${id}/test`,
      );
      expect(res.status).toBe(200);
    },
    devices: (who: Who = "Morgan") =>
      webPushStore.list(o.members[who].id).map((d) => d.id),
  };
}

const off = (device?: unknown) => ({
  kind: "push-device-off",
  ...(device === undefined ? {} : { device }),
});

describe("a push-device-off ask at create", () => {
  it("opens with the part of the name the agent gave or none, and answers the same whether a device matches", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const id = await o.device("Riverside iPhone 17");
    for (const step of [off("iphone"), off("Nokia"), off()]) {
      const entry = await o.opened(asker.id, step);
      expect(entry.step as unknown).toEqual(step);
      const said = JSON.stringify(entry);
      expect([said.includes("Riverside"), said.includes(id)]).toEqual([
        false,
        false,
      ]);
    }
    expect(o.devices()).toEqual([id]);
  });

  it("refuses a step that is not well formed (400), and one for a member who is not the manager with one answer whatever they have (400); with no device it is done (409 step_done)", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const caseys = await o.spawn("CaseyAgent", "Casey");
    for (const step of [off("phone"), off()])
      expect(outcome(await o.ask(asker.id, step))).toEqual({
        status: 409,
        code: "step_done",
      });
    const { name } = o.members.Morgan;
    const before = await o.ask(caseys.id, off("phone"), name);
    expect(outcome(before)).toEqual({ status: 400, code: "invalid_request" });
    const id = await o.device("iPhone");
    expect(await o.ask(caseys.id, off("phone"), name)).toEqual(before);
    for (const step of [off(""), off(7), { ...off(), deviceId: id }])
      expect({ step, ...outcome(await o.ask(asker.id, step)) }).toEqual({
        step,
        status: 400,
        code: "invalid_request",
      });
    expect(await o.openAsks("Morgan")).toBe(0);
  });
});

describe("a push-device-off ask at run", () => {
  it("Apply takes the member's own device that matches and no other; it turns that one off, and the agent does not hear its name", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const phone = await o.device("Riverside iPhone 17");
    const mac = await o.device("Mac");
    const caseys = await o.device("iPhone", "Casey");
    const entry = await o.opened(asker.id, off("iPhone"));
    expect((await o.apply("Morgan", entry.id)).status).toBe(400);
    for (const deviceId of [mac, caseys, "none"])
      expect({
        deviceId,
        ...outcome(await o.apply("Morgan", entry.id, { deviceId })),
      }).toEqual({ deviceId, status: 409, code: "device_not_matching" });
    await o.staysOpen(asker.id, entry.id);
    expect([o.devices(), o.devices("Casey")]).toEqual([[phone, mac], [caseys]]);

    const done = await o.apply("Morgan", entry.id, { deviceId: phone });
    expect(done.status).toBeLessThan(300);
    expect(o.devices()).toEqual([mac]);
    await o.closesDone(asker.id, entry.id);
    const lines = o.stepLines(asker.id);
    expect(lines.length).toBe(1);
    expect(lines[0]).not.toContain("Riverside");
  });

  it("with no name, any device of the member matches", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const phone = await o.device("iPhone");
    const mac = await o.device("Mac");
    const entry = await o.opened(asker.id, off());
    const done = await o.apply("Morgan", entry.id, { deviceId: mac });
    expect(done.status).toBeLessThan(300);
    expect(o.devices()).toEqual([phone]);
    await o.closesDone(asker.id, entry.id);
  });
});

describe("what closes a push-device-off ask by hand", () => {
  it("a removed device that matches, each ask its own, and not another one", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const phone = await o.device("Morgan's iPhone");
    const mac = await o.device("Mac");
    const tv = await o.device("TV");
    await o.device("Watch");
    const phoneAsk = await o.opened(asker.id, off("iphone"));
    const macAsk = await o.opened(asker.id, off("mac"));
    await o.remove(tv);
    await o.staysOpen(asker.id, phoneAsk.id);
    await o.staysOpen(asker.id, macAsk.id);
    await Promise.all([o.remove(phone), o.remove(mac)]);
    await o.closesDone(asker.id, phoneAsk.id);
    await o.closesDone(asker.id, macAsk.id);
  });

  it("not a removal from before the ask", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const old = await o.device("iPhone");
    const tv = await o.device("TV");
    const phone = await o.device("iPhone 17");
    await o.remove(old);
    const entry = await o.opened(asker.id, off("iPhone"));
    // Another removal makes the office look at the ask again.
    await o.remove(tv);
    await o.staysOpen(asker.id, entry.id);
    await o.remove(phone);
    await o.closesDone(asker.id, entry.id);
  });

  it("not a device that the push service dropped, while the member has another; the last one dropped closes it", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const phone = await o.device("iPhone");
    const mac = await o.device("Mac");
    const entry = await o.opened(asker.id, off("iPhone"));
    refuses = true;
    await o.test(phone);
    expect(o.devices()).toEqual([mac]);
    await o.staysOpen(asker.id, entry.id);
    await o.test(mac);
    expect(o.devices()).toEqual([]);
    await o.closesDone(asker.id, entry.id);
  });

  it("the operator's end of the member's notifications", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    await o.device("iPhone");
    const entry = await o.opened(asker.id, off("iPhone"));
    expect(signOutEnds.endNotifications(o.members.Morgan.id)).toMatchObject({
      devices: 1,
      saved: true,
    });
    await o.closesDone(asker.id, entry.id);
  });
});

describe("a push-device-off ask from /mcp", () => {
  it("open_ask keeps the part of the name", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    await o.device("iPhone");
    const open = await o.mcpAsk(asker.id);
    expect(await open(off("iPhone"))).toEqual(off("iPhone"));
  });
});
