// The office: settings, mail, moves, updates, storage, usage and the audit log.

import type {
  MintMoveCodeRes,
  MoveInCancelRes,
  MoveInStatus,
  OfficeMoveRes,
} from "../../../shared/office-move.ts";
import type {
  EnterpriseEnableReq,
  EnterpriseSecretReq,
  EnterpriseViewRes,
  MailSettingsWire,
  MailSettingsReq,
  MailTestRes,
  EmailSignInReq,
  EmailSignInWire,
  CompanyAccessReq,
  CompanyPausedRes,
  CompanySignInDropDraftReq,
  CompanySignInEnabledReq,
  CompanySignInReq,
  CompanySignInStartRes,
  CompanyOnlyCompanyReq,
  CompanyStartEmptyReq,
  CompanyWaitingReq,
  CompanyWaitingRes,
  CompanySignInWire,
  AccessSettingsReq,
  AccessSettings,
  OfficeSettingsReq,
  OfficeSettingsRes,
  OfficeUsageStatusRes,
  ValidateCwdReq,
  ValidateEnvReq,
  InstructionsReq,
  InstructionsRes,
  StorageUsageWire,
  UsageReportWire,
  StoragePruneReq,
  StorageCompressReq,
  StorageCompressRes,
  LogRetentionReq,
  LogRetentionWire,
  BackupSettingsReq,
  BackupSettingsRes,
  StoragePruneRes,
  BackupStatusWire,
  TerminalRecordingsListRes,
} from "../../../shared/contract-shapes.ts";
import { selectedTargets } from "../audit.ts";
import type {
  BackendModelWire,
  UpdateStatusWire,
} from "../../../shared/types.ts";
import {
  type RouteDef,
  defineRoute,
  cap,
  authn,
  member,
  type NoContent,
} from "../route-def.ts";

interface OfficeExportStatusRes {
  state: "running" | "ready" | "failed";
  bytes?: number;
  error?: string;
  expiresAt?: number;
}

