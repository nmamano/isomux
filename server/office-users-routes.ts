// The users routes: member create, update, access, delete (the member's
// agents, schedules and webhooks pass to the oldest office owner), and the
// removed members (list, restore, purge). Moved out of buildExecutorDeps in
// server/isomux-office.ts, which registers them and keeps their
// userDeleteNotSelfOwner and userDeleteNotLastOwner preconditions.
import { removeMemberEmail } from "./mail/member-emails.ts";
import { dropCompanyToken } from "./company-sign-in/accounts.ts";
import { hasMemberOsUser, memberOsUserState } from "./member-os-users.ts";
import {
  memberOsUserView,
  readMemberUserCandidates,
} from "./member-os-user-view.ts";
import type { MemberOsUserRun } from "./member-os-user-run.ts";
import {
  memberUserCallRunning,
  memberUsersSupport,
  withNoMemberSwitch,
  takenOsUserNames,
} from "./member-user-admin.ts";
import type {
  MemberRestoreMoved,
  MemberRestoreRes,
} from "../shared/contract-shapes.ts";
import type {
  AgentInfo,
  AppRecord,
  UserRecord,
  WebhookRecord,
} from "../shared/types.ts";
import type { MemberPack } from "../shared/pack-fit.ts";
import type { AuditActor } from "../shared/audit.ts";
import { msg } from "../shared/i18n/log-message.ts";
import { revokeApiTokensOfUser } from "./api-tokens.ts";
import type { AppOwnerMove } from "./app-owner-move.ts";
import type { AppVisibilityFacts } from "./app-visibility.ts";
import { appRegistry } from "./app-registry.ts";
import { auditActor } from "./audit-actor.ts";
import { noteAuditTarget, notePromptContent } from "./audit-context.ts";
import {
  authStep,
  endLinksMadeBy,
  endSessionsForRestore,
  evictSessionsForUserId,
  ownerRemovalWouldStrandOffice,
  removeOwnerUnlessStranding,
  revokeInvitesForUser,
} from "./auth.ts";
import type { createMcpServerSources } from "./mcp-servers.ts";
import {
  beginMemberRemoval,
  memberClosed,
  REMOVAL_IN_PROGRESS,
  removalInvolves,
  reopenMember,
  type MemberRemoval,
} from "./member-removal.ts";
import { dropOAuthTokensOfScope } from "./mcp-oauth-tokens.ts";
import { removeMemberSkillFolders } from "./member-skill-folder.ts";
import { versionOf } from "./memory-store.ts";
import { agentHome } from "./agent-folder.ts";
import { officeFolderTaken } from "./office-folder-rule.ts";
import type { createAccessPolicy } from "./office-access-policy.ts";
import { cancelOfficeMoveOf } from "./office-move-wiring.ts";
import {
  agentManager,
  appSupervisor,
  cronjobManager,
  extensionService,
  computerService,
  pagerDelivery,
  pagerSettings,
  webPushDelivery,
  webPushStore,
  whatsappSupervisor,
  discordSupervisor,
  gmailSupervisor,
  telegramSupervisor,
} from "./office-managers.ts";
import {
  keepAppOff,
  publicAppsOf,
  unpublishAppsOfFormerOwner,
} from "./office-apps.ts";
import { settleWebhookRefusals } from "./office-webhooks.ts";
import type { createSessionProjection } from "./office-session-projection.ts";
import { endPagerAddress } from "./pager-settings.ts";
import type { ProviderAccountManager } from "./provider-account-manager.ts";
import { refreshPresenceForUser } from "./presence.ts";
import { personalProviderHome } from "./provider-homes.ts";
import {
  archiveRemovedMember,
  dropRemovedMember,
  getRemovedMember,
  listRemovedMembers,
  readArchivedConnections,
  removedMemberWire,
  restoreArchivedFiles,
  type ArchivedConnections,
  type RemovedMember,
} from "./removed-members.ts";
import {
  fail,
  type HandlerErrorStatus,
  type RouteHandler,
} from "./routes/executor.ts";
import { companyWaitingHandlers } from "./routes/handlers/company-waiting.ts";
import { usersHandlers, type UsersDeps } from "./routes/handlers/users.ts";
import { removeManagedUserEnv } from "./user-env.ts";
import {
  createMember,
  memberNameRefusal,
  deleteUser,
  deleteUserById,
  ISOLATED_REMOVAL_ERROR,
  getUser,
  getUserById,
  listUsers,
  pruneStaleRoomRefs,
  restoreUserRecord,
  updateUserById,
} from "./users.ts";
import {
  isOpenOwner,
  lastOwnerReason,
  lastSignedInOwnerReason,
  wouldDeleteLeaveNoOwner,
} from "./open-owners.ts";
import { COMPANY_SIGN_IN_ACTOR } from "./company-sign-in/card-keys.ts";
import { noteStandings } from "./company-sign-in/check.ts";
import {
  isRoleByGroup,
  ROLE_BY_GROUP_REASON,
  setRoleWriter,
} from "./company-sign-in/group-roles.ts";
import { setNewMemberOffice } from "./company-sign-in/new-member.ts";
import { webhookRegistry } from "./webhooks/registry.ts";
import {
  ENTERPRISE_ERROR_CODES,
  type EnterpriseSeats,
} from "./enterprise-seats.ts";
import {
  enterpriseRefusalMessage,
  enterpriseRefusalStatus,
  type EnterpriseRefusalOutcome,
} from "./enterprise-seats-routes.ts";
import { AGENTS_CANNOT_MOVE_DOWN } from "./identity/agent-fit.ts";
import { isMemberChangeFailure, memberChange } from "./policy/members.ts";
import {
  isHostMoveRefusal,
  type ManagerTransferResult,
} from "./agent-host-move.ts";

// What the users routes read from server/isomux-office.ts.
export interface UsersRoutesDeps
  extends
    Pick<
      ReturnType<typeof createAccessPolicy>,
      | "announceApp"
      | "announceAppAudienceChanges"
      | "announceWebhookAudienceChanges"
      | "attributionFor"
      | "emitUsersList"
      | "snapshotAppVisibility"
      | "snapshotWebhookAudience"
    >,
    Pick<ReturnType<typeof createSessionProjection>, "clampViewFields"> {
  // The owner's Run on the Members page.
  memberOsUserRun: MemberOsUserRun;
  accessibleRoomIdsFor: (
    user: UserRecord,
    allowedRoomsOverride?: readonly string[],
  ) => Set<string>;
  emitInvitesList: () => void;
  emitPrivateUserRecord: (user: UserRecord) => void;
  emitRemovedMembers: () => void;
  emitUserUpdated: (user: UserRecord, prevName?: string) => void;
  // Tell the sockets that see a hook about an edit that keeps its audience.
  announceWebhookUpdate: (record: WebhookRecord) => void;
  mcpSources: ReturnType<typeof createMcpServerSources>;
  providerAccounts: Pick<ProviderAccountManager, "signOutRemovedMember">;
  purgeRemovedMember: (userId: string) => void;
  // Never rejects (server/opencode-removed-profiles.ts).
  signOutOpenCodeProfiles: (userId: string) => Promise<void>;
  pushPresenceListToEachWs: () => void;
  secretsChanged: () => Promise<void>;
  transferAgentManager: (
    agentId: string,
    toUserId: string,
    changedBy: string,
    opts?: { removal?: boolean },
  ) => Promise<ManagerTransferResult>;
  // Moves `apps` (by name and registration) that `from` owns now to `to`,
  // and releases `from`'s grants on them (app-owner-move.ts moveApps).
  moveApps: (
    apps: readonly { name: string; createdAt: number }[],
    from: string,
    to: { id: string; name: string },
  ) => AppOwnerMove;
  // Stops each app among `which` whose owner may not run apps now.
  stopAppsThatMayNotRun: (which: (app: AppRecord) => boolean) => void;
  // The member permission pack's agent ceiling (server/member-ceiling.ts):
  // the agents a pack would leave above it with an engine that cannot run at
  // it, and the moves and app stops after a save.
  agentsThatCannotMoveDown: (userId: string, pack: MemberPack) => AgentInfo[];
  afterMemberPackSaved: (userId: string) => void;
  // The Enterprise Contract seats (server/enterprise-seats.ts): every add
  // takes a seat first, a removal releases one.
  enterpriseSeats: () => EnterpriseSeats;
  // view.setPinned's store and fan-out for one member (isomux-office.ts
  // applyPinnedAgents). false: the record is gone.
  applyPinnedAgents: (userId: string, pinned: string[]) => boolean;
  // A member's avatar may be the change a step ask waits for.
  stepsChanged: () => void;
}

