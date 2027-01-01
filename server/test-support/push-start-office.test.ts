// How a member's notifications begin, in a real office (task 04db1d0c). The
// rules are server/push-start.test.ts; this is the wiring.
//
// Pins: the first device or iPhone takes the rooms on the tab bar to Push and
// answers to "once", over the routes that save one; a later room of a raised
// member starts at Push on each path that brings one (a create, a grant, a
// promotion), also in the record that the member's page gets; a member from
// before the update keeps what they have; no member writes the mark.
//
// Seam: startTestServer(). Zero LLM, no push service.

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { getUserByName } from "../users.ts";
import { LOBBY_ROOM_ID, type UserRecord } from "../../shared/types.ts";
import type { PagerSettingsRes } from "../../shared/contract-shapes.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

interface Who {
  username: string;
  rawSessionId: string;
}

async function call(
  srv: TestServer,
  who: Who,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const res = await srv.http(path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    rawSessionId: who.rawSessionId,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

let devices = 0;
async function addDevice(srv: TestServer, who: Who) {
  const r = await call(
    srv,
    who,
    "POST",
    `/api/users/${who.username}/push-devices`,
    {
      endpoint: `https://web.push.apple.com/device-${++devices}`,
      keys: {
        p256dh:
          "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        auth: "BTBZMqHH6r4Tts7J_aSIgg",
      },
    },
  );
  expect(r.status).toBe(200);
}

const record = (who: Who) => getUserByName(who.username)!;
const pushed = (who: Who) => [...record(who).pushRooms].sort();
const answers = async (srv: TestServer, who: Who) =>
  (
    (await call(srv, who, "GET", `/api/users/${who.username}/pager-settings`))
      .body as PagerSettingsRes
  ).answerRings;

async function newRoom(srv: TestServer, who: Who, name: string) {
  const r = await call(srv, who, "POST", "/api/rooms", { name });
  expect(r.status).toBe(201);
  return (r.body as { room: { id: string } }).room.id;
}

// The rooms at Push in the last record that the member's page got.
async function pageShows(srv: TestServer, who: Who, act: () => Promise<void>) {
  const page = await srv.connectWs(who.rawSessionId);
  await page.waitFor("presence_list");
  await act();
  const bag = () => page.messages as { type: string; user?: UserRecord }[];
  const pongs = () => bag().filter((m) => m.type === "pong").length;
  const before = pongs();
  page.send({ type: "ping" });
  for (const end = Date.now() + 2000; pongs() === before;) {
    if (Date.now() > end) throw new Error("no pong");
    await new Promise((r) => setTimeout(r, 5));
  }
  const last = bag()
    .filter((m) => m.type === "user_self_updated")
    .at(-1);
  if (!last?.user) throw new Error("the page got no record");
  return [...last.user.pushRooms].sort();
}

async function office() {
  const srv = (server = await startTestServer());
  const morgan = await srv.seedOwner("Morgan");
  const first = srv.agentManager.getOrdinaryRooms()[0].id;
  return { srv, morgan, first };
}

describe("push start: the first device in an office", () => {
  it("takes the rooms on the tab bar to Push, and answers ring the first only; a second device changes nothing", async () => {
    const { srv, morgan, first } = await office();
    const shown = await newRoom(srv, morgan, "Shown");
    const hidden = await newRoom(srv, morgan, "Hidden");
    const tucked = await newRoom(srv, morgan, "Tucked");
    for (const [list, body] of [
      ["shown", { shown: [LOBBY_ROOM_ID, first, shown, tucked] }],
      ["tucked", { tucked: [tucked] }],
    ] as const)
      expect(
        (await call(srv, morgan, "PUT", `/api/me/view/${list}`, body)).status,
      ).toBe(204);
    expect(pushed(morgan)).toEqual([]);
    expect(await answers(srv, morgan)).toBe("every");

    const shows = await pageShows(srv, morgan, () => addDevice(srv, morgan));
    expect(pushed(morgan)).toEqual([first, shown].sort());
    expect(shows).toEqual(pushed(morgan));
    expect(record(morgan).notifRooms).toEqual(
      expect.arrayContaining([first, shown]),
    );
    expect(record(morgan).hidden).toContain(hidden);
    expect(await answers(srv, morgan)).toBe("once");

    const change = await call(
      srv,
      morgan,
      "PATCH",
      `/api/users/${morgan.username}/pager-settings`,
      { answerRings: "every" },
    );
    expect(change.status).toBe(200);
    await call(srv, morgan, "PUT", "/api/me/view/push-rooms", {
      pushRooms: [first],
    });
    await addDevice(srv, morgan);
    expect(pushed(morgan)).toEqual([first]);
    expect(await answers(srv, morgan)).toBe("every");
  });

  it("an iPhone with our app does the same", async () => {
    const { srv, morgan, first } = await office();
    const r = await call(srv, morgan, "POST", "/api/me/push-phone", {
      secretHash: "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU",
      label: "iPhone",
    });
    expect(r.status).toBe(200);
    expect(pushed(morgan)).toEqual([first]);
    expect(await answers(srv, morgan)).toBe("once");
  });
});

describe("push start: a room that comes later", () => {
  it("a new room starts at Push for its creator and for every raised owner, and for nobody else", async () => {
    const { srv, morgan, first } = await office();
    const olga = await srv.seedMember("Olga");
    const mia = await srv.seedMember("Mia");
    const pat = await srv.seedMember("Pat");
    const promoted = await call(srv, morgan, "PATCH", "/api/users/Olga", {
      role: "owner",
    });
    expect(promoted.status).toBe(200);
    for (const who of [morgan, mia, pat]) await addDevice(srv, who);

    // Olga sees it too, and she has no device.
    let made = "";
    const shows = await pageShows(srv, morgan, async () => {
      made = await newRoom(srv, mia, "Mia's");
    });
    expect(pushed(mia)).toEqual([made]);
    expect(pushed(morgan)).toEqual([first, made].sort());
    expect(shows).toEqual(pushed(morgan));
    expect(pushed(olga)).toEqual([]);
    expect(pushed(pat)).toEqual([]);

    // Morgan turned every room off.
    await call(srv, morgan, "PUT", "/api/me/view/push-rooms", {
      pushRooms: [],
    });
    let next = "";
    const miaShows = await pageShows(srv, mia, async () => {
      next = await newRoom(srv, mia, "Another");
    });
    expect(pushed(mia)).toEqual([made, next].sort());
    expect(miaShows).toEqual(pushed(mia));
    expect(pushed(morgan)).toEqual([]);
  });

  it("a grant and a promotion bring their rooms at Push, in the record that the page gets", async () => {
    const { srv, morgan, first } = await office();
    const other = await newRoom(srv, morgan, "Other");
    const third = await newRoom(srv, morgan, "Third");
    const mia = await srv.seedMember("Mia");
    await addDevice(srv, mia);
    // With no room yet, the first one that comes rings.
    const grant = (rooms: string[]) => async () => {
      const r = await call(srv, morgan, "PUT", "/api/users/Mia/access", {
        allowedRooms: rooms,
      });
      expect(r.status).toBe(200);
    };
    expect(await pageShows(srv, mia, grant([first]))).toEqual([first]);
    expect(await pageShows(srv, mia, grant([first, other]))).toEqual(
      [first, other].sort(),
    );
    expect(pushed(mia)).toEqual([first, other].sort());
    // A grant that is taken back takes its Push with it.
    expect(await pageShows(srv, mia, grant([first]))).toEqual([first]);

    const shows = await pageShows(srv, mia, async () => {
      const r = await call(srv, morgan, "PATCH", "/api/users/Mia", {
        role: "owner",
      });
      expect(r.status).toBe(200);
    });
    expect(shows).toEqual([first, other, third].sort());
    expect(pushed(mia)).toEqual(shows);
  });
});

describe("push start: who was there before", () => {
  it("a member with a device, or a room at Push, keeps what they have after the update; a new member starts as new", async () => {
    const { srv, morgan, first } = await office();
    const mia = await srv.seedMember("Mia");
    const pat = await srv.seedMember("Pat");
    const grant = async (name: string) =>
      expect(
        (
          await call(srv, morgan, "PUT", `/api/users/${name}/access`, {
            allowedRooms: [first],
          })
        ).status,
      ).toBe(200);
    await grant("Mia");
    await grant("Pat");
    await addDevice(srv, morgan);
    await call(srv, mia, "PUT", "/api/me/view/push-rooms", {
      pushRooms: [first],
    });

    // The files as the release before this one left them: no mark, and
    // Morgan had a device with every room at Sound.
    const again = (server = await srv.restart({
      beforeBoot: () => {
        const users = join(srv.stateRoot, "users.json");
        const text = readFileSync(users, "utf8");
        expect(text).toContain('"pushStart"');
        const file = JSON.parse(text, function (key, value) {
          if (key === "pushStart") return undefined;
          return key === "pushRooms" && this.name === "Morgan" ? [] : value;
        });
        writeFileSync(users, JSON.stringify(file));
        writeFileSync(join(srv.stateRoot, "pager-settings.json"), "{}");
      },
    }));
    for (const who of [morgan, mia, pat]) await addDevice(again, who);
    expect(pushed(morgan)).toEqual([]);
    expect(pushed(mia)).toEqual([first]);
    expect(pushed(pat)).toEqual([first]);
    expect(await answers(again, morgan)).toBe("every");
    expect(await answers(again, mia)).toBe("every");
    expect(await answers(again, pat)).toBe("once");

    // The marks are saved: later rooms come as before for the two.
    const next = (server = await again.restart());
    const made = await newRoom(next, mia, "Mia's");
    expect(pushed(morgan)).toEqual([]);
    expect(pushed(mia)).toEqual([first]);
    const r = await call(next, morgan, "PUT", "/api/users/Pat/access", {
      allowedRooms: [first, made],
    });
    expect(r.status).toBe(200);
    expect(pushed(pat)).toEqual([first, made].sort());
  });
});

describe("push start: the mark", () => {
  it("is the server's alone: an edit of the member's record cannot set it", async () => {
    const { srv, morgan, first } = await office();
    await call(srv, morgan, "PATCH", `/api/users/${morgan.username}`, {
      name: "Morgan",
      memberPrompt: "Short answers.",
      pushStart: "kept",
    });
    await addDevice(srv, morgan);
    expect(pushed(morgan)).toEqual([first]);
  });
});
