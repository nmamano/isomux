// The demo's members, their links and sessions, and the office's mail.
import { normalizeEmail } from "../../shared/member-email.ts";
import { detectBrowserLanguage } from "../../shared/languages.ts";
import type {
  MailSmtpReq,
  MailSettingsWire,
  EmailSignInWire,
  PinnedReq,
  MemberOsUserWire,
} from "../../shared/contract-shapes.ts";
import type {
  InviteWire,
  SessionWire,
  UserRecord,
  UserRole,
} from "../../shared/types.ts";
import { generateUserId } from "../../shared/types.ts";
import {
  defaultGhostColorForUserId,
  isGhostVariant,
  isHexColor,
  normalizeHexColor,
  type GhostVariant,
} from "../../shared/avatar.ts";
import { shimEmit } from "../ws.ts";
import { ApiError } from "../api.ts";
import type { DEMO_ROOM_NAMES } from "./rooms.ts";
import { demoCompanyContext, seedDemoCompany } from "./company-sign-in.ts";
import { DEMO_GHOSTS, emitGhostPresence } from "./scenery.ts";
import {
  DEMO_USERNAME,
  demoAgentIdOf,
  type DemoCall,
  demoInstructions,
  demoInstructionsPut,
  embedMode,
  NO_ROUTE,
  sessionContext,
  setSessionContext,
  state,
  users,
} from "./state.ts";

// Each member's rooms, by name (null: every room). Rooms the embed leaves out
// drop from the list.
// No nightcap: it reads as a Christmas hat, and the demo shows no season.
const DEMO_GHOST_VARIANTS: Record<string, GhostVariant> = {
  Marco: "stubby-arms",
  Kai: "big-eyes",
  Omar: "wisp-tail",
  Nadia: "glow-halo",
  Victor: "sleepy",
  Ines: "big-eyes",
  Lena: "tongue-out",
  Mei: "classic",
  Sofia: "classic",
  Ravi: "tongue-out",
  Jonas: "sleepy",
  Diego: "big-eyes",
};

const DEMO_USERS_SEED: {
  name: string;
  role: UserRole;
  rooms: readonly (typeof DEMO_ROOM_NAMES)[number][] | null;
}[] = [
  // "Maya" is the device's pre-set username (see demo-entry.tsx) and the
  // identity carried by the session_context emitted at connect time. She
  // founded AntiFeed and runs her personal life with agents too.
  { name: "Maya", role: "owner", rooms: null },
  // Marco leads Dev and Security, and builds Hiking Maps with Maya.
  {
    name: "Marco",
    role: "member",
    rooms: ["AntiFeed Dev", "AntiFeed Security", "Side Projects"],
  },
  // Kai, an engineer, leads QA in Dev.
  { name: "Kai", role: "member", rooms: ["AntiFeed Dev"] },
  // Omar leads Growth and designs for Dev.
  { name: "Omar", role: "member", rooms: ["AntiFeed Growth", "AntiFeed Dev"] },
  // Nadia leads Support.
  { name: "Nadia", role: "member", rooms: ["AntiFeed Support"] },
  // Coworkers in each department.
  { name: "Mei", role: "member", rooms: ["AntiFeed Dev"] },
  { name: "Sofia", role: "member", rooms: ["AntiFeed Growth"] },
  {
    name: "Ravi",
    role: "member",
    rooms: ["AntiFeed Security", "AntiFeed Dev"],
  },
  { name: "Jonas", role: "member", rooms: ["AntiFeed Support"] },
  // A friend who builds Bird ID with Maya.
  { name: "Diego", role: "member", rooms: ["Side Projects"] },
  // Maya's family: her dad, her mom and her sister.
  { name: "Victor", role: "member", rooms: ["Family"] },
  { name: "Ines", role: "member", rooms: ["Family"] },
  { name: "Lena", role: "member", rooms: ["Family"] },
];

