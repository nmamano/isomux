// The viewer's own settings, and each member's tokens, pager and devices.
import type {
  PreferencesReq,
  PagerSettingsReq,
  PagerSettingsRes,
  TuckedRoomsReq,
  PinnedReq,
  InboxSeenReq,
  PushRoomsReq,
  ApiTokenCreateReq,
  ApiTokenWire,
} from "../../shared/contract-shapes.ts";
import { withDemoVoice } from "../demo-voice.ts";
import type { UserRecord } from "../../shared/types.ts";
import { ordinaryRooms } from "../../shared/types.ts";
import { shimEmit } from "../ws.ts";
import { ApiError } from "../api.ts";
import {
  DAY_MS,
  type DemoCall,
  NO_ROUTE,
  sessionContext,
  state,
  users,
} from "./state.ts";

let demoApiTokens: ApiTokenWire[] = [];
const demoMemberApiTokens: Record<string, ApiTokenWire[]> = {
  marco: [
    {
      id: "5d3e7a1c9b2f4e60",
      name: "Marco's phone",
      tokenPrefix: "isomux_pat_7Kq2xR9m",
      createdAt: Date.now() - 12 * DAY_MS,
      expiresAt: Date.now() + 18 * DAY_MS,
      lastUsedAt: Date.now() - 3 * 60 * 60 * 1000,
    },
  ],
};
// Each member's pager settings, by lower-case name: an owner sets another
// member's too (task 7a3b4114).
const demoPagerSettingsByName = new Map<string, PagerSettingsRes>();
export function demoPagerSettingsOf(username: string): PagerSettingsRes {
  const key = username.toLowerCase();
  let found = demoPagerSettingsByName.get(key);
  if (!found) {
    found = {
      webhookUrlMasked: null,
      discordUserId: null,
      repeatMinutes: 5,
      pagesRing: true,
      askRings: "once",
      messageRings: "every",
      answerRings: "every",
    };
    demoPagerSettingsByName.set(key, found);
  }
  return found;
}

