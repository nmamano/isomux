// Shared memory and skills.

import { selectedTargets } from "../audit.ts";
import type {
  MemoryCreateReq,
  MemoryReplaceReq,
  MemoryReadRes,
  MemoryAppendRes,
  MemoryWriteRes,
  SkillUsageCountsRes,
  SkillCatalogRes,
  SkillFileRes,
  SkillSaveReq,
  SkillDeleteReq,
  SkillSaveRes,
  SkillCreateReq,
} from "../../../shared/contract-shapes.ts";
import { type RouteDef, defineRoute, cap, authn } from "../route-def.ts";

export const MEMORY_SKILL_ROUTES: readonly RouteDef[] = [
  // Three verbs: READ (whole file + version), APPEND (one line),
  // REPLACE (whole-file overwrite, version-guarded). All scopes; access by scope
  // follows the rooms and is checked in the handler (handlers/memory.ts).
  defineRoute<void, MemoryReadRes>({
    opId: "memory.read",
    method: "GET",
    path: "/api/memory",
    query: ["scope", "scopeId"],
    auth: cap("memory:read", "operationalAuthenticated"),
    tokenArea: { area: "memory", level: "read" },
    emits: [],
  }),
  defineRoute<MemoryCreateReq, MemoryAppendRes>({
    opId: "memory.append",
    audit: { owner: "store" },
    method: "POST",
    path: "/api/memory",
    auth: cap("memory:write", "operationalAuthenticated"),
    tokenArea: { area: "memory", level: "write" },
    emits: [],
  }),
  defineRoute<MemoryReplaceReq, MemoryWriteRes>({
    opId: "memory.replace",
    audit: { owner: "store" },
    method: "PUT",
    path: "/api/memory",
    auth: cap("memory:write", "operationalAuthenticated"),
    tokenArea: { area: "memory", level: "write" },
    emits: [],
  }),

  // The CALLER's own skill-use counters order the skill menu. They are keyed off
  // the token/cookie userId, never a param - one user cannot read another's
  // counts through this route.
  // office:read keeps plain agent tokens out (they lack it); the Skill popover is
  // the intended consumer.
  defineRoute<void, SkillUsageCountsRes>({
    opId: "skills.usageCounts",
    method: "GET",
    path: "/api/skill-usage",
    auth: cap("office:read", "operationalAuthenticated"),
    tokenArea: { area: "skills", level: "read" },
    emits: [],
  }),

  // The skills page. Skills are files under the server user's home that every
  // agent on the box runs, so reading the catalog and a listed SKILL.md needs
  // only an operational identity (an agent can read them with its own tools
  // anyway). Saving, deleting and creating change those files, so they take editor:use,
  // the capability behind the editor panel's save. The handlers limit read and
  // mutations to paths the caller's own catalog lists. Mutations re-read the
  // agents' skills; the slash_commands refresh reaches each agent's viewers.
  defineRoute<void, SkillCatalogRes>({
    opId: "skills.catalog",
    method: "GET",
    path: "/api/skills",
    auth: authn("operationalAuthenticated"),
    tokenArea: { area: "skills", level: "read" },
    emits: [],
  }),
  defineRoute<void, SkillFileRes>({
    opId: "skills.readFile",
    method: "GET",
    path: "/api/skills/file",
    query: ["path"],
    auth: authn("operationalAuthenticated"),
    tokenArea: { area: "skills", level: "read" },
    emits: [],
  }),
  defineRoute<SkillSaveReq, SkillSaveRes>({
    opId: "skills.saveFile",
    audit: { owner: "executor", targets: selectedTargets({ body: ["path"] }) },
    method: "PUT",
    path: "/api/skills/file",
    auth: cap("editor:use", "operationalAuthenticated"),
    tokenArea: { area: "skills", level: "write" },
    emits: ["slash_commands"],
  }),
  defineRoute<SkillDeleteReq, void>({
    opId: "skills.deleteFile",
    audit: { owner: "executor", targets: selectedTargets({ body: ["path"] }) },
    method: "DELETE",
    path: "/api/skills/file",
    auth: cap("editor:use", "operationalAuthenticated"),
    tokenArea: { area: "skills", level: "write" },
    emits: ["slash_commands"],
  }),
  defineRoute<SkillCreateReq, SkillFileRes>({
    opId: "skills.create",
    audit: {
      owner: "executor",
      targets: selectedTargets({ result: ["path"] }),
    },
    method: "POST",
    path: "/api/skills",
    auth: cap("editor:use", "operationalAuthenticated"),
    tokenArea: { area: "skills", level: "write" },
    emits: ["slash_commands"],
  }),
];
