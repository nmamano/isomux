// The removed members of this office (server/removed-members.ts is the store):
// their delete for good, with every file they own, at boot, by the minute sweep
// or by an owner. New cleanup for a member who is gone goes here.
import { sweepCompanyRecords } from "./company-sign-in/accounts.ts";
import { hostFor, memberShareOf } from "./member-hosts.ts";
import { removeMemberShareFiles } from "./member-share-files.ts";
import { hasOwner, listUsers, getUserById } from "./users.ts";
import { createMcpServerSources } from "./mcp-servers.ts";
import {
  removePersonalProviderHomes,
  sweepPersonalProviderHomes,
} from "./provider-homes.ts";
import {
  beginOpenCodeProfilePurge,
  finishOpenCodeProfilePurges,
  purgeOpenCodeProfiles,
} from "./opencode-removed-profiles.ts";
import { hasMemberOsUser } from "./member-os-users.ts";
import { purgeMemberAgentSpace } from "./member-move-out.ts";
import { removeManagedUserEnv } from "./user-env.ts";
import {
  dropRemovedMember,
  listRemovedMembers,
  purgeExpiredRemovedMembers,
  reconcileRemovedMembers,
  removedMemberWire,
} from "./removed-members.ts";
import type { EmitContext } from "./events/emit.ts";
import type { EventId, EventPayloads } from "./events/registry.ts";

// What this module reads from server/isomux-office.ts.
export interface OfficeRemovedMembersDeps {
  liveEmit: <K extends EventId>(
    id: K,
    payload: EventPayloads[K],
    ctx?: EmitContext,
  ) => void;
  // The member's rows in the message log (MessageLog.removeMember).
  removeMessageLog: (userId: string) => void;
}

export function createRemovedMembers({
  liveEmit,
  removeMessageLog,
}: OfficeRemovedMembersDeps) {
  // The removed members, to every owner (task 321e7b8e).
  function emitRemovedMembers(): void {
    liveEmit("removed_members", {
      members: listRemovedMembers().map(removedMemberWire),
    });
  }

  // Before the archive goes, which is the only other trace of the member.
  function recordProfilePurgeOf(userId: string): void {
    if (!getUserById(userId)) beginOpenCodeProfilePurge(userId);
  }

  // A removed member is deleted for good (Delete now, or 30 days passed): the
  // archive, any live connection file a restore cut short left, and their
  // provider homes and OpenCode profiles with their conversations (tasks
  // 548d607b, b82f202c).
  function purgeRemovedMember(userId: string): void {
    recordProfilePurgeOf(userId);
    dropRemovedMember(userId);
    if (getUserById(userId)) return;
    removeMessageLog(userId);
    sweepCompanyRecords();
    const sources = createMcpServerSources();
    sources.secrets.removeMember(userId);
    sources.servers.removeMember(userId);
    removeManagedUserEnv(userId);
    removePersonalProviderHomes(userId);
    // Their copy in their own OS user's agent space goes through their runner.
    if (hasMemberOsUser(userId))
      void purgeMemberAgentSpace(userId, hostFor(userId));
    // After it: this one ends the profile key that it reads.
    void purgeOpenCodeProfiles(userId);
    // Their agents' uploads and screenshots in their share.
    const share = memberShareOf(userId);
    if (share)
      try {
        removeMemberShareFiles(share);
      } catch (error) {
        console.error(
          `[members] ${userId}: cannot remove the share files: ${(error as Error).message}`,
        );
      }
  }

  // Boot and the minute sweep: the members removed 30 days ago or more go.
  // How many went.
  function purgeExpiredMembers(): number {
    const purged = purgeExpiredRemovedMembers(Date.now(), recordProfilePurgeOf);
    for (const id of purged) purgeRemovedMember(id);
    if (purged.length > 0) emitRemovedMembers();
    return purged.length;
  }

  // The live and the removed members.
  const knownMemberIds = (): string[] => [
    ...listUsers().map((user) => user.id),
    ...listRemovedMembers().map((member) => member.user.id),
  ];

  // Boot: the live record wins (an unfinished removal or a finished restore),
  // then the expired members go. Never blocks the boot.
  function settleRemovedMembers(): void {
    try {
      reconcileRemovedMembers(listUsers().map((user) => user.id));
      // Before the expired members go: their own purge starts there. With no
      // owner, users.json can be an unreadable one, which loads as empty.
      if (hasOwner()) void finishOpenCodeProfilePurges(knownMemberIds());
      purgeExpiredMembers();
    } catch (err) {
      console.error("[users] removed members were not settled:", err);
    }
    // The provider homes of ids that are neither live nor removed (members
    // removed before Removed members existed). Never on a users.json that
    // lists no owner: an unreadable one loads as empty. An unreadable
    // removed-members.json throws, and nothing goes.
    try {
      if (hasOwner()) sweepPersonalProviderHomes(knownMemberIds());
    } catch (err) {
      console.error("[users] old provider homes were not swept:", err);
    }
    // What a stop left, or a write that failed.
    sweepCompanyRecords();
  }

  return {
    emitRemovedMembers,
    purgeRemovedMember,
    purgeExpiredMembers,
    settleRemovedMembers,
  };
}