export function meRoutes(call: DemoCall): unknown {
  const { method, pathname, route, body } = call;
  if (method === "DELETE" && pathname.startsWith("/api/me/api-tokens/")) {
    const id = decodeURIComponent(pathname.slice("/api/me/api-tokens/".length));
    demoApiTokens = demoApiTokens.filter((token) => token.id !== id);
    return undefined;
  }
  switch (route) {
    // view.setOrder - per-user view order is not modeled in the single-user
    // demo, so reorder is a no-op (matching the pre-cutover demo, where
    // reorder_rooms had no handleCommand case and was silently dropped).
    case "PUT /api/me/view/order":
      return undefined;
    // view.setNotifRooms - self view prefs aren't modeled per-user in the
    // single-user demo (same as view/order). No-op; the modal + the legacy-pref
    // migration close optimistically. (Default Room was removed.)
    case "PUT /api/me/view/notif-rooms":
      return undefined;
    // view.setShown - hide/show rooms is likewise not modeled in the demo.
    case "PUT /api/me/view/shown":
      return undefined;
    // view.setTucked round-trips, like prefs.update below: the tab bar reads
    // tucked straight off the self record.
    case "PUT /api/me/view/tucked": {
      const b = (body ?? {}) as TuckedRoomsReq;
      const selfId = sessionContext?.userId ?? null;
      const existing = selfId
        ? [...users.values()].find((u) => u.id === selfId)
        : undefined;
      if (!existing || !Array.isArray(b.tucked)) return undefined;
      const updated: UserRecord = { ...existing, tucked: [...b.tucked] };
      users.set(updated.name.toLowerCase(), updated);
      shimEmit({ type: "user_self_updated", user: updated });
      return undefined;
    }
    // view.setPinned round-trips too, so the sidebar's Pinned list keeps a pin.
    case "PUT /api/me/view/pinned": {
      const b = (body ?? {}) as PinnedReq;
      const selfId = sessionContext?.userId ?? null;
      const existing = selfId
        ? [...users.values()].find((u) => u.id === selfId)
        : undefined;
      if (!existing || !Array.isArray(b.pinned)) return undefined;
      const updated: UserRecord = { ...existing, pinnedAgents: [...b.pinned] };
      users.set(updated.name.toLowerCase(), updated);
      shimEmit({ type: "user_self_updated", user: updated });
      return undefined;
    }
    // view.markInboxSeen round-trips too (task 64d3950a), so the Inbox badge
    // clears once the visitor opens the Asks tab.
    case "POST /api/me/view/inbox-seen": {
      const b = (body ?? {}) as InboxSeenReq;
      const selfId = sessionContext?.userId ?? null;
      const existing = selfId
        ? [...users.values()].find((u) => u.id === selfId)
        : undefined;
      if (!existing || !Array.isArray(b.keys)) return undefined;
      const updated: UserRecord = {
        ...existing,
        inboxSeen: [...new Set([...(existing.inboxSeen ?? []), ...b.keys])],
      };
      users.set(updated.name.toLowerCase(), updated);
      shimEmit({ type: "user_self_updated", user: updated });
      return undefined;
    }
    // view.setPushRooms round-trips too, so the Devices box keeps its tick.
    case "PUT /api/me/view/push-rooms": {
      const b = (body ?? {}) as PushRoomsReq;
      const selfId = sessionContext?.userId ?? null;
      const existing = selfId
        ? [...users.values()].find((u) => u.id === selfId)
        : undefined;
      if (!existing || !Array.isArray(b.pushRooms)) return undefined;
      const updated: UserRecord = { ...existing, pushRooms: [...b.pushRooms] };
      users.set(updated.name.toLowerCase(), updated);
      shimEmit({ type: "user_self_updated", user: updated });
      return undefined;
    }
    // prefs.update - personal preferences DO round-trip in the demo (unlike the
    // view prefs above): the Preferences pane reads them straight back off the
    // user record, so a no-op would leave the visitor's pick snapping back and
    // looking broken. The language pick reaches the demo's speech surfaces,
    // and the recording mode word list reaches the demo's recording mode.
    case "PATCH /api/me/preferences": {
      const b = (body ?? {}) as PreferencesReq;
      const selfId = sessionContext?.userId ?? null;
      const existing = selfId
        ? [...users.values()].find((u) => u.id === selfId)
        : undefined;
      if (!existing) return undefined;
      const updated: UserRecord = {
        ...withDemoVoice(existing, b),
        language: b.language !== undefined ? b.language : existing.language,
        ...(b.theme !== undefined ? { theme: b.theme } : {}),
        ...(b.recordingWords !== undefined
          ? { recordingWords: b.recordingWords }
          : {}),
      };
      users.set(updated.name.toLowerCase(), updated);
      shimEmit({ type: "user_updated", user: updated });
      return undefined;
    }
    case "GET /api/me/api-tokens":
      return { apiTokens: [...demoApiTokens] };
    case "POST /api/me/api-tokens": {
      const b = (body ?? {}) as ApiTokenCreateReq;
      const now = Date.now();
      // 16 hex characters, as the server's ids.
      const id = now.toString(16).padStart(16, "3f9c2");
      const apiToken: ApiTokenWire = {
        id,
        name: b.name,
        tokenPrefix: "isomux_pat_demo",
        createdAt: now,
        expiresAt:
          b.expiresInDays === null
            ? null
            : now + b.expiresInDays * 24 * 60 * 60 * 1000,
        lastUsedAt: null,
        ...(b.limits ? { limits: b.limits } : {}),
      };
      demoApiTokens = [apiToken, ...demoApiTokens];
      return { token: `isomux_pat_demo_${id}`, apiToken };
    }
    // view.listRooms - the demo user is an owner with no hidden rooms, so the
    // accessible set is exactly the live rooms list.
    case "GET /api/me/rooms":
      return {
        // Ordinary rooms only, as the server: never the lobby.
        rooms: ordinaryRooms(state.getState().rooms).map((r) => ({
          id: r.id,
          name: r.name,
        })),
      };
  }
  // pushDevices.* - the demo has no push keys: an empty key tells the
  // settings block that this office cannot send notifications.
  if (/^\/api\/users\/[^/]+\/push-devices(\/.*)?$/.test(pathname)) {
    if (method !== "GET" || !pathname.endsWith("/push-devices")) {
      throw new ApiError(404, "not_found", "");
    }
    return { publicKey: "", devices: [] };
  }
  // pagerSettings.* - the visitor's own pager settings round-trip in memory,
  // and the test send always "arrives": the demo has no Discord to reach.
  // Only the mask is kept, as the server returns nothing more.
  const pagerSettingsMatch = pathname.match(
    /^\/api\/users\/([^/]+)\/pager-settings(\/test)?$/,
  );
  if (pagerSettingsMatch) {
    const demoPagerSettings = demoPagerSettingsOf(
      decodeURIComponent(pagerSettingsMatch[1]),
    );
    if (pagerSettingsMatch[2]) {
      if (method !== "POST") throw new ApiError(405, "method_not_allowed", "");
      return demoPagerSettings.webhookUrlMasked
        ? { delivered: true }
        : { delivered: false, failure: "no_webhook" };
    }
    if (method === "PATCH") {
      const b = (body ?? {}) as PagerSettingsReq;
      if (b.webhookUrl !== undefined) {
        demoPagerSettings.webhookUrlMasked = b.webhookUrl
          ? `https://discord.com/api/webhooks/…${b.webhookUrl.slice(-4)}`
          : null;
      }
      if (b.discordUserId !== undefined) {
        demoPagerSettings.discordUserId = b.discordUserId;
      }
      if (b.repeatMinutes !== undefined) {
        demoPagerSettings.repeatMinutes = b.repeatMinutes;
      }
      for (const key of [
        "pagesRing",
        "askRings",
        "messageRings",
        "answerRings",
      ] as const)
        if (b[key] !== undefined)
          Object.assign(demoPagerSettings, { [key]: b[key] });
    }
    return { ...demoPagerSettings };
  }
  // apiTokens.adminList / adminRevoke - an owner's view of a member's tokens.
  const memberTokensMatch = pathname.match(
    /^\/api\/users\/([^/]+)\/api-tokens(\/[^/]+)?$/,
  );
  if (
    memberTokensMatch &&
    (method === "GET" ? !memberTokensMatch[2] : method === "DELETE")
  ) {
    const uname = decodeURIComponent(memberTokensMatch[1]);
    const key = uname.toLowerCase();
    if (!users.get(key))
      throw new ApiError(404, "not_found", `User ${uname} not found`);
    const tokens = demoMemberApiTokens[key] ?? [];
    if (!memberTokensMatch[2]) return { apiTokens: [...tokens] };
    const id = decodeURIComponent(memberTokensMatch[2].slice(1));
    if (!tokens.some((token) => token.id === id))
      throw new ApiError(404, "api_token_not_found", "API token not found");
    demoMemberApiTokens[key] = tokens.filter((token) => token.id !== id);
    return undefined;
  }
  return NO_ROUTE;
}
