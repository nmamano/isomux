// The office side of action asks (task e3d1bc63): the reads server/step-asks.ts
// checks and builds an action step with, and the in-process run of an office
// route as a caller, shared by a member's Apply and the /mcp tool calls.

import { noteOfficeCall, officeCallKey } from "./usage-split.ts";
import { accessGrantOf } from "../shared/agent-access.ts";
import type { AgentAccess } from "../shared/agent-access.ts";
import {
  LOBBY_ROOM_ID,
  type AgentInfo,
  type InstructionsScope,
  type UserRecord,
  type AppRecord,
} from "../shared/types.ts";
import type { SpawnAccessRefusal } from "./agent-manager.ts";
import {
  buildPublicOrigin,
  listActiveSessionsForUserId,
  listOwnerInvitesForUserId,
  sessionPrefixOfHash,
  wouldRevokeMemberSessionStrandOffice,
  wouldRemovingOwnerStrandOffice,
} from "./auth.ts";
import { listApiTokens, liveApiTokenOwner } from "./api-tokens.ts";
import { hasOfficeOwnerReach, type GuardDeps } from "./identity/guards.ts";
import { type Identity } from "./identity/index.ts";
import { appRegistry } from "./app-registry.ts";
import { appPublicRefusal } from "./office-apps.ts";
import { withMemberPack } from "./identity/member-pack.ts";
import {
  agentManager,
  discordRoutes,
  discordSupervisor,
  providerAccountManager,
  telegramRoutes,
  webPushStore,
  whatsappRoutes,
  whatsappSupervisor,
} from "./office-managers.ts";
import { readBots } from "./discord/store.ts";
import { readClaudeCloudEntry } from "./claude-cloud-entries.ts";
import { readProviderApiKey } from "./provider-api-keys.ts";
import { roomsForMember } from "./room-order.ts";
import { readBot as readTelegramBot, readChatsSeen } from "./telegram/store.ts";
import { STATE_ROOT } from "./config.ts";
import { readLink } from "./whatsapp/store.ts";
import {
  authorizeRoute,
  executeRoute,
  type ExecutorDeps,
} from "./routes/executor.ts";
import { matchRoute } from "./routes/match.ts";
import { API_ROUTES } from "./routes/table.ts";
import type { StepRunDeps } from "./step-asks.ts";
import type { SecretStore } from "./secret-store.ts";
import { loadBackupSettings } from "./backup.ts";
import { loadLogRetentionSettings } from "./storage-retention.ts";
import { wouldDeleteLeaveNoOwner } from "./open-owners.ts";
import {
  companyAccountsUnreadable,
  companyAllows,
  getCompanyAccount,
} from "./company-sign-in/accounts.ts";
import { membersWithoutAccount } from "./company-sign-in/marks.ts";
import {
  companyAccessWire,
  companySignInBlockers,
  loadCompanySignIn,
  readCompanyAccess,
} from "./company-sign-in/settings.ts";
import { companySignInReady } from "../shared/company-sign-in.ts";
import {
  emailSignInBlockers,
  loadEmailSignIn,
} from "./mail/email-sign-in-settings.ts";
import {
  isLoopbackSmtpHost,
  loadMailSettings,
  mailSettingsStored,
  readMailSettings,
} from "./mail/mail-settings.ts";
import type { SignInReads } from "./step-asks-sign-in.ts";
import { isRoleByGroup } from "./company-sign-in/group-roles.ts";
import { getUser, getUserById } from "./users.ts";
import { officeVoiceForMember } from "./office-voice.ts";
import { versionOf } from "../shared/blob-version.ts";
import { getRemovedMember, listRemovedMembers } from "./removed-members.ts";
import { getUpdateStatus } from "./update-checker.ts";
import { getMemberEmail } from "./mail/member-emails.ts";
import type { StorageOps } from "./office-storage-routes.ts";
import { identityFromSession } from "./identity/session.ts";
import { getAgentTokenRaw, resolveToken } from "./identity/tokens.ts";