// A refused seat as the users routes' error shape.
function enterpriseRefusal(refusal: EnterpriseRefusalOutcome): {
  ok: false;
  status: HandlerErrorStatus;
  code: string;
  error: string;
} {
  return {
    ok: false,
    status: enterpriseRefusalStatus(refusal),
    code: ENTERPRISE_ERROR_CODES[refusal.reason],
    error: enterpriseRefusalMessage(refusal),
  };
}

// The member's connections for the archive: secrets without values and MCP
// servers with each sign-in reset, leaving out the secrets a sign-in wrote.
// A store file that does not parse keeps nothing (the removal deletes it
// either way).
function archivedConnectionsOf(
  userId: string,
  sources: ReturnType<typeof createMcpServerSources>,
): ArchivedConnections {
  let mcpServers: ArchivedConnections["mcpServers"] = [];
  let ownedSecrets: string[] = [];
  try {
    ({ servers: mcpServers, ownedSecrets } =
      sources.servers.exportForArchive(userId));
  } catch (err) {
    console.error(`[users] the MCP servers of ${userId} were not kept:`, err);
  }
  let secrets: ArchivedConnections["secrets"] = [];
  try {
    secrets = sources.secrets.exportShapes(userId, ownedSecrets);
  } catch (err) {
    console.error(`[users] the secret names of ${userId} were not kept:`, err);
  }
  return { secrets, mcpServers };
}

const lastOwnerRecord = (userId: string) => ({
  ok: false as const,
  status: 409 as const,
  code: "would_strand_office",
  error: lastOwnerReason(userId),
});

// The member a removal closed, and the owner who gets their things.
interface ClosedForRemoval {
  target: UserRecord;
  heir: UserRecord;
  removal: MemberRemoval;
}

// The removal with the member closed (member-removal.ts) and no change of
// host around it: nothing new is made for the member until it ended, also
// when it is refused or throws. Refused while another removal runs that takes
// or gives the member's things, and while files move for the member or for the
// owner who gets their agents; none starts for either until it ended. No
// await before the member is closed, so the heir chosen here cannot leave. They
// are found once: a check of company sign-in can change the answer while the
// removal waits.
function closedForRemoval(
  remove: (
    input: Parameters<UsersDeps["delete"]>[0],
    closed: ClosedForRemoval | null,
  ) => ReturnType<UsersDeps["delete"]>,
): UsersDeps["delete"] {
  return async (input) => {
    const target = getUser(input.username);
    if (!target) return remove(input, null);
    const running = {
      ok: false as const,
      status: 409 as const,
      code: REMOVAL_IN_PROGRESS,
      error: memberClosed(target.id)
        ? "This member is already being removed."
        : "Another member is being removed. Try again when that has ended.",
    };
    if (removalInvolves(target.id)) return running;
    const refused = {
      ok: false as const,
      status: 409 as const,
      code: "move_in_progress" as const,
      error:
        "The files of this member's agents, or of the owner who gets them, are moving. Try again when the move has ended.",
    };
    // Before the OS user: a switch that turns it off still has one.
    if (memberUserCallRunning(target.id)) return refused;
    if (hasMemberOsUser(target.id))
      return {
        ok: false as const,
        status: 409 as const,
        code: "member_os_user",
        error: ISOLATED_REMOVAL_ERROR,
      };
    if (wouldDeleteLeaveNoOwner(target.id)) return lastOwnerRecord(target.id);
    const heir = heirOwnerFor(target.id);
    // Every other owner is being removed.
    if (!heir) return running;
    const begun = beginMemberRemoval(target.id, heir.id);
    if (!begun.ok) return running;
    const { removal } = begun;
    try {
      return await withNoMemberSwitch([target.id, heir.id], refused, () =>
        remove(input, { target, heir, removal }),
      );
    } finally {
      removal.end();
    }
  };
}

// The owner who gets a deleted member's agents: the oldest office owner
// other than the member (Nil, 2026-10-20) who is not being removed. Ties go by
// id. One whom company sign-in paused gets them only when all are paused: a
// member can delete themselves then, and the agents need a manager.
function heirOwnerFor(deletedUserId: string): UserRecord | undefined {
  const owners = listUsers()
    .filter(
      (u) =>
        u.role === "owner" && u.id !== deletedUserId && !memberClosed(u.id),
    )
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  return owners.find(isOpenOwner) ?? owners[0];
}

// A deleted member's webhooks and schedules turn off before their agents pass
// to the heir (task be7708d3). An agent transfer moves the records its agent
// made to the heir, and the delete then awaits the next agent's drain. A hook
// still on in that window would take the secret the member kept, and a
// schedule would fire their prompt, both with the heir's environment and
// secrets. The heir reads each one and turns it back on. The schedules' runs
// end too, also of one that was off (Run now).
function turnOffMemberRecords(
  member: UserRecord,
  passed: RemovedMember["passed"],
): void {
  for (const id of passed.webhookIds) turnOffWebhook(id);
  for (const id of passed.cronjobIds) {
    try {
      turnOffScheduleOf(member, id);
    } catch (err) {
      console.error(`[users] schedule ${id} did not turn off:`, err);
    }
  }
}

const turnOffScheduleOf = (member: UserRecord, id: string) =>
  cronjobManager.turnOffCronjob(
    id,
    msg("systemEntries.scheduleRun.memberRemoved", { member: member.name }),
  );

function turnOffWebhook(id: string): void {
  try {
    const hook = webhookRegistry.get(id);
    if (hook?.enabled) webhookRegistry.update(id, { ...hook, enabled: false });
    settleWebhookRefusals(id);
  } catch (err) {
    console.error(`[users] webhook ${id} did not turn off:`, err);
  }
}