// Active sessions surfaced in the Access pane. Maya on laptop is the
// default viewer; ?as=member selects Marco for access screenshots. Marco
// has two sessions (laptop + phone) - the phone session
// is the one whose ghost cycles through the office.
const CURRENT_SESSION_PREFIX = "a1b2c3d4";
let activeSessionsList: SessionWire[] = [];
let invitesListSeed: InviteWire[] = [];
// Task 3be8a01f: the demo's member emails (by lowercase name) and mail account.
const demoMemberEmails = new Map<string, string>();
// The demo's Mail pane is a Hosted office's (part 6), so the relay choice can
// be seen: it starts on the relay with a key saved. The Access pane stays
// self-hosted.
const DEMO_MAIL_OFF: MailSettingsWire = {
  configured: false,
  mode: null,
  relayAvailable: true,
  keySet: false,
  host: null,
  port: null,
  tls: null,
  user: null,
  from: null,
  preset: null,
  passwordSet: false,
  lastError: null,
};
const DEMO_MAIL_RELAY: MailSettingsWire = {
  ...DEMO_MAIL_OFF,
  configured: true,
  mode: "relay",
  keySet: true,
};
let demoMailSettings: MailSettingsWire = { ...DEMO_MAIL_RELAY };
let demoEmailSignIn = false;

export function seedUsers() {
  const rooms = state.getState().rooms;
  const roomIds = rooms.map((r) => r.id);
  const now = Date.now();
  const usedIds = new Set<string>();
  // `?lang=es`, `ca` or `zh` presets the demo's language: the translated
  // landing pages link and embed the demo with it, so a visitor who chose a
  // language on the site is not bounced back to the browser's. The seeder also
  // runs under bun test, where there is no window, so the read is guarded.
  const presetLanguage =
    typeof window !== "undefined"
      ? detectBrowserLanguage(
          new URLSearchParams(window.location.search).get("lang"),
        )
      : null;
  for (const { name, role, rooms: reach } of DEMO_USERS_SEED) {
    const id = generateUserId(Array.from(usedIds));
    usedIds.add(id);
    const allowedRooms = reach
      ? rooms
          .filter((r) => (reach as readonly string[]).includes(r.name))
          .map((r) => r.id)
      : [...roomIds];
    users.set(name.toLowerCase(), {
      id,
      name,
      notifRooms: allowedRooms.slice(0, 1),
      createdAt: now,
      role,
      allowedRooms,
      hidden: [],
      order: [],
      tucked: [],
      pushRooms: [],
      memberPrompt: null,
      // By name, not by the random id: the same color at every load.
      avatarColor: defaultGhostColorForUserId(name),
      // Each member gets their own ghost shape, so the walking ghosts are
      // told apart at a glance.
      avatarVariant: DEMO_GHOST_VARIANTS[name] ?? "classic",
      language: presetLanguage,
      // The viewer has a few agents pinned and a few recent ones in the
      // sidebar (the embed has no sidebar).
      ...(name === DEMO_USERNAME && !embedMode
        ? {
            pinnedAgents: ["Dev PM", "Assistant", "Swarm Coordinator"].map(
              demoAgentIdOf,
            ),
            recentAgents: [
              "Family Calendar",
              "Security Auditor",
              "Growth PM",
              "Trips",
            ].map(demoAgentIdOf),
          }
        : {}),
    });
  }
  seedDemoCompany();
  const maya = users.get("maya");
  // `?as=member` views the demo as a member. The seeder also runs under bun
  // test, where there is no window, so the switch is guarded.
  const viewAsMember =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("as") === "member";
  const requestedUser = viewAsMember ? users.get("marco") : maya;
  if (requestedUser) {
    setSessionContext({
      userId: requestedUser.id,
      username: requestedUser.name,
      role: requestedUser.role,
      currentSessionPrefix: CURRENT_SESSION_PREFIX,
      // Fixed demo connectionId - the real server generates these per WS
      // upgrade. The viewer's own ghost is filtered client-side by
      // matching this, so Maya never sees themselves while Marco's
      // cycling ghost (different connectionId) renders normally.
      connectionId: "demo-maya-laptop",
      ...demoCompanyContext(requestedUser.role),
    });
  }
  const LAPTOP_UA =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
  const PHONE_UA =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
  const marco = users.get("marco");
  activeSessionsList = [
    {
      sessionPrefix: CURRENT_SESSION_PREFIX,
      userId: maya?.id ?? "demo-maya",
      username: "Maya",
      createdAt: now - 7 * 86400000,
      lastSeenAt: now - 30_000,
      expiresAt: now + 30 * 86400000,
      absoluteExpiresAt: now + 365 * 86400000,
      userAgent: LAPTOP_UA,
      device: "MacBook",
    },
    {
      sessionPrefix: "7e9f0a12",
      userId: marco?.id ?? "demo-marco",
      username: "Marco",
      createdAt: now - 3 * 86400000,
      lastSeenAt: now - 2 * 3600000,
      expiresAt: now + 30 * 86400000,
      absoluteExpiresAt: now + 365 * 86400000,
      userAgent: PHONE_UA,
      device: "iPhone",
    },
    {
      sessionPrefix: "9f8e7d6c",
      userId: marco?.id ?? "demo-marco",
      username: "Marco",
      createdAt: now - 5 * 86400000,
      lastSeenAt: now - 15 * 60_000,
      expiresAt: now + 30 * 86400000,
      absoluteExpiresAt: now + 365 * 86400000,
      userAgent: LAPTOP_UA,
      // Deliberately unnamed: exercises the " - " fallback in the Device column.
      device: null,
    },
  ];
  invitesListSeed = [];
  demoMemberEmails.clear();
  demoMailSettings = { ...DEMO_MAIL_RELAY };
}

