// POST /phone-news for a member whom company sign-in paused. The rest of the
// route: test-support/routes-push-devices-rest.test.ts.

import { expect, it } from "bun:test";
import { PHONE_NEWS_PATH, phoneNewsResponse } from "./phone-news.ts";

it("gives a paused member's phone an empty answer, and does not say that it is over", async () => {
  const asked: string[] = [];
  const ask = (standing: "live" | "held") =>
    phoneNewsResponse(
      new Request(`http://localhost${PHONE_NEWS_PATH}`, {
        method: "POST",
        headers: { authorization: `Bearer ${"s".repeat(43)}` },
        body: JSON.stringify({ have: ["1"] }),
      }),
      {
        store: {
          phoneOfSecret: (secretHash) => ({
            id: "phone",
            userId: "ana",
            sessionIdHash: "session",
            secretHash,
            label: "iPhone",
            createdAt: 1,
          }),
        },
        phones: {
          news: (id) => {
            asked.push(id);
            return { items: [], more: ["2"], gone: [] };
          },
        },
        standing: () => standing,
      },
    );
  const held = await ask("held");
  expect([held.status, await held.json(), asked]).toEqual([
    200,
    { items: [], more: [], gone: [] },
    [],
  ]);
  expect(await (await ask("live")).json()).toMatchObject({ more: ["2"] });
});