export const OFFICE_ROUTES: readonly RouteDef[] = [
  defineRoute({
    opId: "audit.list",
    method: "GET",
    path: "/api/audit-log",
    query: [
      "actorKind",
      "actorId",
      "ownerId",
      "targetId",
      "operation",
      "from",
      "to",
      "before",
      "limit",
    ],
    auth: cap("audit:read", "auditOwner"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),
  // Terminal recordings (task 749cb7fd): the audit log's readers.
  defineRoute<void, TerminalRecordingsListRes>({
    opId: "terminalRecordings.list",
    method: "GET",
    path: "/api/terminal-recordings",
    query: ["agentId"],
    auth: cap("audit:read", "auditOwner"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),
  defineRoute({
    opId: "terminalRecordings.get",
    method: "GET",
    path: "/api/terminal-recordings/:id",
    safeIds: {
      id: {
        in: "path",
        unknown: { code: "not_found", message: "No such terminal recording." },
      },
    },
    auth: cap("audit:read", "auditOwner"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),
  // The office's mail account (task 3be8a01f). Human-only like the member
  // email: an agent that could point the office's mail at a server it runs
  // could read every sign-in link. Responses mask the password.
  defineRoute<void, MailSettingsWire>({
    opId: "mailSettings.get",
    method: "GET",
    path: "/api/mail-settings",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  defineRoute<MailSettingsReq, MailSettingsWire>({
    opId: "mailSettings.set",
    audit: { owner: "executor", targets: () => [] },
    method: "PUT",
    path: "/api/mail-settings",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "mailSettings.remove",
    audit: { owner: "executor", targets: () => [] },
    method: "DELETE",
    path: "/api/mail-settings",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  defineRoute<void, MailTestRes>({
    opId: "mailSettings.test",
    audit: { owner: "executor", targets: () => [] },
    method: "POST",
    path: "/api/mail-settings/test",
    auth: cap("invite:manage", "officeOwner"),
    emits: ["invites_list"],
  }),
  // The office switch for email sign-in on the wall (task 3be8a01f part 3).
  // Human only, like the mail settings: an agent that could turn it on would
  // open a sign-in path.
  defineRoute<void, EmailSignInWire>({
    opId: "emailSignIn.get",
    method: "GET",
    path: "/api/email-sign-in",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  defineRoute<EmailSignInReq, EmailSignInWire>({
    opId: "emailSignIn.set",
    audit: { owner: "executor", targets: () => [] },
    method: "PUT",
    path: "/api/email-sign-in",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  // Company sign-in (task ab6183d8). Human only: an agent that could point the
  // office at another provider could sign itself in as anyone. The three POSTs
  // answer the address the browser opens; none is a GET link, so another site
  // cannot start one.
  defineRoute<void, CompanySignInWire>({
    opId: "companySignIn.get",
    method: "GET",
    path: "/api/company-sign-in",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  defineRoute<void, CompanyPausedRes>({
    opId: "companySignIn.paused",
    method: "GET",
    path: "/api/company-sign-in/paused",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  defineRoute<void, CompanyWaitingRes>({
    opId: "companySignIn.waiting",
    method: "GET",
    path: "/api/company-sign-in/waiting",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  // Makes, restores or connects a member; the audit row names them.
  defineRoute<CompanyWaitingReq, CompanyWaitingRes>({
    opId: "companySignIn.decideWaiting",
    audit: { owner: "executor", targets: () => [] },
    method: "POST",
    path: "/api/company-sign-in/waiting/:id",
    auth: cap("invite:manage", "officeOwner"),
    emits: ["users_list", "removed_members"],
  }),
  defineRoute<CompanySignInReq | CompanySignInDropDraftReq, CompanySignInWire>({
    opId: "companySignIn.set",
    audit: { owner: "executor", targets: () => [] },
    method: "PUT",
    path: "/api/company-sign-in",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  defineRoute<CompanyAccessReq, CompanySignInWire>({
    opId: "companySignIn.setAccess",
    audit: { owner: "executor", targets: () => [] },
    method: "PUT",
    path: "/api/company-sign-in/access",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  defineRoute<CompanySignInEnabledReq, CompanySignInWire>({
    opId: "companySignIn.setEnabled",
    audit: { owner: "executor", targets: () => [] },
    method: "PUT",
    path: "/api/company-sign-in/enabled",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  defineRoute<CompanyOnlyCompanyReq, CompanySignInWire>({
    opId: "companySignIn.setOnlyCompany",
    audit: { owner: "executor", targets: () => [] },
    method: "PUT",
    path: "/api/company-sign-in/only-company",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  defineRoute<CompanyStartEmptyReq, CompanySignInWire>({
    opId: "companySignIn.startEmpty",
    audit: { owner: "executor", targets: () => [] },
    method: "POST",
    path: "/api/company-sign-in/start-empty",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  defineRoute<void, CompanySignInStartRes>({
    opId: "companySignIn.test",
    audit: { owner: "executor", targets: () => [] },
    method: "POST",
    path: "/api/company-sign-in/test",
    auth: cap("invite:manage", "officeOwner"),
    emits: [],
  }),
  defineRoute<void, AccessSettings>({
    opId: "office.getAccess",
    method: "GET",
    path: "/api/office/access",
    auth: cap("office:admin", "officeOwner"),
    emits: [],
  }),
  defineRoute<
    AccessSettingsReq,
    { signInUrl: string | null; restartRequired: boolean }
  >({
    opId: "office.setAccess",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "PUT",
    path: "/api/office/access",
    auth: cap("office:admin", "officeOwner"),
    emits: ["invites_list"],
  }),
  // In-UI update trigger (release channel). Owner-only like the rest of the
  // office-admin surface: an update restarts the server and interrupts every
  // agent. The POST launches the installed updater DETACHED (systemd unit, not
  // a child process); progress is out-of-band (the restart itself). No emits -
  // the update_status WS event is fed by the checker, not by these routes.
  defineRoute<
    void,
    {
      managed: boolean;
      serviceKind: "system" | "user" | null;
      busyAgents: number;
      status: UpdateStatusWire;
    }
  >({
    opId: "office.updateInfo",
    method: "GET",
    path: "/api/office/update",
    auth: cap("office:admin", "officeOwner"),
    emits: [],
  }),
  defineRoute<
    { tag: string },
    { ok: true; via: "system" | "user"; tag: string }
  >({
    opId: "office.triggerUpdate",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/office/update",
    auth: cap("office:admin", "officeOwner"),
    emits: [],
  }),
  // Task 24605cc1: the Refresh button on the Updates page, and the same check
  // for an owner's agent. The gate in server/release-check.ts keeps many
  // calls inside GitHub's limit.
  defineRoute<void, { status: UpdateStatusWire }>({
    opId: "office.checkForRelease",
    audit: {
      owner: "none",
      reason: "Asks GitHub for the latest release; changes only its copy.",
    },
    method: "POST",
    path: "/api/office/update/check",
    auth: cap("office:rescue", "officeOwnerOrOwnersAgent"),
    tokenArea: { area: "office", level: "write" },
    emits: ["update_status"],
  }),

  // The rescue kit inside the office (task cdd7883d; Nil, 2026-11-06: owners
  // and their agents). Lockdown writes its own audit row with the reason,
  // like the host command's. The guard refuses an agent with a permission
  // pack; the token areas are for the route contract.
  defineRoute<{ reason: string }, { locked: true }>({
    opId: "office.lockdown",
    audit: { owner: "store" },
    method: "POST",
    path: "/api/office/lockdown",
    auth: cap("office:rescue", "officeOwnerOrOwnersAgent"),
    tokenArea: { area: "office", level: "write" },
    emits: [],
  }),
  // Task d3d229a8: the office stops itself and its service manager starts it
  // again, so an agent restarts a system install without root.
  defineRoute<void, { restarting: true }>({
    opId: "office.restart",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/office/restart",
    auth: cap("office:rescue", "officeOwnerOrOwnersAgent"),
    tokenArea: { area: "office", level: "write" },
    emits: [],
  }),
  defineRoute<void, { id: string }>({
    opId: "office.startExport",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/office/exports",
    auth: cap("office:rescue", "officeOwnerOrOwnersAgent"),
    tokenArea: { area: "office", level: "write" },
    emits: [],
  }),
  defineRoute<void, OfficeExportStatusRes>({
    opId: "office.exportStatus",
    method: "GET",
    path: "/api/office/exports/:id",
    auth: cap("office:rescue", "officeOwnerOrOwnersAgent"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  // The bytes go to an owner's browser session only: an owner's agent can
  // start an export and hand the owner this link, but never reads it.
  defineRoute<void, void>({
    opId: "office.downloadExport",
    method: "GET",
    path: "/api/office/exports/:id/download",
    auth: cap("office:admin", "officeOwner"),
    emits: [],
  }),

  // Moving the office to another machine (task 78733adf). The code gives a
  // full copy of every member's data, so only an owner's browser session
  // mints it, like office.downloadExport. Reading and cancelling the move
  // before the lock are open to the owner's agents too.
  defineRoute<{ copy?: boolean }, MintMoveCodeRes>({
    opId: "office.mintMoveCode",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/office/move/code",
    auth: cap("office:admin", "officeOwner"),
    emits: [],
  }),
  defineRoute<void, OfficeMoveRes>({
    opId: "office.getMove",
    method: "GET",
    path: "/api/office/move",
    auth: cap("office:rescue", "officeOwnerOrOwnersAgent"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  defineRoute<void, { cancelled: boolean }>({
    opId: "office.cancelMove",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "DELETE",
    path: "/api/office/move",
    auth: cap("office:rescue", "officeOwnerOrOwnersAgent"),
    tokenArea: { area: "office", level: "write" },
    emits: [],
  }),

  // The new office's side of a move (task 78733adf, slice 2b). Starting and
  // the lock replace this whole office with another, so only an owner's
  // browser session does them; reading, the preflight again, the pull again
  // and the cancel are open to the owner's agents too.
  defineRoute<{ code: string }, MoveInStatus>({
    opId: "office.startMoveIn",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/office/move-in",
    auth: cap("office:admin", "officeOwner"),
    emits: [],
  }),
  defineRoute<void, MoveInStatus>({
    opId: "office.getMoveIn",
    method: "GET",
    path: "/api/office/move-in",
    auth: cap("office:rescue", "officeOwnerOrOwnersAgent"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  defineRoute<void, MoveInStatus>({
    opId: "office.rerunMoveInPreflight",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/office/move-in/preflight",
    auth: cap("office:rescue", "officeOwnerOrOwnersAgent"),
    tokenArea: { area: "office", level: "write" },
    emits: [],
  }),
  defineRoute<{ preflightId: string }, MoveInStatus>({
    opId: "office.lockMoveIn",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/office/move-in/lock",
    auth: cap("office:admin", "officeOwner"),
    emits: [],
  }),
  // Slice 2c-1: the old office goes MOVED and this office restarts into the
  // swap, so only an owner's browser session finishes.
  defineRoute<{ acceptMissing?: boolean }, MoveInStatus>({
    opId: "office.finishMoveIn",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/office/move-in/finish",
    auth: cap("office:admin", "officeOwner"),
    emits: [],
  }),
  // Slice 4: the copy while the old office runs, again.
  defineRoute<void, MoveInStatus>({
    opId: "office.copyMoveInLive",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/office/move-in/live",
    auth: cap("office:rescue", "officeOwnerOrOwnersAgent"),
    tokenArea: { area: "office", level: "write" },
    emits: [],
  }),
  defineRoute<void, MoveInStatus>({
    opId: "office.retryMoveIn",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/office/move-in/pull",
    auth: cap("office:rescue", "officeOwnerOrOwnersAgent"),
    tokenArea: { area: "office", level: "write" },
    emits: [],
  }),
  defineRoute<void, MoveInCancelRes>({
    opId: "office.cancelMoveIn",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "DELETE",
    path: "/api/office/move-in",
    auth: cap("office:rescue", "officeOwnerOrOwnersAgent"),
    tokenArea: { area: "office", level: "write" },
    emits: [],
  }),

  defineRoute<void, OfficeSettingsRes>({
    opId: "office.getSettings",
    method: "GET",
    path: "/api/office/settings",
    auth: cap("office:settings", "officeSettingsOwner"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  // The member usage cap's status lines, read from the providers. Apart from
  // the settings so that read does not wait on them.
  defineRoute<void, OfficeUsageStatusRes>({
    opId: "office.getMemberUsageStatus",
    method: "GET",
    path: "/api/office/member-usage-status",
    query: ["provider"],
    auth: cap("office:settings", "officeSettingsOwner"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  defineRoute<OfficeSettingsReq, NoContent>({
    opId: "office.setSettings",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "PUT",
    path: "/api/office/settings",
    auth: cap("office:settings", "officeSettingsOwner"),
    tokenArea: { area: "office", level: "write" },
    emits: ["office_settings_updated"],
  }),
  // Enterprise seats (server/enterprise-seats.ts): the Enterprise Contract
  // box, its secret and the seat service's answer. No route returns the
  // secret.
  defineRoute<void, EnterpriseViewRes>({
    opId: "office.enterprise.get",
    method: "GET",
    path: "/api/office/enterprise",
    auth: cap("office:settings", "officeSettingsOwner"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  defineRoute<EnterpriseEnableReq, EnterpriseViewRes>({
    opId: "office.enterprise.setEnabled",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "PUT",
    path: "/api/office/enterprise",
    auth: cap("office:settings", "officeSettingsOwner"),
    tokenArea: { area: "office", level: "write" },
    emits: [],
  }),
  defineRoute<EnterpriseSecretReq, EnterpriseViewRes>({
    opId: "office.enterprise.setSecret",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/office/enterprise/secret",
    auth: cap("office:settings", "officeSettingsOwner"),
    tokenArea: { area: "office", level: "write" },
    emits: [],
  }),
  defineRoute<void, EnterpriseViewRes>({
    opId: "office.enterprise.check",
    audit: {
      owner: "none",
      reason: "Asks the seat service for the count; changes only its copy.",
    },
    method: "POST",
    path: "/api/office/enterprise/check",
    auth: cap("office:settings", "officeSettingsOwner"),
    tokenArea: { area: "office", level: "write" },
    emits: [],
  }),
  // The office instructions. Their version covers the text only.
  defineRoute<void, InstructionsRes>({
    opId: "office.readInstructions",
    method: "GET",
    path: "/api/office/instructions",
    auth: cap("office:settings", "officeSettingsOwner"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  defineRoute<InstructionsReq, InstructionsRes>({
    opId: "office.setInstructions",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "PUT",
    path: "/api/office/instructions",
    auth: cap("office:settings", "officeSettingsOwner"),
    tokenArea: { area: "office", level: "write" },
    emits: ["office_settings_updated"],
  }),
  defineRoute<ValidateCwdReq, { ok: boolean; error?: string }>({
    opId: "validate.cwd",
    audit: {
      owner: "none",
      reason: "Validates a path without changing state.",
    },
    method: "POST",
    path: "/api/validate/cwd",
    auth: cap("agent:manage", "operationalAuthenticated"),
    tokenArea: { area: "agentManagement", level: "read" },
    emits: [],
  }),
  defineRoute<
    ValidateEnvReq,
    { ok: boolean; keyCount?: number; error?: string }
  >({
    opId: "validate.env",
    audit: {
      owner: "none",
      reason: "Validates an environment without changing state.",
    },
    method: "POST",
    path: "/api/validate/env",
    // Object-level policy (office or another user ⇒ officeOwner; own user ⇒
    // self) lives ENTIRELY in the validateEnvBodySelfSubject precondition, NOT
    // the guard: this route's subject is body.username (scope:"user") and there
    // is NO :username path param, so the params-based selfUser guard could never
    // match it. The guard is therefore just `authenticated`; stage-1 office:read
    // excludes API scope because environment validation supports user settings,
    // not remote operation. (A prior or(officeOwner, selfUser) collapsed
    // to officeOwner and wrongly denied a member validating their OWN env before
    // the precondition could run - do not reinstate it.)
    auth: cap("office:read", "authenticated"),
    tokenArea: { area: "agentManagement", level: "read" },
    emits: [],
    preconditions: ["validateEnvBodySelfSubject"],
  }),
  // A POST, not a GET: listing models can start the member's backend and, for
  // OpenCode, load the project config of cwd, so a page on another site must
  // not trigger it (authenticate() checks Origin only on unsafe methods).
  defineRoute<
    { cwd: string; includeHidden?: boolean },
    { models: BackendModelWire[]; error?: string; authError?: boolean }
  >({
    opId: "backends.listModels",
    audit: {
      owner: "none",
      reason: "Listing a backend's models writes no office record.",
    },
    method: "POST",
    path: "/api/backends/:agentType/models",
    // Every agent spawns (agent:spawn), so it may read the models it can
    // spawn with; the handler applies the spawn folder rule.
    auth: member(
      cap(
        ["agent:manage", "agent:spawn"],
        "and(operationalAuthenticated,hasOwningUser)",
      ),
    ),
    tokenArea: { area: "agentManagement", level: "read" },
    emits: [],
  }),

  defineRoute<void, BackupStatusWire>({
    opId: "system.backupStatus",
    method: "GET",
    path: "/api/backup/status",
    auth: cap("office:read", "operationalAuthenticated"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  // How often, how many copies, which folder. Owner-only, like storage.prune.
  defineRoute<BackupSettingsReq, BackupSettingsRes>({
    opId: "system.setBackupSettings",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "PUT",
    path: "/api/backup/settings",
    auth: cap("office:admin", "officeOwner"),
    emits: [],
  }),
  // Deployment version identity. Any authenticated caller, agents included:
  // version identity is harmless
  // metadata and agents legitimately reason about what's deployed.
  defineRoute<
    void,
    { version: string | null; commit: string | null; release: string | null }
  >({
    opId: "system.version",
    method: "GET",
    path: "/api/version",
    auth: authn("operationalAuthenticated"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),

  // Disk-usage breakdown of the office footprint. Same posture as
  // backupStatus - office:read + authenticated: every human, plus PRIVILEGED
  // agents (a plain agent token lacks office:read and gets 403). The handler
  // strips the per-agent detail AND every filesystem path for non-owners, since
  // the detail enumerates log dirs for agents in rooms the caller may not see.
  defineRoute<void, StorageUsageWire>({
    opId: "storage.usage",
    method: "GET",
    path: "/api/storage/usage",
    auth: cap("office:read", "operationalAuthenticated"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  // Structured counterpart to /isomux-usage. The handler derives the audience
  // from the authenticated caller; no query or body field can widen it.
  defineRoute<void, UsageReportWire>({
    opId: "usage.read",
    method: "GET",
    path: "/api/usage",
    auth: cap("office:read", "operationalAuthenticated"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  // Manual prune. Owner-only and DRY RUN unless the body says apply:true. The
  // daily cleanup calls the planners directly (server/storage-retention.ts).
  defineRoute<StoragePruneReq, StoragePruneRes>({
    opId: "storage.prune",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/storage/prune",
    auth: cap("office:admin", "officeOwner"),
    emits: [],
  }),
  // Manual lossless compression of old transcripts. Owner-only and DRY RUN
  // unless the body says apply:true (server/storage-compress.ts).
  defineRoute<StorageCompressReq, StorageCompressRes>({
    opId: "storage.compress",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/storage/compress",
    auth: cap("office:admin", "officeOwner"),
    emits: [],
  }),
  // The automatic log cleanup (server/storage-retention.ts): its two ages and
  // its last run. Read like backupStatus; set by the owner only, like
  // setBackupSettings.
  defineRoute<void, LogRetentionWire>({
    opId: "storage.retention",
    method: "GET",
    path: "/api/storage/retention",
    auth: cap("office:read", "operationalAuthenticated"),
    tokenArea: { area: "office", level: "read" },
    emits: [],
  }),
  defineRoute<LogRetentionReq, LogRetentionWire>({
    opId: "storage.setRetention",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "PUT",
    path: "/api/storage/retention",
    auth: cap("office:admin", "officeOwner"),
    emits: [],
  }),
];
