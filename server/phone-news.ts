// POST /phone-news: an iPhone asks this office what is new
// (server/phone-notifications.ts). Before the auth wall, with no cookie: the
// phone's own secret is the only gate, and it opens nothing else. It reads, and
// it makes no session longer.

import { createHash } from "node:crypto";
import type { PhoneNewsReq, PhoneNewsRes } from "../shared/contract-shapes.ts";
import type { PhoneNotificationsService } from "./phone-notifications.ts";
import type { PhoneRecord, WebPushStore } from "./web-push-store.ts";

export const PHONE_NEWS_PATH = "/phone-news";
// The ids of a full list, with room to spare.
const BODY_MAX_BYTES = 64 * 1024;
const NOTHING: PhoneNewsRes = { items: [], more: [], gone: [] };

export interface PhoneNewsDeps {
  store: Pick<WebPushStore, "phoneOfSecret">;
  phones: Pick<PhoneNotificationsService, "news">;
  // "live"; "held": not now, for example a pause; "over": never again.
  standing: (phone: PhoneRecord) => "live" | "held" | "over";
}

const answer = (status: number, body?: PhoneNewsRes) =>
  Response.json(body ?? {}, {
    status,
    headers: { "Cache-Control": "no-store" },
  });

function parse(text: string): PhoneNewsReq | null {
  try {
    const { have, last } = JSON.parse(text) as Partial<PhoneNewsReq>;
    if (!Array.isArray(have) || !have.every((id) => typeof id === "string"))
      return null;
    return { have, last: last === true };
  } catch {
    return null;
  }
}

export async function phoneNewsResponse(
  req: Request,
  deps: PhoneNewsDeps,
): Promise<Response> {
  if (req.method !== "POST") return answer(405);
  const secret = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(
    req.headers.get("authorization") ?? "",
  )?.[1];
  if (!secret) return answer(401);
  const hash = createHash("sha256").update(secret).digest("base64url");
  // Null: this secret opens nothing. The row can go, or go to another member,
  // while the body comes.
  const look = () => {
    const phone = deps.store.phoneOfSecret(hash);
    const standing = phone && deps.standing(phone);
    return !phone || standing === "over" ? null : { phone, standing };
  };
  try {
    if (!look()) return answer(401);
    if (Number(req.headers.get("content-length") ?? 0) > BODY_MAX_BYTES)
      return answer(413);
    const text = await req.text();
    const asked = text.length <= BODY_MAX_BYTES ? parse(text) : null;
    if (!asked) return answer(422);
    const now = look();
    if (!now) return answer(401);
    if (now.standing === "held") return answer(200, NOTHING);
    return answer(
      200,
      deps.phones.news(now.phone.id, asked.have, asked.last === true),
    );
  } catch {
    // The store is unavailable. The phone asks again later.
    return answer(503);
  }
}