export function memberRoutes(call: DemoCall): unknown {
  const { method, pathname, route, body } = call;
  switch (route) {
    // 3d.9a auth surface (invites / login-sessions / access). Mirrors the retired
    // list_invites / list_active_sessions / logout / mint_* handleCommand cases;
    // the recipient-scoped broadcasts still drive the lists, so the reads return
    // the same seed snapshots.
    case "GET /api/invites":
      return { invites: [...invitesListSeed] };
    case "GET /api/sessions":
      return { sessions: [...activeSessionsList] };
    // The demo keeps no removed members.
    case "GET /api/removed-members":
      return { members: [] };
    case "POST /api/invites":
    case "POST /api/invites/self":
    case "POST /api/invites/recovery":
      throw new ApiError(
        403,
        "invites_disabled",
        "Invites are disabled in the demo.",
      );
    case "POST /api/users":
      throw new ApiError(
        403,
        "members_disabled",
        "Creating members is disabled in the demo.",
      );
    case "DELETE /api/sessions/current":
      // logout: no real auth to tear down; emit session_expired so the store
      // reloads (landing back on the same seeded demo identity).
      shimEmit({ type: "session_expired" });
      return undefined;
  }
  // 3d.9a invites.revoke (DELETE /api/invites/:tokenPrefix): drop the seed row
  // + broadcast invite_revoked (mirrors the retired revoke_invite handleCommand).
  const inviteRevokeMatch = pathname.match(/^\/api\/invites\/([^/]+)$/);
  if (inviteRevokeMatch && method === "DELETE") {
    const prefix = decodeURIComponent(inviteRevokeMatch[1]);
    invitesListSeed = invitesListSeed.filter((i) => i.tokenPrefix !== prefix);
    shimEmit({ type: "invite_revoked", tokenPrefix: prefix });
    return undefined;
  }
  // 3d.9a sessions.revoke (DELETE /api/sessions/:sessionPrefix): drop the row +
  // broadcast session_revoked. DELETE /api/sessions/current is an exact route in
  // the switch above, so it never reaches this shape matcher.
  const sessionRevokeMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
  if (sessionRevokeMatch && method === "DELETE") {
    const prefix = decodeURIComponent(sessionRevokeMatch[1]);
    activeSessionsList = activeSessionsList.filter(
      (s) => s.sessionPrefix !== prefix,
    );
    shimEmit({ type: "session_revoked", sessionPrefix: prefix });
    return undefined;
  }
  // memberEmail.* and mailSettings.* (task 3be8a01f): round-trip in memory.
  // The demo sends no mail: a save of a signed-in member's address reports
  // a confirmation as sent and stays unconfirmed.
  const memberEmailMatch = pathname.match(/^\/api\/users\/([^/]+)\/email$/);
  if (memberEmailMatch) {
    const key = decodeURIComponent(memberEmailMatch[1]).toLowerCase();
    if (!users.has(key)) throw new ApiError(404, "not_found", "");
    if (method === "PUT") {
      const raw = (body as { email?: unknown } | undefined)?.email;
      const email = normalizeEmail(typeof raw === "string" ? raw : "");
      if (!email)
        throw new ApiError(422, "invalid_email", "Enter one email address.");
      demoMemberEmails.set(key, email);
      return {
        email,
        confirmed: false,
        mailed: users.get(key)?.pendingSignIn ? "none" : "confirm",
      };
    }
    if (method === "DELETE") {
      demoMemberEmails.delete(key);
      return undefined;
    }
    return { email: demoMemberEmails.get(key) ?? null, confirmed: false };
  }
  // memberEmail.sendSignInLink (part 4): the demo sends no mail.
  const signInLinkMatch = pathname.match(
    /^\/api\/users\/([^/]+)\/email\/sign-in-link$/,
  );
  if (signInLinkMatch && method === "POST") {
    const key = decodeURIComponent(signInLinkMatch[1]).toLowerCase();
    const email = demoMemberEmails.get(key);
    if (!email)
      throw new ApiError(409, "no_email", "Set the member's email first.");
    return { sentTo: email };
  }
  if (pathname === "/api/mail-settings/test") {
    const me = sessionContext?.username.toLowerCase() ?? "";
    const email = demoMemberEmails.get(me);
    if (!email)
      throw new ApiError(409, "no_email", "Set your own email first.");
    return { sentTo: email, confirm: true };
  }
  // emailSignIn.* (part 3): the demo has no mail sent, so the switch stays
  // off with mail missing first; with mail set up it turns on.
  if (pathname === "/api/email-sign-in") {
    const blockers: EmailSignInWire["blockers"] = demoMailSettings.configured
      ? []
      : ["mail_not_set_up"];
    if (method === "PUT") {
      const enabled = (body as { enabled?: unknown } | undefined)?.enabled;
      if (enabled === true && blockers.length)
        throw new ApiError(409, blockers[0], "Set up mail first.");
      if (typeof enabled === "boolean") demoEmailSignIn = enabled;
    }
    return {
      enabled: demoEmailSignIn,
      live: demoEmailSignIn && demoMailSettings.configured,
      blockers,
    } satisfies EmailSignInWire;
  }
  if (pathname === "/api/mail-settings") {
    if (method === "PUT" && (body as { mode?: unknown })?.mode === "relay") {
      demoMailSettings = { ...DEMO_MAIL_RELAY };
    } else if (method === "PUT") {
      const b = (body ?? {}) as MailSmtpReq;
      demoMailSettings = {
        configured: true,
        mode: "smtp",
        relayAvailable: true,
        keySet: false,
        host: b.host,
        port: b.port,
        tls: b.tls,
        user: b.user,
        from: b.from,
        preset: b.preset ?? null,
        passwordSet: !!b.password || demoMailSettings.passwordSet,
        lastError: null,
      };
    } else if (method === "DELETE") {
      demoMailSettings = { ...DEMO_MAIL_OFF };
      return undefined;
    }
    return { ...demoMailSettings };
  }
  // A member's own OS user (task 4088f164), off: the member page reads it. The
  // demo's office could run the command with a password.
  const osUserMatch = pathname.match(/^\/api\/users\/([^/]+)\/os-user$/);
  if (osUserMatch && method === "GET") {
    const name = decodeURIComponent(osUserMatch[1]).toLowerCase();
    const index = [...users.keys()].indexOf(name);
    if (index === -1)
      throw new ApiError(404, "not_found", `User ${name} not found`);
    const command = "sudo /usr/local/sbin/isomux-member-user";
    const memberId = (0x5e7e0a10 + index).toString(16);
    return {
      state: "off",
      commands: {
        enable: `${command} enable ${memberId}`,
        disable: `${command} disable ${memberId}`,
      },
      run: "password",
      support: { ok: true },
      officeOsUser: "isomux",
      newUserName: name,
    } satisfies MemberOsUserWire;
  }
  // users.setAccess (PUT /api/users/:username/access) - set allowedRooms +
  // prune notif/default to the new access (mirror the server clamp). An owner
  // target accesses all rooms by rule, so don't prune theirs. Listed before the
  // bare /:username route.
  const userAccessMatch = pathname.match(/^\/api\/users\/([^/]+)\/access$/);
  if (userAccessMatch && method === "PUT") {
    const uname = decodeURIComponent(userAccessMatch[1]);
    const existing = users.get(uname.toLowerCase());
    if (!existing) {
      throw new ApiError(404, "not_found", `User ${uname} not found`);
    }
    const b = (body ?? {}) as { allowedRooms?: string[] };
    const allowedRooms = Array.isArray(b.allowedRooms)
      ? b.allowedRooms
      : existing.allowedRooms;
    const accessible =
      existing.role === "owner"
        ? new Set(state.getState().rooms.map((r) => r.id))
        : new Set(allowedRooms);
    const notifRooms = existing.notifRooms.filter((id) => accessible.has(id));
    const updated: UserRecord = {
      ...existing,
      allowedRooms,
      notifRooms,
    };
    users.set(updated.name.toLowerCase(), updated);
    shimEmit({ type: "user_updated", user: updated });
    shimEmit({ type: "users_list", users: [...users.values()] });
    return { user: updated };
  }
  // users.setPinned (PUT /api/users/:username/pinned; task 35596be5): an
  // owner sets another member's sidebar Pinned list. Stored as sent; the
  // private record events, as on the server.
  const memberPinsMatch = pathname.match(/^\/api\/users\/([^/]+)\/pinned$/);
  if (memberPinsMatch && method === "PUT") {
    const key = decodeURIComponent(memberPinsMatch[1]).toLowerCase();
    const user = users.get(key);
    if (!user) throw new ApiError(404, "user_not_found", "Member not found.");
    const b = (body ?? {}) as PinnedReq;
    if (!Array.isArray(b.pinned))
      throw new ApiError(422, "invalid_pinned", "pinned must be a list.");
    const updated: UserRecord = { ...user, pinnedAgents: [...b.pinned] };
    users.set(key, updated);
    shimEmit({ type: "user_admin_updated", user: updated });
    if (updated.id === sessionContext?.userId)
      shimEmit({ type: "user_self_updated", user: updated });
    return undefined;
  }
  // users.{read,set}Instructions - the member profile's text.
  const memberInstructionsMatch = pathname.match(
    /^\/api\/users\/([^/]+)\/instructions$/,
  );
  if (memberInstructionsMatch && (method === "GET" || method === "PUT")) {
    const key = decodeURIComponent(memberInstructionsMatch[1]).toLowerCase();
    const user = users.get(key);
    if (!user) throw new ApiError(404, "not_found", "Member not found.");
    if (method === "GET") return demoInstructions(user.memberPrompt);
    return demoInstructionsPut(body, user.memberPrompt, (text) => {
      const updated: UserRecord = { ...user, memberPrompt: text };
      users.set(key, updated);
      shimEmit({ type: "user_updated", user: updated });
      return updated.memberPrompt;
    });
  }
  // users.update (PATCH) / users.delete (DELETE) on /api/users/:username.
  // PATCH = record fields only; view prefs ride the no-op view.* routes; this
  // mirrors the retired update_user record path (rename-collision 409,
  // missing 404). DELETE removes the record + broadcasts users_list.
  const userIdMatch = pathname.match(/^\/api\/users\/([^/]+)$/);
  if (userIdMatch && (method === "PATCH" || method === "DELETE")) {
    const uname = decodeURIComponent(userIdMatch[1]);
    const key = uname.toLowerCase();
    if (method === "DELETE") {
      if (users.has(key)) {
        users.delete(key);
        shimEmit({ type: "users_list", users: [...users.values()] });
      }
      return undefined;
    }
    const existing = users.get(key);
    if (!existing) {
      throw new ApiError(404, "not_found", `User ${uname} not found`);
    }
    const c = (body ?? {}) as {
      name?: string;
      avatarColor?: string;
      avatarVariant?: string;
    };
    const trimmedName = c.name?.trim();
    const renamed = !!trimmedName && trimmedName !== existing.name;
    if (renamed && trimmedName) {
      const newKey = trimmedName.toLowerCase();
      if (newKey !== key && users.has(newKey)) {
        throw new ApiError(
          409,
          "name_taken",
          `User "${trimmedName}" already exists`,
        );
      }
    }
    const updated: UserRecord = {
      ...existing,
      ...(renamed && trimmedName ? { name: trimmedName } : {}),
      ...(c.avatarColor !== undefined && isHexColor(c.avatarColor)
        ? { avatarColor: normalizeHexColor(c.avatarColor) }
        : {}),
      ...(c.avatarVariant !== undefined && isGhostVariant(c.avatarVariant)
        ? { avatarVariant: c.avatarVariant }
        : {}),
    };
    if (renamed) users.delete(key);
    users.set(updated.name.toLowerCase(), updated);
    shimEmit({
      type: "user_updated",
      user: updated,
      ...(renamed ? { prevName: existing.name } : {}),
    });
    shimEmit({ type: "users_list", users: [...users.values()] });
    if (DEMO_GHOSTS.some((g) => g.member === existing.name))
      emitGhostPresence();
    return { user: updated };
  }
  return NO_ROUTE;
}
