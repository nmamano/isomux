// Schedules and their runs.

import { resourceTargets, selectedTargets } from "../audit.ts";
import type {
  CronjobListWire,
  CronjobRun,
  LogEntry,
} from "../../../shared/types.ts";
import type {
  EditMessageReq,
  AffordanceReadFileReq,
  AffordanceDiffReq,
  CronCreateReq,
  CronUpdateReq,
  CronRunMessageReq,
  InstructionsReq,
  InstructionsRes,
} from "../../../shared/contract-shapes.ts";
import {
  type RouteDef,
  defineRoute,
  cap,
  type NoContent,
  type MessageAck,
  type OkTrue,
} from "../route-def.ts";

type CronjobSystemPromptRes = {
  systemPrompt: string;
  firstUserMessage: string;
};

export const CRON_ROUTES: readonly RouteDef[] = [
  defineRoute<void, CronjobListWire[]>({
    opId: "cron.list",
    method: "GET",
    path: "/api/cronjobs",
    auth: cap(["cron:read", "cron:own"], "operationalAuthenticated"),
    tokenArea: { area: "schedules", level: "read" },
    emits: [],
  }),
  defineRoute<void, CronjobListWire>({
    opId: "cron.get",
    method: "GET",
    path: "/api/cronjobs/:id",
    auth: cap(["cron:read", "cron:own"], "operationalAuthenticated"),
    tokenArea: { area: "schedules", level: "read" },
    emits: [],
  }),
  defineRoute<void, CronjobSystemPromptRes>({
    opId: "cron.readSystemPrompt",
    method: "GET",
    path: "/api/cronjobs/:id/system-prompt",
    auth: cap(["cron:read", "cron:own"], "operationalAuthenticated"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),
  defineRoute<CronCreateReq, CronjobListWire>({
    opId: "cron.create",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/cronjobs",
    auth: cap(
      ["cron:manage", "cron:own"],
      "and(notApp,operationalAuthenticated)",
    ),
    tokenArea: { area: "schedules", level: "write" },
    emits: ["cronjob_added"],
  }),
  defineRoute<CronUpdateReq, CronjobListWire>({
    opId: "cron.update",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/cronjobs/:id",
    auth: cap(["cron:manage", "cron:own"], "cronjobOwnerOrOfficeOwner(id)"),
    tokenArea: { area: "schedules", level: "write" },
    emits: ["cronjob_updated"],
  }),
  defineRoute<void, NoContent>({
    opId: "cron.delete",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/cronjobs/:id",
    auth: cap(["cron:manage", "cron:own"], "cronjobOwnerOrOfficeOwner(id)"),
    tokenArea: { area: "schedules", level: "write" },
    emits: ["cronjob_deleted"],
  }),
  defineRoute<void, { runId: string }>({
    opId: "cron.runNow",
    audit: {
      owner: "executor",
      targets: selectedTargets({ result: ["runId"] }),
    },
    method: "POST",
    path: "/api/cronjobs/:id/runs",
    auth: cap(
      ["cron:manage", "cron:own"],
      "and(notApp,cronjobOwnerOrOfficeOwner(id))",
    ),
    tokenArea: { area: "schedules", level: "write" },
    emits: ["cronjob_run_updated"],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  // The instructions every schedule run gets, off the :id namespace to avoid
  // shadowing /api/cronjobs/:id. The version guards one owner's tab against
  // another's.
  defineRoute<void, InstructionsRes>({
    opId: "cron.readInstructions",
    method: "GET",
    path: "/api/cron-instructions",
    auth: cap("cron:manage", "officeOwner"),
    tokenArea: { area: "schedules", level: "read" },
    emits: [],
  }),
  defineRoute<InstructionsReq, InstructionsRes>({
    opId: "cron.setInstructions",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "PUT",
    path: "/api/cron-instructions",
    auth: cap("cron:manage", "officeOwner"),
    tokenArea: { area: "schedules", level: "write" },
    emits: ["cronjobs_prompt_updated"],
  }),
  defineRoute<void, { runs: CronjobRun[] }>({
    opId: "cron.listRuns",
    method: "GET",
    path: "/api/cronjobs/:id/runs",
    auth: cap(["cron:read", "cron:own"], "operationalAuthenticated"),
    tokenArea: { area: "schedules", level: "read" },
    emits: [],
  }),
  defineRoute<void, { jobs: { cronjobId: string; runs: CronjobRun[] }[] }>({
    opId: "cron.listAllRuns",
    method: "GET",
    path: "/api/cron-runs",
    auth: cap(["cron:read", "cron:own"], "operationalAuthenticated"),
    tokenArea: { area: "schedules", level: "read" },
    emits: [],
  }),
  defineRoute<void, { run: CronjobRun; entries: LogEntry[] }>({
    opId: "cron.getRun",
    method: "GET",
    path: "/api/cronjobs/:id/runs/:runId",
    auth: cap(["cron:read", "cron:own"], "operationalAuthenticated"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),
  defineRoute<CronRunMessageReq, MessageAck>({
    opId: "cron.runMessage",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/cronjobs/:id/runs/:runId/messages",
    auth: cap(
      ["cron:manage", "cron:own"],
      "and(notApp,cronjobOwnerOrOfficeOwner(id))",
    ),
    tokenArea: { area: "schedules", level: "write" },
    emits: ["cron_run_log_entry"],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  defineRoute<EditMessageReq, MessageAck>({
    opId: "cron.editRunMessage",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/cronjobs/:id/runs/:runId/messages/:logEntryId",
    auth: cap(
      ["cron:manage", "cron:own"],
      "and(notApp,cronjobOwnerOrOfficeOwner(id))",
    ),
    tokenArea: { area: "schedules", level: "write" },
    emits: ["cron_run_log_entry"],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  defineRoute<AffordanceReadFileReq, OkTrue>({
    opId: "cron.runReadFile",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/cronjobs/:id/runs/:runId/read-file",
    auth: cap("self:affordance", "runParamMustEqualTokenRun"),
    tokenArea: { area: "files", level: "write" },
    emits: ["cron_run_log_entry"],
  }),
  defineRoute<AffordanceDiffReq, OkTrue>({
    opId: "cron.runDiff",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/cronjobs/:id/runs/:runId/diff",
    auth: cap("self:affordance", "runParamMustEqualTokenRun"),
    tokenArea: { area: "files", level: "write" },
    emits: ["cron_run_log_entry"],
  }),
];