// Runs one office route in process as `identity`, through the executor, so
// the route's guards, preconditions, events and audit row apply.
export function createInProcessDispatch(executorDeps: () => ExecutorDeps) {
  return async (
    identity: Identity,
    method: string,
    path: string,
    body: unknown,
    opts: Parameters<typeof executeRoute>[4],
  ): Promise<{ status: number; body: unknown }> => {
    const deps = executorDeps();
    const url = new URL(path, buildPublicOrigin().origin);
    const match = matchRoute(API_ROUTES, method, url.pathname);
    if (!match || !deps.handlers.has(match.route.opId))
      return { status: 404, body: { error: { code: "not_found" } } };
    // An agent's office call through /mcp: the usage split counts it. A
    // call through the front door was counted there.
    const callKey = opts?.via === "mcp" ? officeCallKey(identity) : null;
    if (callKey) noteOfficeCall(callKey, match.route.opId);
    const res = await executeRoute(
      match,
      new Request(url, {
        method,
        ...(body === undefined
          ? {}
          : {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }),
      }),
      identity,
      deps,
      opts,
    );
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
}

// The agent as its token has it now, or null when it has none.
export function agentIdentityNow(agentId: string): Identity | null {
  const raw = getAgentTokenRaw(agentId);
  const identity = raw ? resolveToken(raw) : null;
  return identity ? withMemberPack(identity, getUserById) : null;
}

const ordinaryRoomIds = () =>
  agentManager.getOrdinaryRooms().map((room) => room.id);

// The office's sign-in settings (task 2f2a947a), as their routes read them.
const signInReads: SignInReads = {
  emailSignIn: () => loadEmailSignIn().enabled,
  emailBlocker: (userId) => emailSignInBlockers(userId)[0] ?? null,
  mail: () => {
    if (!mailSettingsStored()) return "none";
    const mail = loadMailSettings();
    if (!mail) return "unreadable";
    if (mail.mode === "relay") return "relay";
    const { host, port, tls, user, from } = mail;
    return { host, port, tls, user, from, local: isLoopbackSmtpHost(host) };
  },
  mailRefusal: (req) => {
    const read = readMailSettings(req, { hosted: false });
    return read.ok ? null : read.message;
  },
  companyOffered: companySignInReady,
  company: () => {
    const now = loadCompanySignIn();
    if (now === "unreadable") return now;
    return {
      enabled: now.enabled,
      onlyCompany: now.onlyCompany,
      provider: now.live !== null,
      draft: now.draft !== null,
      blocker: companySignInBlockers(now)[0] ?? null,
      access: companyAccessWire(ordinaryRoomIds()),
    };
  },
  companyRecordsUnreadable: companyAccountsUnreadable,
  companyMembersWithoutAccount: () => membersWithoutAccount().length > 0,
  companyAccount: (userId) => {
    const record = getCompanyAccount(userId);
    return { connected: !!record?.account, marked: record?.exempt === true };
  },
  companyAccessRefusal: (access) => {
    const read = readCompanyAccess({ ...access }, ordinaryRoomIds());
    return read.ok
      ? null
      : { code: read.code, message: "these values cannot be saved" };
  },
};

export function officeStepRuns(deps: {
  guardDeps: () => GuardDeps;
  officeSettings: StepRunDeps["officeSettings"];
  // Every room the member reaches, hidden ones included.
  accessibleRoomIdsFor: (user: UserRecord) => ReadonlySet<string>;
  accessChangeRefusal: (
    agent: AgentInfo,
    access: AgentAccess,
  ) => SpawnAccessRefusal | null;
  officeAccess: StepRunDeps["officeAccess"];
  tokenLimitableRoomIds: StepRunDeps["tokenLimitableRoomIds"];
  storage: StorageOps;
  // Task 4088f164: the member's OS user, the Run's mode and the names.
  memberOsUser: StepRunDeps["memberOsUser"];
  osUserRunMode: StepRunDeps["osUserRunMode"];
  osUserRunning: StepRunDeps["osUserRunning"];
  osUserNames: StepRunDeps["osUserNames"];
  browser: StepRunDeps["browser"];
  secrets: Pick<SecretStore, "list">;
  // Whether the app is in the list that this identity gets.
  appSeenBy: (identity: Identity, app: AppRecord) => boolean;
}): StepRunDeps {
  // The asking agent's reach, as its token has it: its manager's rooms.
  function agentReachesRoom(askingAgentId: string, roomId: string): boolean {
    const asker = agentManager.getAgent(askingAgentId);
    if (!asker?.userId) return false;
    return deps.guardDeps().hasRoomAccess(
      {
        scope: "agent",
        userId: asker.userId,
        agentId: asker.id,
        role: "member",
        capabilities: [],
      },
      roomId,
    );
  }

  return {
    agent: (agentId) => {
      const agent = agentManager.getAgent(agentId);
      return agent ? { name: agent.name, grant: accessGrantOf(agent) } : null;
    },
    agentReaches: (askingAgentId, targetAgentId) => {
      const target = agentManager.getAgent(targetAgentId);
      return !!target && agentReachesRoom(askingAgentId, target.roomId);
    },
    member: (userId) => {
      const user = getUserById(userId);
      return user
        ? {
            name: user.name,
            role: user.role,
            allowedRooms: user.allowedRooms,
            avatarColor: user.avatarColor,
            avatarVariant: user.avatarVariant,
          }
        : null;
    },
    memberSettings: (userId) => {
      const user = getUserById(userId);
      const accessible = user && deps.accessibleRoomIdsFor(user);
      return user && accessible
        ? {
            pack: user.pack ?? null,
            language: user.language ?? null,
            ...(user.theme ? { theme: user.theme } : {}),
            ...(user.voiceInput ? { voiceInput: user.voiceInput } : {}),
            ...(user.voiceOutput ? { voiceOutput: user.voiceOutput } : {}),
            ...(user.voiceName ? { voiceName: user.voiceName } : {}),
            officeVoice: officeVoiceForMember(user),
            accessible: [...accessible],
            hidden: user.hidden,
            tucked: user.tucked,
            notifRooms: user.notifRooms,
            pushRooms: user.pushRooms,
            tabOrder: roomsForMember(agentManager.getRooms(), user)
              .map((room) => room.id)
              .filter((id) => id !== LOBBY_ROOM_ID && accessible.has(id)),
          }
        : null;
    },
    officeSettings: deps.officeSettings,
    discord: {
      bots: (userId) =>
        readBots(STATE_ROOT, userId).map((b) => ({ id: b.id, name: b.name })),
      guilds: (userId, botId) => discordSupervisor.guilds(userId, botId),
      routes: (userId) => discordRoutes.rows(userId),
      agentProblem: (userId, agentId) =>
        discordRoutes.agentProblem(userId, agentId),
    },
    telegram: {
      connected: (userId) => readTelegramBot(STATE_ROOT, userId) !== null,
      chatsSeen: (userId) => readChatsSeen(STATE_ROOT, userId),
      routes: (userId) => telegramRoutes.rows(userId),
      agentProblem: (userId, agentId) =>
        telegramRoutes.agentProblem(userId, agentId),
    },
    whatsapp: {
      linked: (userId) => readLink(STATE_ROOT, userId) !== null,
      chatsSeen: (userId) => whatsappSupervisor.chatsSeen(userId),
      rows: (userId) => whatsappRoutes.rows(userId),
      agentProblem: (userId, agentId) =>
        whatsappRoutes.agentProblem(userId, agentId),
    },
    backupSettings: loadBackupSettings,
    backupDirFromEnv: () => !!process.env.ISOMUX_BACKUP_DIR,
    logRetention: loadLogRetentionSettings,
    roomName: (roomId) =>
      agentManager.getRooms().find((room) => room.id === roomId)?.name ?? null,
    // Each scope's text as its GET .../instructions reads it.
    instructions: (scope, targetId) => {
      const text =
        scope === "agent"
          ? agentManager.getAgent(targetId)?.customInstructions
          : scope === "room"
            ? agentManager.getRooms().find((room) => room.id === targetId)
                ?.prompt
            : getUserById(targetId)?.memberPrompt;
      if (text === undefined) return null;
      return { text, version: versionOf(text ?? "") };
    },
    memberIdByName: (username) => getUser(username)?.id ?? null,
    roomOpen: (roomId) =>
      roomId === LOBBY_ROOM_ID ||
      agentManager.getOrdinaryRooms().some((room) => room.id === roomId),
    agentReachesRoom,
    lastOwner: wouldDeleteLeaveNoOwner,
    roleByGroup: isRoleByGroup,
    linksWork: (userId) => companyAllows(userId, "sign-in-link"),
    accessRefusal: (agentId, grant) => {
      const agent = agentManager.getAgent(agentId);
      const refusal = agent
        ? deps.accessChangeRefusal(agent, grant.access)
        : null;
      return refusal
        ? { code: refusal.refused, message: refusal.message }
        : null;
    },
    memberSessions: (userId, callerSessionIdHash) => {
      const current = callerSessionIdHash
        ? sessionPrefixOfHash(callerSessionIdHash)
        : null;
      return listActiveSessionsForUserId(userId).map((v) => ({
        prefix: v.sessionPrefix,
        createdAt: v.createdAt,
        current: v.sessionPrefix === current,
      }));
    },
    memberInvites: (userId) =>
      getUserById(userId)
        ? listOwnerInvitesForUserId(userId).map((i) => ({
            prefix: i.tokenPrefix,
            createdAt: i.createdAt,
            expiresAt: i.expiresAt,
            extendable: i.extendable === true,
          }))
        : [],
    memberEmail: (userId) => getMemberEmail(userId)?.email ?? null,
    memberApiTokens: (userId) => {
      const now = Date.now();
      return listApiTokens(userId)
        .filter((t) => t.expiresAt === null || t.expiresAt > now)
        .map((t) => ({ id: t.id, name: t.name, createdAt: t.createdAt }));
    },
    apiToken: (tokenId) => {
      const userId = liveApiTokenOwner(tokenId);
      return userId ? { userId } : null;
    },
    tokenLimitableRoomIds: deps.tokenLimitableRoomIds,
    officeAccess: deps.officeAccess,
    removedMember: (userId) => {
      const removed = getRemovedMember(userId);
      return removed ? { name: removed.user.name } : null;
    },
    removedMemberIdByName: (username) =>
      listRemovedMembers().find((m) => m.user.name === username)?.user.id ??
      null,
    updateStatus: getUpdateStatus,
    pruneCandidates: (target, olderThanDays, keepPerAgent) =>
      deps.storage.planPrune(target, { olderThanDays, keepPerAgent }).candidates
        .length,
    compressCandidates: (olderThanDays) =>
      deps.storage.planCompress(olderThanDays).candidates.length,
    lastPrune: (target) => deps.storage.lastPrune(target),
    lastCompress: () => deps.storage.lastCompress(),
    memberOsUser: deps.memberOsUser,
    osUserRunMode: deps.osUserRunMode,
    osUserRunning: deps.osUserRunning,
    agentHasOwnerReach: (agentId) => {
      const identity = agentIdentityNow(agentId);
      return !!identity && hasOfficeOwnerReach(identity, deps.guardDeps());
    },
    osUserNames: deps.osUserNames,
    browser: deps.browser,
    // A key or a cloud entry is a file: only a sign-in asks the accounts.
    providerCredential: async (userId, provider, scope, credential) => {
      const owner = scope === "office" ? { office: true as const } : { userId };
      if (credential === "api-key")
        return readProviderApiKey(provider, owner) ? "yes" : "no";
      if (credential === "cloud")
        return readClaudeCloudEntry(owner) ? "yes" : "no";
      const account = (await providerAccountManager.list(userId)).find(
        (a) => a.provider === provider && a.scope === scope,
      );
      if (account?.accountStatus === "connected") return "yes";
      // The status beside a sign-in that waits or was cut is no reading.
      return account?.accountStatus === "not_connected" &&
        account.loginStatus !== "waiting_external" &&
        account.loginStatus !== "interrupted"
        ? "no"
        : "unknown";
    },
    pushDevices: (userId) =>
      [...webPushStore.list(userId), ...webPushStore.phones(userId)].map(
        (d) => ({ id: d.id, label: d.label }),
      ),
    pushRemovals: (userId) => [...webPushStore.removals(userId)],
    signIn: signInReads,
    secret: (scope, name) =>
      deps.secrets.list(scope).find((row) => row.name === name) ?? null,
    app: (askingAgentId, name) => {
      const app = appRegistry.get(name);
      if (!app) return null;
      const identity = askingAgentId ? agentIdentityNow(askingAgentId) : null;
      return {
        createdAt: app.createdAt,
        public: app.public === true,
        seen: identity !== null && deps.appSeenBy(identity, app),
        refusal: () => appPublicRefusal(app),
      };
    },
    // A verdict at the create; the revoke checks again inside the auth mutex.
    signOutStrandsOffice: wouldRemovingOwnerStrandOffice,
    sessionRevokeStrandsOffice: wouldRevokeMemberSessionStrandOffice,
    // The member as their session would be, judged on the route. Runs
    // nothing.
    authorizeAs: (memberUserId, route) =>
      authorizeMemberRoute(memberUserId, route, deps.guardDeps()),
  };
}

// Whether the member passes the route's own authorization, as from the page:
// the refusal, or null. Runs nothing.
export function authorizeMemberRoute(
  memberUserId: string,
  route: { method: string; path: string; body?: unknown },
  guardDeps: GuardDeps,
): { status: 403 | 404; code: string; message: string } | null {
  const user = getUserById(memberUserId);
  const match = matchRoute(API_ROUTES, route.method, route.path);
  if (!user || !match)
    return { status: 404, code: "not_found", message: "not found" };
  const refused = authorizeRoute(
    match.route,
    withMemberPack(
      identityFromSession({ userId: user.id, role: user.role }),
      getUserById,
    ),
    match.params,
    route.body,
    guardDeps,
  );
  return refused?.kind === "error"
    ? {
        status: refused.status === 404 ? 404 : 403,
        code: refused.code,
        message: refused.message ?? refused.code,
      }
    : null;
}

// The route that writes one scope's instructions (task 4898c572), for the
// check of who may save an ask's suggested rule; null when the member is
// gone.
export function instructionsPath(
  scope: InstructionsScope,
  targetId: string,
): string | null {
  if (scope === "agent")
    return `/api/agents/${encodeURIComponent(targetId)}/instructions`;
  if (scope === "room")
    return `/api/rooms/${encodeURIComponent(targetId)}/instructions`;
  const name = getUserById(targetId)?.name;
  return name ? `/api/users/${encodeURIComponent(name)}/instructions` : null;
}