// After the agent transfers, a deleted member's schedules and webhooks that
// did not move with an agent pass to the heir too (task 438900d2), turned
// off. `passed` has all the ones they owned when the delete began, also those
// that already moved with an agent. The member could read the secret of every
// hook, so each one passes with a secret they never saw; and an owner can have
// started a run of a schedule while the agents passed, so its runs end again.
// None is made after that: the member is closed. Off before the new secret and
// the new owner: a throw part way must leave the record off.
function passMemberRecordsToHeir(
  member: UserRecord,
  passed: RemovedMember["passed"],
  heir: UserRecord,
): void {
  for (const id of passed.webhookIds) {
    try {
      const hook = webhookRegistry.get(id);
      if (!hook) continue;
      if (hook.enabled) webhookRegistry.update(id, { ...hook, enabled: false });
      settleWebhookRefusals(id);
      webhookRegistry.rotateSecret(id);
      if (hook.userId === member.id)
        webhookRegistry.setOwner(id, heir.id, heir.name);
    } catch (err) {
      console.error(`[users] webhook ${id} did not pass to the heir:`, err);
    }
  }
  for (const id of passed.cronjobIds) {
    try {
      turnOffScheduleOf(member, id);
      const job = cronjobManager.listCronjobs().find((job) => job.id === id);
      if (job?.userId === member.id)
        cronjobManager.setCronjobOwner(id, heir.id, heir.name);
    } catch (err) {
      console.error(`[users] schedule ${id} did not pass to the heir:`, err);
    }
  }
}

type MemberChanges = Parameters<UsersDeps["update"]>[0]["changes"];

export function createUsersRoutes(
  deps: UsersRoutesDeps,
): Record<string, RouteHandler> {
  const {
    accessibleRoomIdsFor,
    applyPinnedAgents,
    stepsChanged,
    announceApp,
    announceAppAudienceChanges,
    announceWebhookAudienceChanges,
    attributionFor,
    clampViewFields,
    emitInvitesList,
    emitPrivateUserRecord,
    emitRemovedMembers,
    announceWebhookUpdate,
    emitUserUpdated,
    emitUsersList,
    enterpriseSeats,
    mcpSources,
    providerAccounts,
    purgeRemovedMember,
    signOutOpenCodeProfiles,
    pushPresenceListToEachWs,
    secretsChanged,
    snapshotAppVisibility,
    snapshotWebhookAudience,
    transferAgentManager,
    moveApps,
    stopAppsThatMayNotRun,
    agentsThatCannotMoveDown,
    afterMemberPackSaved,
    memberOsUserRun,
  } = deps;
  // Ends the links that this member made for others and the office move that they
  // began. False when one of them is not saved. In the auth mutex.
  function endOwnerWork(user: UserRecord, actor: AuditActor): boolean {
    const links = endLinksMadeBy(user);
    if (!links)
      console.error(`[users] the end of links by ${user.id} was not saved`);
    try {
      cancelOfficeMoveOf(user.id, actor);
    } catch (err) {
      console.error(`[users] the move of ${user.id} did not end:`, err);
      return false;
    }
    return links;
  }
  // The two halves of a change of a member's record, for users.update and for a
  // role by the owners group of company sign-in. The write, with what the change
  // is compared with: no await, so a demote runs it in the auth mutex. The
  // caller checked the change. A change of the role runs in the auth mutex too:
  // it ends the links that the member made for others and the office move that
  // they began.
  function writeMemberChange(
    pre: UserRecord,
    changes: MemberChanges,
    actor: AuditActor,
  ) {
    const roleChanged = changes.role !== undefined && changes.role !== pre.role;
    const audienceMayChange =
      roleChanged ||
      changes.pack !== undefined ||
      changes.allowedRooms !== undefined;
    const appAudienceBefore = audienceMayChange
      ? snapshotAppVisibility(() => true)
      : null;
    const webhookAudienceBefore = audienceMayChange
      ? snapshotWebhookAudience(() => true)
      : null;
    // An earlier end may have failed: what it left would work again with the
    // role.
    if (roleChanged && changes.role === "owner" && !endOwnerWork(pre, actor))
      return {
        ok: false as const,
        code: "not_saved" as const,
        error:
          "The office could not end the sign-in links and the office move that this member made as an owner, so they stay a member. Try again.",
      };
    const accessible = accessibleRoomIdsFor(
      { ...pre, role: changes.role ?? pre.role },
      changes.allowedRooms,
    );
    // Record fields, and a member's pack and room grants with the
    // atomic notif/push clamp over the new accessible set. View prefs
    // stay on view.*. Resolve by id so a rename can't strand the write.
    const reclamped = audienceMayChange
      ? clampViewFields(accessible, pre, {})
      : null;
    const result = updateUserById(pre.id, {
      role: changes.role,
      ...(changes.allowedRooms !== undefined
        ? { allowedRooms: changes.allowedRooms }
        : {}),
      ...(changes.pack !== undefined ? { pack: changes.pack } : {}),
      ...(reclamped
        ? {
            notifRooms: reclamped.notifRooms,
            pushRooms: reclamped.pushRooms,
          }
        : {}),
      name: changes.name,
      memberPrompt: changes.memberPrompt,
      avatarColor: changes.avatarColor,
      avatarVariant: changes.avatarVariant,
    });
    if (!result.ok) return { ok: false as const, error: result.error };
    // The role is written, so a failure is only logged: the links and the move
    // open nothing while their maker is a member.
    if (roleChanged && result.user.role === "member") endOwnerWork(pre, actor);
    return {
      ok: true as const,
      user: result.user,
      pre,
      roleChanged,
      audienceMayChange,
      accessible,
      appAudienceBefore,
      webhookAudienceBefore,
    };
  }

  // What follows the write, outside the mutex. `username`: the name that the
  // caller knows the member by.
  function afterMemberChange(
    written: Extract<ReturnType<typeof writeMemberChange>, { ok: true }>,
    changes: MemberChanges,
    username: string,
  ): void {
    const {
      user,
      pre,
      roleChanged,
      audienceMayChange,
      accessible,
      appAudienceBefore,
      webhookAudienceBefore,
    } = written;
    // A role change already re-projected the subject's sockets (session,
    // owner room list, rooms, board, cronjobs) through the users.ts access
    // hook inside updateUserById.
    const renamed = username.toLowerCase() !== user.name.toLowerCase();
    // Condition the PUBLIC refresh on an actual public-field delta.
    // users.update can touch PUBLIC fields or PRIVATE-only ones. UserPublicWire
    // is id|name|role|avatarColor|avatarVariant|createdAt, and of those this
    // route mutates only role/name/avatarColor/avatarVariant; prompt is private.
    // A private-only edit changes nothing in the public projection, so a public
    // user_updated/users_list would be a pure timing signal that the record
    // changed - the leak setAccess avoids. Mirror setAccess: owners always get
    // the full record via the owners-only admin event and the subject via its
    // own self event; the all-audience public channels fire ONLY when a public
    // field actually changed. (`pre` is the pre-image: updateUserById writes a
    // new record, it does not mutate the object getUserById returned.)
    const publicChanged =
      roleChanged ||
      user.name !== pre.name ||
      user.avatarColor !== pre.avatarColor ||
      user.avatarVariant !== pre.avatarVariant;
    // An owner who is a member now: the rule closed their door already
    // (publicOwnerRefused); this cuts strangers off and moves the apps out.
    if (roleChanged && user.role === "member")
      unpublishAppsOfFormerOwner(user.id, announceApp);
    // The name snapshots on the member's agents, schedules and hooks follow
    // the rename. The rename is written: a failure here must not answer an
    // error.
    if (user.name !== pre.name) {
      try {
        agentManager.renameManager(user.id, user.name);
        for (const job of cronjobManager.listCronjobs())
          if (job.userId === user.id && job.username !== user.name)
            cronjobManager.setCronjobOwner(job.id, user.id, user.name);
        for (const hook of webhookRegistry.syncOwnerNames((id) =>
          id === user.id ? user.name : undefined,
        ))
          announceWebhookUpdate(hook);
      } catch (err) {
        console.error(
          `[users] the rename of ${user.id} did not reach every snapshot:`,
          err,
        );
      }
    }
    if (publicChanged) {
      emitUserUpdated(user, renamed ? username : undefined);
      emitUsersList();
      // Invite rows name a member by the current name: re-send them so the
      // open lists match the new name.
      if (user.name !== pre.name) emitInvitesList();
    } else {
      emitPrivateUserRecord(user);
    }
    const presenceTouched = refreshPresenceForUser(
      user.id,
      {
        name: user.name,
        avatarColor: user.avatarColor,
        avatarVariant: user.avatarVariant,
      },
      audienceMayChange ? accessible : undefined,
    );
    if (audienceMayChange) {
      if (appAudienceBefore) announceAppAudienceChanges(appAudienceBefore);
      if (webhookAudienceBefore) {
        announceWebhookAudienceChanges(webhookAudienceBefore);
      }
    }
    if (presenceTouched || audienceMayChange) pushPresenceListToEachWs();
    if (
      user.avatarColor !== pre.avatarColor ||
      user.avatarVariant !== pre.avatarVariant
    )
      stepsChanged();
    // As setAccess: the member's agents move down, their apps stop and
    // their pages reload.
    if (changes.pack !== undefined) afterMemberPackSaved(user.id);
    if (roleChanged) noteStandings();
  }

  setNewMemberOffice({
    rooms: () => agentManager.getOrdinaryRooms().map((room) => room.id),
    membersChanged: emitUsersList,
  });
  setRoleWriter((userId, role) => {
    const pre = getUserById(userId);
    if (!pre) throw new Error("the member is gone");
    const written = writeMemberChange(pre, { role }, COMPANY_SIGN_IN_ACTOR);
    if (!written.ok) throw new Error(written.error);
    return () => afterMemberChange(written, { role }, written.user.name);
  });

  // Before `app` goes to `newOwnerId` on the office's host: out of a folder
  // that it may not keep there (office-folder-rule.ts), into the office user's
  // home, stopped, with a unit that has the new folder. True when it may go
  // over; false when it could not leave: the app then stays where it is.
  function leaveTakenFolder(app: AppRecord, newOwnerId: string): boolean {
    if (officeFolderTaken(app.cwd, newOwnerId) === null) return true;
    try {
      if (!appSupervisor.provablyNotRunning(app.name))
        appSupervisor.stop(app.name);
      // The unit first: a record with the home would hide a unit with the old
      // folder from the next look.
      const left = { cwd: agentHome(null), shouldRun: false };
      appSupervisor.installStopped({ ...app, ...left });
      appRegistry.update(app.name, left);
      return true;
    } catch (err) {
      console.error(`[users] app ${app.name} did not leave its folder:`, err);
      return false;
    }
  }

  // After the agent transfers, a deleted member's apps that did not move with
  // a live agent (an app of an agent killed before, one registered in the
  // browser) pass to the heir too, stopped (task cfcb76f8), as schedules and
  // webhooks pass off. Stop, then the new owner, in one try per app: a throw
  // leaves the app with the member, and the stop after the record goes ends
  // it. The apps that passed, for the restore.
  function passMemberAppsToHeir(
    memberId: string,
    heir: UserRecord,
  ): { name: string; createdAt: number }[] {
    const passed: { name: string; createdAt: number }[] = [];
    let apps: AppRecord[];
    try {
      apps = appRegistry.list();
    } catch (err) {
      console.error("[users] the apps could not be read to pass:", err);
      return passed;
    }
    for (const app of apps) {
      if (app.userId !== memberId) continue;
      try {
        if (!appSupervisor.provablyNotRunning(app.name))
          appSupervisor.stop(app.name);
        if (!leaveTakenFolder(app, heir.id)) continue;
        // The heir did not ask for it to run: a restore onto a new box does
        // not start it (app-run-intent.ts). Best effort: a failed write must
        // not keep the app from passing to the heir.
        if (app.shouldRun !== false) {
          try {
            appRegistry.update(app.name, { shouldRun: false });
          } catch (err) {
            console.error(
              `[users] app ${app.name} passes to the heir still marked to run:`,
              err,
            );
          }
        }
        // While the record still names the member, whose host has the unit.
        keepAppOff(app.name);
        const { moved } = moveApps([app], memberId, heir);
        for (const m of moved)
          passed.push({ name: m.name, createdAt: m.createdAt });
      } catch (err) {
        console.error(`[users] app ${app.name} did not pass to the heir:`, err);
      }
    }
    return passed;
  }

  // Restore (task 321e7b8e): what passed to the heir at the removal and the
  // heir still owns comes back to the member, as it is now; the rest stays
  // where it is. Schedules and webhooks come back turned off, as they passed.
  // What may not keep its folder under the member gets the home and is off.
  async function giveBackFromHeir(
    member: RemovedMember,
    moveBack: boolean,
    changedBy: string,
  ): Promise<Pick<MemberRestoreRes, "movedBack" | "stayed">> {
    const { passed, heirId } = member;
    const userId = member.user.id;
    const movedBack: MemberRestoreMoved = {
      agentIds: [],
      appNames: [],
      cronjobIds: [],
      webhookIds: [],
    };
    const stayed: MemberRestoreMoved = {
      agentIds: [],
      appNames: [],
      cronjobIds: [],
      webhookIds: [],
    };
    const all = [...passed.agentIds, ...passed.killedAgentIds];
    const passedApps = passed.apps ?? [];
    if (!moveBack || !heirId) {
      stayed.agentIds.push(...all);
      stayed.appNames.push(...passedApps.map((app) => app.name));
      stayed.cronjobIds.push(...passed.cronjobIds);
      stayed.webhookIds.push(...passed.webhookIds);
      return { movedBack, stayed };
    }
    const killed = new Set<string>();
    for (const agentId of all) {
      const live = agentManager.getAgent(agentId);
      if (live?.userId === heirId) {
        const moved = await transferAgentManager(agentId, userId, changedBy);
        (typeof moved === "object" &&
        moved !== null &&
        !isHostMoveRefusal(moved)
          ? movedBack
          : stayed
        ).agentIds.push(agentId);
      } else if (
        !live &&
        agentManager.killedAgentManagerUserId(agentId) === heirId
      ) {
        killed.add(agentId);
      } else stayed.agentIds.push(agentId);
    }
    if (killed.size > 0) {
      const back = agentManager.reassignKilledAgents(
        heirId,
        { userId, manager: member.user.name },
        killed,
      );
      movedBack.agentIds.push(...back);
      stayed.agentIds.push(...[...killed].filter((id) => !back.includes(id)));
    }
    // The schedules and webhooks the member owned. Those an agent made came
    // back with it above.
    for (const id of passed.cronjobIds) {
      const job = cronjobManager.listCronjobs().find((j) => j.id === id);
      if (job?.userId === userId) movedBack.cronjobIds.push(id);
      else if (job?.userId === heirId) {
        try {
          cronjobManager.setCronjobOwner(id, userId, member.user.name);
          movedBack.cronjobIds.push(id);
        } catch (err) {
          console.error(`[users] schedule ${id} did not come back:`, err);
          stayed.cronjobIds.push(id);
        }
      } else stayed.cronjobIds.push(id);
    }
    const hookAudienceBefore = snapshotWebhookAudience((hook) =>
      passed.webhookIds.includes(hook.id),
    );
    for (const id of passed.webhookIds) {
      const hook = webhookRegistry.get(id);
      if (hook?.userId === userId) movedBack.webhookIds.push(id);
      else if (hook?.userId === heirId) {
        try {
          webhookRegistry.setOwner(id, userId, member.user.name);
          // An open ask about it is the heir's.
          settleWebhookRefusals(id);
          movedBack.webhookIds.push(id);
        } catch (err) {
          console.error(`[users] webhook ${id} did not come back:`, err);
          stayed.webhookIds.push(id);
        }
      } else stayed.webhookIds.push(id);
    }
    announceWebhookAudienceChanges(hookAudienceBefore);
    // The apps that passed without an agent, as they are now: the heir's
    // grants on them go, and the member's pack applies to those that came
    // back. An app the heir deleted, gave away or registered again under the
    // name stays.
    const isPassedApp = (app: { name: string; createdAt: number }) =>
      passedApps.some(
        (p) => p.name === app.name && p.createdAt === app.createdAt,
      );
    const appAudienceBefore = snapshotAppVisibility(isPassedApp);
    const back = new Set<string>();
    try {
      for (const app of appRegistry.list())
        if (isPassedApp(app) && app.userId === userId) back.add(app.name);
      const coming = appRegistry
        .list()
        .filter(
          (app) =>
            isPassedApp(app) &&
            app.userId === heirId &&
            leaveTakenFolder(app, userId),
        );
      for (const app of moveApps(coming, heirId, {
        id: userId,
        name: member.user.name,
      }).moved)
        back.add(app.name);
    } catch (err) {
      console.error(`[users] the apps did not come back:`, err);
    }
    for (const app of passedApps)
      (back.has(app.name) ? movedBack : stayed).appNames.push(app.name);
    stopAppsThatMayNotRun((app) => isPassedApp(app) && app.userId === userId);
    announceAppAudienceChanges(appAudienceBefore);
    return { movedBack, stayed };
  }

  // The update_user split makes users.update responsible for record fields,
  // and for an owner caller a member's pack and allowedRooms with the role in
  // one write (task 2c57281c); users.setAccess = allowedRooms and the pack +
  // a prune-clamp of the target's existing notif/default; view prefs stay
  // self-only via view.*. EMIT-IN-DEP
  // (no user event sink): the seam runs updateUserById/deleteUser + the fanout,
  // mirroring the retired WS arms. Role/self authz is the route guard's
  // (selfOrOwner / officeOwner); the two delete preconditions add owner!=self +
  // not-last-owner.
  const usersDeps: UsersDeps = {
    readPinned: (username) => {
      const user = getUser(username);
      return user ? (user.pinnedAgents ?? []) : null;
    },
    setPinned: (username, pinned) => {
      const user = getUser(username);
      return user ? applyPinnedAgents(user.id, pinned) : false;
    },
    readMemberPrompt: (username) => {
      const user = getUser(username);
      return user ? { memberPrompt: user.memberPrompt } : null;
    },
    readMemberOsUser: async (username) => {
      const user = getUser(username);
      if (!user) return null;
      const run = await memberOsUserRun.mode();
      const support = memberUsersSupport();
      // Task e15a82e7: the existing users to pick, only where the page shows
      // them (memberOsUserView).
      const off =
        user.role !== "owner" &&
        support.ok &&
        memberOsUserState(user.id).kind === "none";
      const candidates =
        off && support.shape === "installer"
          ? await readMemberUserCandidates(user.id)
          : null;
      // Task 3b5234dc: the names a new user cannot take, for its default.
      const osUserNames = off ? await takenOsUserNames(user.id) : null;
      // The member may be gone during the probe.
      const now = getUserById(user.id);
      return now
        ? memberOsUserView(now, {
            support,
            run,
            candidates,
            osUserNames,
            publicApps: publicAppsOf(user.id),
          })
        : null;
    },
    runMemberOsUser: async (username, body) => {
      const user = getUser(username);
      return user ? memberOsUserRun.run(user, body) : null;
    },
    readMemberProfile: (username) => {
      const user = getUser(username);
      return user
        ? {
            id: user.id,
            name: user.name,
            role: user.role,
            language: user.language,
          }
        : null;
    },
    create: async ({
      name,
      role,
      memberPrompt,
      avatarColor,
      avatarVariant,
      allowedRooms,
      pack,
      stillAllowed,
    }) => {
      // Room grants: members only (owners reach every room by rule, and
      // materialized owner grants are the demotion bomb), live rooms only -
      // an unknown id is refused, not pruned, so a stale owner UI can't
      // create a member with less access than the owner picked.
      const roomIds = agentManager.getOrdinaryRooms().map((r) => r.id);
      const grants = [...new Set(allowedRooms ?? [])];
      if (grants.length > 0 && role !== "member") {
        return {
          ok: false,
          status: 400,
          code: "invalid_rooms",
          error:
            "Room grants only apply to members (owners can reach every room).",
        };
      }
      const unknown = grants.find((id) => !roomIds.includes(id));
      if (unknown !== undefined) {
        return {
          ok: false,
          status: 400,
          code: "invalid_rooms",
          error: `Unknown room id: ${unknown}`,
        };
      }
      // A name createMember would refuse costs no seat call. The check
      // inside createMember still covers a race.
      const nameRefusal = memberNameRefusal(name);
      if (nameRefusal)
        return {
          ok: false,
          status: nameRefusal.code === "name_taken" ? 409 : 400,
          ...nameRefusal,
        };
      // The caller is authorized again right before the write: the seat
      // chain can wait while they lose the right (task 14968e3e). A refusal
      // is a failed add: the seat goes back, and the handler answers.
      const seat = await enterpriseSeats().takeSeat(() =>
        !stillAllowed()
          ? ({ ok: false, code: "forbidden", error: "" } as const)
          : createMember(name, {
              role,
              memberPrompt,
              avatarColor,
              avatarVariant,
              allowedRooms: grants,
              ...(pack && role === "member" ? { pack } : {}),
              // A new owner is notified for every room by default, like the
              // first owner; a member for the rooms granted here.
              ...(role === "owner" ? { notifRooms: roomIds } : {}),
            }),
      );
      if (!seat.ok) return enterpriseRefusal(seat);
      const r = seat.value;
      if (!r.ok) {
        // The seat call counted a member that was not added.
        enterpriseSeats().release();
        return {
          ok: false,
          status: r.code === "name_taken" ? 409 : 400,
          code: r.code,
          error: r.error,
        };
      }
      if (r.user.memberPrompt !== null) notePromptContent(r.user.memberPrompt);
      // No full_state/presence push: the member has no session yet.
      emitUsersList();
      return { ok: true, user: r.user };
    },
    update: async ({ username, changes, identity, stillAllowed }) => {
      const target = getUser(username);
      if (!target) {
        return {
          ok: false,
          status: 404,
          code: "not_found",
          error: `User ${username} not found`,
        };
      }
      // Only a human owner: an agent's userId is its manager's.
      // member.change "role", then "access" (server/policy/members.ts); a
      // policy failure answers 500 before any write.
      const callerIsOwner = () =>
        getUserById(identity.userId ?? "")?.role === "owner";
      if (changes.role !== undefined) {
        const answer = memberChange({
          use: "role",
          identity,
          isOfficeOwner: callerIsOwner(),
        });
        if (isMemberChangeFailure(answer))
          return { ok: false, status: 500, code: answer, error: answer };
        if (!answer)
          return {
            ok: false,
            status: 403,
            code: "forbidden",
            error: "Only an office owner can change roles.",
          };
      }
      // A member's pack and room grants, in the same write as the role
      // (task 2c57281c): a human owner only, as for the role.
      const accessChange =
        changes.pack !== undefined || changes.allowedRooms !== undefined;
      if (accessChange) {
        const answer = memberChange({
          use: "access",
          identity,
          isOfficeOwner: callerIsOwner(),
        });
        if (isMemberChangeFailure(answer))
          return { ok: false, status: 500, code: answer, error: answer };
        if (!answer)
          return {
            ok: false,
            status: 403,
            code: "forbidden",
            error: "Only an office owner can change a member's access.",
          };
      }
      const byGroup = () => {
        const current = getUserById(target.id)?.role;
        return changes.role !== undefined &&
          changes.role !== current &&
          isRoleByGroup(target.id)
          ? {
              ok: false as const,
              status: 409 as const,
              code: "role_by_group",
              error: ROLE_BY_GROUP_REASON,
            }
          : null;
      };
      const refused = byGroup();
      if (refused) return refused;
      // Before the session lockout check, so a sole owner gets this answer.
      if (changes.role === "member" && wouldDeleteLeaveNoOwner(target.id)) {
        return {
          ok: false,
          status: 409,
          code: "last_owner",
          error: lastOwnerReason(target.id),
        };
      }
      // The checks, the snapshots and the write, on the record as it is
      // when they run. A change of the role runs them in one auth mutex link (a
      // demote with the session lockout check), after an await, so they read
      // the record again there.
      const write = () => {
        const pre = getUserById(target.id);
        if (!pre) {
          return {
            ok: false as const,
            status: 404 as const,
            code: "not_found",
            error: `User ${username} not found`,
          };
        }
        if (
          changes.memberPrompt !== undefined &&
          changes.memberPromptVersion !== versionOf(pre.memberPrompt ?? "")
        ) {
          return {
            ok: false as const,
            status: 409 as const,
            code: "version_conflict",
            error:
              "the member's special instructions changed since your read; re-read and retry",
            version: versionOf(pre.memberPrompt ?? ""),
          };
        }
        // Again: a change of the role waited for the mutex.
        if (changes.role !== undefined && !(stillAllowed() && callerIsOwner()))
          return {
            ok: false as const,
            status: 403 as const,
            code: "forbidden",
            error: "Only an office owner can change roles.",
          };
        const refused = byGroup();
        if (refused) return refused;
        if (changes.role === "member" && wouldDeleteLeaveNoOwner(pre.id)) {
          return {
            ok: false as const,
            status: 409 as const,
            code: "last_owner",
            error: lastOwnerReason(pre.id),
          };
        }
        const role = changes.role ?? pre.role;
        if (changes.pack && role === "owner") {
          return {
            ok: false as const,
            status: 400 as const,
            code: "owner_has_no_pack",
            error: "An office owner cannot have a permission pack.",
          };
        }
        // Owners reach every room by rule: materialized owner grants are the
        // demotion bomb (see create).
        if ((changes.allowedRooms?.length ?? 0) > 0 && role === "owner") {
          return {
            ok: false as const,
            status: 400 as const,
            code: "invalid_rooms",
            error:
              "Room grants only apply to members (owners can reach every room).",
          };
        }
        // Live rooms only, as create: an unknown id is refused, not pruned.
        const liveRooms = agentManager.getOrdinaryRooms().map((r) => r.id);
        const unknownRoom = changes.allowedRooms?.find(
          (id) => !liveRooms.includes(id),
        );
        if (unknownRoom !== undefined) {
          return {
            ok: false as const,
            status: 400 as const,
            code: "invalid_rooms",
            error: `Unknown room id: ${unknownRoom}`,
          };
        }
        // Nothing is written while an agent of the member could not move
        // down to the new ceiling.
        const stuck = changes.pack
          ? agentsThatCannotMoveDown(pre.id, changes.pack)
          : [];
        if (stuck.length > 0) {
          return {
            ok: false as const,
            status: 409 as const,
            code: AGENTS_CANNOT_MOVE_DOWN,
            error: `These agents cannot run at this pack's highest agent level with their engine and model: ${stuck.map((agent) => agent.name).join(", ")}. Change their engine or model, give them another manager, or kill them first.`,
          };
        }
        const result = writeMemberChange(
          pre,
          changes,
          auditActor(identity, attributionFor(identity).createdBy),
        );
        if (!result.ok) {
          if (result.code)
            return {
              ok: false as const,
              status: 500 as const,
              code: result.code,
              error: result.error,
            };
          const taken = /already exists/i.test(result.error);
          return {
            ok: false as const,
            status: taken ? (409 as const) : (400 as const),
            code: taken ? "name_taken" : "invalid_request",
            error: result.error,
          };
        }
        return result;
      };
      const written =
        changes.role === "member" && target.role === "owner"
          ? await removeOwnerUnlessStranding(target.id, write)
          : changes.role === "owner"
            ? await authStep(write)
            : write();
      if (written === "would_strand_office") {
        return {
          ok: false,
          status: 409,
          code: "would_strand_office",
          error: lastSignedInOwnerReason(target.id),
        };
      }
      if (!written.ok) return written;
      const { user } = written;
      // An agent's answer has no user record, so createdResource cannot
      // find the id: every caller's row names the member by id here.
      noteAuditTarget(user.id);
      if (changes.memberPrompt !== undefined)
        notePromptContent(user.memberPrompt);
      afterMemberChange(written, changes, username);
      return { ok: true, user };
    },
    setAccess: async ({ username, allowedRooms, pack }) => {
      const target = getUser(username);
      if (!target) {
        return {
          ok: false,
          status: 404,
          code: "not_found",
          error: `User ${username} not found`,
        };
      }
      if (pack && target.role === "owner") {
        return {
          ok: false,
          status: 400,
          code: "owner_has_no_pack",
          error: "An office owner cannot have a permission pack.",
        };
      }
      // Nothing is written while an agent of the member could not move down
      // to the new ceiling.
      const stuck = pack ? agentsThatCannotMoveDown(target.id, pack) : [];
      if (stuck.length > 0) {
        return {
          ok: false,
          status: 409,
          code: AGENTS_CANNOT_MOVE_DOWN,
          error: `These agents cannot run at this pack's highest agent level with their engine and model: ${stuck.map((agent) => agent.name).join(", ")}. Change their engine or model, give them another manager, or kill them first.`,
        };
      }
      // ATOMIC clamp: compute the new accessible set from the INCOMING
      // allowedRooms and prune the target's existing notifRooms and pushRooms
      // to fit, in ONE
      // updateUserById write. An empty `change` re-clamps the current view
      // fields (clampViewFields reads `current`).
      const accessible = accessibleRoomIdsFor(target, allowedRooms);
      const appAudienceBefore = snapshotAppVisibility(() => true);
      const webhookAudienceBefore = snapshotWebhookAudience(() => true);
      const clamped = clampViewFields(accessible, target, {});
      const changes: {
        allowedRooms: string[];
        notifRooms: string[];
        pushRooms: string[];
        pack?: MemberPack | null;
      } = {
        allowedRooms,
        notifRooms: clamped.notifRooms,
        pushRooms: clamped.pushRooms,
        ...(pack !== undefined ? { pack } : {}),
      };
      const result = updateUserById(target.id, changes);
      if (!result.ok) {
        return {
          ok: false,
          status: 500,
          code: "set_access_failed",
          error: result.error,
        };
      }
      // setAccess is a PRIVATE-only mutation (allowedRooms + the notif/default
      // clamp), so it emits ONLY the scoped channels - NO public user_updated /
      // users_list, which would leak the timing+target of an access change to
      // every user. Owners get the new grants via the owners-only admin event;
      // the target re-projects via full_state and its own self event; presence
      // sanitizes currentRoomId.
      // The re-projection itself (rooms, board, cronjobs) already ran through
      // the users.ts access hook inside updateUserById.
      // The row names the member by id too, so it survives a rename.
      noteAuditTarget(result.user.id);
      emitPrivateUserRecord(result.user);
      const presenceTouched = refreshPresenceForUser(
        result.user.id,
        {
          name: result.user.name,
          avatarColor: result.user.avatarColor,
          avatarVariant: result.user.avatarVariant,
        },
        accessibleRoomIdsFor(result.user),
      );
      if (presenceTouched) pushPresenceListToEachWs();
      announceAppAudienceChanges(appAudienceBefore);
      announceWebhookAudienceChanges(webhookAudienceBefore);
      if (pack !== undefined) afterMemberPackSaved(result.user.id);
      return { ok: true, user: result.user };
    },
    delete: closedForRemoval(async (input, closed) => {
      const { username, actor, identity, stillAllowed } = input;
      const target = closed?.target;
      const heir = closed?.heir;
      const appAudienceBefore = target
        ? snapshotAppVisibility(
            (app) =>
              app.userId === target.id ||
              agentManager
                .getAllAgents()
                .some(
                  (agent) =>
                    agent.userId === target.id &&
                    agent.id === app.createdByAgentId,
                ),
          )
        : new Map<string, AppVisibilityFacts>();
      const lastOwnerSession = {
        ok: false as const,
        status: 409 as const,
        code: "would_strand_office",
        error: lastSignedInOwnerReason(target?.id ?? ""),
      };
      // Both lockout checks (the last owner record in closedForRemoval)
      // before any side effect, so a refused delete moves nothing. They run
      // again with the record removal below: the awaits between can let a
      // sign-out or another delete land.
      // owner!=self is enforced by userDeleteNotSelfOwner upstream.
      if (target && (await ownerRemovalWouldStrandOffice(target.id))) {
        return lastOwnerSession;
      }
      // The member's agents, live and killed, pass to the oldest office
      // owner with the apps, schedules and webhooks they made (Nil,
      // 2026-10-20), and so do the member's own schedules and webhooks.
      // All the schedules and webhooks pass off (Nil, 2026-10-25). After
      // the 409s above, so a refused delete moves nothing; before the
      // record goes, so the sessions' manager stamps still find the
      // member's name. The caller can be the member.
      const passed: RemovedMember["passed"] = {
        agentIds: [],
        killedAgentIds: [],
        cronjobIds: [],
        webhookIds: [],
      };
      if (heir && getUserById(heir.id)?.role !== "owner")
        return {
          ok: false as const,
          status: 409 as const,
          code: "heir_changed",
          error:
            "The owner who gets this member's agents is no owner any more. Try again.",
        };
      if (target && heir) {
        // Taken before the agent transfers move the hooks the agents made.
        passed.webhookIds = webhookRegistry
          .list()
          .filter((hook) => hook.userId === target.id)
          .map((hook) => hook.id);
        passed.cronjobIds = cronjobManager
          .listCronjobs()
          .filter((job) => job.userId === target.id)
          .map((job) => job.id);
        const hookAudienceBefore = snapshotWebhookAudience((hook) =>
          passed.webhookIds.includes(hook.id),
        );
        turnOffMemberRecords(target, passed);
        for (const agent of agentManager.getAllAgents())
          if (agent.userId === target.id) {
            const moved = await transferAgentManager(agent.id, heir.id, actor, {
              removal: true,
            });
            // The agent stays the member's, so the member stays.
            if (isHostMoveRefusal(moved))
              return {
                ok: false as const,
                status: moved.status,
                code: moved.code,
                error: moved.reason,
              };
            passed.agentIds.push(agent.id);
          }
        passed.killedAgentIds = agentManager.reassignKilledAgents(target.id, {
          userId: heir.id,
          manager: heir.name,
        });
        passMemberRecordsToHeir(target, passed, heir);
        passed.apps = passMemberAppsToHeir(target.id, heir);
        announceWebhookAudienceChanges(hookAudienceBefore);
      }
      // The member goes to Removed members for 30 days (task 321e7b8e).
      // The archive is written before anything live goes, so a crash part
      // way leaves the member live, and the boot drops the archive (the
      // live record wins). It keeps the variables whole and the secrets
      // and MCP servers without a value or a sign-in: secret values go
      // with the member (Nil, 2026-11-02).
      if (target) {
        const connections = archivedConnectionsOf(target.id, mcpSources);
        archiveRemovedMember(
          {
            user: target,
            removedAt: Date.now(),
            removedBy: actor,
            heirId: heir?.id ?? null,
            heirName: heir?.name ?? null,
            passed,
          },
          connections,
        );
      }
      // The member's own secrets, variables, MCP servers and provider
      // sign-ins go from the live stores, before the record: a failed delete leaves the member, and
      // a retry finishes the job. Their API tokens go too, so a restore
      // brings none back.
      if (target) {
        mcpSources.secrets.removeMember(target.id);
        mcpSources.servers.removeMember(target.id);
        dropOAuthTokensOfScope({ kind: "user", userId: target.id });
        removeManagedUserEnv(target.id);
        webPushStore.removeMember(target.id);
        // Where their pages go: an open page can outlive the record.
        endPagerAddress(pagerSettings, target.id);
        pagerDelivery.rescheduleMember(target.id);
        webPushDelivery.rescheduleMember(target.id);
        // Logs the linked device out and deletes the WhatsApp session.
        await whatsappSupervisor.removeMember(target.id);
        // Stops their Discord bots and deletes the tokens and routes.
        await discordSupervisor.removeMember(target.id);
        // Stops their Telegram bot and deletes the token, routes and chats.
        telegramSupervisor.disconnect(target.id);
        // Deletes the Google key, the routes and the log of their email, and
        // ends the sign-in at Google.
        gmailSupervisor.disconnect(target.id);
        removeMemberSkillFolders(target.id);
        // Their own Claude and Codex sign-ins, API keys and cloud entry (task
        // 548d607b). Another member's agent can still run a Claude session
        // pinned to that home, with the token in memory: its process is
        // released.
        await providerAccounts.signOutRemovedMember(target.id);
        agentManager.releaseClaudeRoot(
          personalProviderHome(target.id, "claude"),
        );
        // Their OpenCode servers and sign-ins. A failure is logged and does
        // not keep the member.
        await signOutOpenCodeProfiles(target.id);
        // No mint lands for the member any more: they are closed (task
        // 1c27b906).
        await revokeApiTokensOfUser(target.id);
      }
      // The lockout checks again, in one auth mutex link with the removal.
      // A refusal here leaves the member with the steps above done, like
      // a failed delete: their follow-ups still run, the removal's do not.
      // The member is live, so they leave Removed members at once.
      // The paired browsers and computers and their pending codes go in the
      // same synchronous block as the record: a pair request cannot land
      // between them, and after it the pair handlers find no record. A
      // device kept would connect again after a restore. The office move that
      // they began ends there too. A failed devices or move write throws here
      // and leaves the member, like a failed delete.
      let refusal: ReturnType<typeof lastOwnerRecord> | null = null;
      if (closed && target) {
        const removed = await removeOwnerUnlessStranding(target.id, () => {
          // The caller authorized again, in the link of the removal: the
          // awaits above can let them lose the right (task 14968e3e). A
          // refusal takes the lockout refusal's path; the handler
          // answers with its own.
          if (!stillAllowed()) return lastOwnerRecord(target.id);
          if (wouldDeleteLeaveNoOwner(target.id))
            return lastOwnerRecord(target.id);
          cancelOfficeMoveOf(target.id, auditActor(identity, actor));
          extensionService?.store.revoke(target.id);
          computerService?.store.revoke(target.id);
          // The company account's record stays: it says whom an owner
          // removed (company-sign-in/rules.ts).
          dropCompanyToken(target.id);
          deleteUserById(target.id);
          // The member stays closed: a request can still wait.
          closed.removal.removed();
          return null;
        });
        if (removed === null) {
          // The extension also drops a gone member's sockets on its own
          // (revalidate); close them now, as the computers'.
          extensionService?.disconnect(target.id, true);
          computerService?.disconnect(target.id);
        }
        refusal =
          removed === "would_strand_office" ? lastOwnerSession : removed;
        // An app whose pass threw is still the member's: with no record its
        // owner may not run apps, so it stops now, not at the next boot.
        if (!refusal) stopAppsThatMayNotRun((app) => app.userId === target.id);
        if (refusal) dropRemovedMember(target.id);
      } else {
        // Idempotent: deleteUser is a no-op for an unknown username; the
        // users_list broadcast still fires so a watcher sees the target
        // absent.
        deleteUser(username);
      }
      if (!refusal) {
        emitUsersList();
        emitRemovedMembers();
        noteStandings();
        if (target) enterpriseSeats().release();
      }
      if (target) {
        // The proxy drops the secrets. The member's agents passed to the
        // heir above, so none of them still carries the member's.
        try {
          await secretsChanged();
        } catch {
          console.error("[secrets] the proxy did not take a change");
        }
        agentManager.refreshLimitedClaudeFamilies(target.id);
        if (!refusal) {
          await evictSessionsForUserId(target.id);
          // A removed member keeps no sign-in email: it is free for another
          // member, and a restored member comes back without one. Before the
          // links: a failed write of those throws.
          try {
            removeMemberEmail(target.id);
          } catch {
            console.error("[users] a removed member's email was not cleared");
          }
          if ((await revokeInvitesForUser(target)) > 0) emitInvitesList();
        }
      }
      announceAppAudienceChanges(appAudienceBefore);
      return refusal ?? { ok: true };
    }),
    removedList: () => listRemovedMembers().map(removedMemberWire),
    restore: async ({ id, agents, actor, stillAllowed, withRecord }) => {
      const member = getRemovedMember(id);
      if (!member)
        return {
          ok: false,
          status: 404,
          code: "not_found",
          error: "No removed member has this id.",
        };
      // A removed member's name is reserved, so a clash here is a record
      // edited by hand.
      if (getUserById(id) || getUser(member.user.name))
        return {
          ok: false,
          status: 409,
          code: "name_taken",
          error: `User "${member.user.name}" already exists`,
        };
      // A token stored for this id by a version before task 1c27b906 (a
      // mint between the delete's revoke and the record) does not come back.
      // No mint lands before the record returns: mintApiToken refuses a
      // member with none.
      await revokeApiTokensOfUser(id);
      // Leftover sign-in links go too: the delete's revoke may have failed,
      // or this restore may land before it ran. No mint, accept or extend
      // finds the member before the record returns. A failed write throws
      // here, before anything moves.
      if ((await revokeInvitesForUser({ id, name: member.user.name })) > 0)
        emitInvitesList();
      // The same for their sessions and their sign-in email.
      const notSaved = {
        ok: false as const,
        status: 500 as const,
        code: "not_saved",
        error:
          "The office could not end this member's old sign-ins, so the member was not restored. Try again.",
      };
      if (!(await endSessionsForRestore(id))) return notSaved;
      try {
        removeMemberEmail(id);
      } catch {
        return notSaved;
      }
      // Files first, then the record, then the archive goes: the live
      // record wins at boot, so a crash part way loses nothing. A refused
      // seat moves nothing, nor does a caller who lost the right while the
      // restore waited (task 14968e3e): the handler answers with its refusal.
      const seat = await enterpriseSeats().takeSeat(() => {
        if (!stillAllowed()) return { ok: false as const, error: "" };
        const connections = readArchivedConnections(id);
        restoreArchivedFiles(id);
        mcpSources.secrets.importShapes(id, connections.secrets);
        mcpSources.servers.importFromArchive(id, connections.mcpServers);
        const back = restoreUserRecord(member.user);
        // Only with the record: a refused restore leaves the member closed.
        if (back.ok) {
          reopenMember(id);
          withRecord?.();
        }
        return back;
      });
      if (!seat.ok) return enterpriseRefusal(seat);
      const restored = seat.value;
      if (!restored.ok) enterpriseSeats().release();
      if (!restored.ok)
        return {
          ok: false,
          status: 409,
          code: "name_taken",
          error: restored.error,
        };
      pruneStaleRoomRefs(
        agentManager.getOrdinaryRooms().map((room) => room.id),
      );
      dropRemovedMember(id);
      noteStandings();
      const result = await giveBackFromHeir(member, agents, actor);
      emitUsersList();
      emitRemovedMembers();
      try {
        await secretsChanged();
      } catch {
        console.error("[secrets] the proxy did not take a change");
      }
      return {
        ok: true,
        result: { user: getUserById(id) ?? restored.user, ...result },
      };
    },
    purge: async ({ id }) => {
      if (!getRemovedMember(id))
        return {
          ok: false,
          status: 404,
          code: "not_found",
          error: "No removed member has this id.",
        };
      purgeRemovedMember(id);
      emitRemovedMembers();
      return { ok: true };
    },
    attributionFor,
  };
  return {
    ...usersHandlers(usersDeps),
    ...companyWaitingHandlers({
      restore: (input) => usersDeps.restore(input),
      attributionFor,
      async addWithSeat(add) {
        const seat = await enterpriseSeats().takeSeat(add);
        if (!seat.ok) {
          const { status, code, error } = enterpriseRefusal(seat);
          return fail(status, code, error);
        }
        if (seat.value) enterpriseSeats().release();
        return seat.value;
      },
    }),
  };
}
