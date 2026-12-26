// The demo's skills and memory.
import { skillFileProblem } from "../../shared/skill-validation.ts";
import { versionOf } from "../../shared/blob-version.ts";
import { translatorFor } from "../../shared/i18n/translate.ts";
import type {
  MemoryReadRes,
  MemoryReplaceReq,
  MemoryWriteRes,
  SkillCatalogEntry,
  SkillCatalogRes,
  SkillCreateReq,
  SkillFileRes,
  SkillSaveReq,
} from "../../shared/contract-shapes.ts";
import { injectedMemorySize } from "../../shared/memory-size.ts";
import { MEMORY_CAPS } from "../../shared/memory-caps.ts";
import { ApiError } from "../api.ts";
import { type DemoCall, NO_ROUTE } from "./state.ts";

const demoMemory = new Map<string, string>();

function demoMemoryKey(scope: string, scopeId: string | null): string {
  return `${scope}:${scopeId ?? ""}`;
}

function defaultDemoMemory(scope: string): string {
  if (scope === "agent") return "Keep answers concise and practical.";
  if (scope === "room") return "Use the shared project conventions.";
  if (scope === "office") return "Prefer clear, direct communication.";
  return "";
}

// The Skills page in the demo: a fixed catalog over in-memory files. Every
// engine shares user and built-in files; the project skill is Claude-only.
const DEMO_HOME = "/home/maya";
const DEMO_SKILL_DIR = `${DEMO_HOME}/.claude/skills`;
const demoDeletedSkills = new Set<string>();
const demoSkillFiles = new Map<string, { content: string; rev: number }>();

function demoSkillFile(
  name: string,
  description: string,
  body: string,
): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
}

const DEMO_SKILLS: Array<
  Omit<SkillCatalogEntry, "kind" | "dir" | "uses" | "editable"> & {
    body: string;
    uses?: number;
  }
> = [
  {
    name: "release-notes",
    source: "user",
    description:
      "Draft release notes from the commits since the last tag, grouped by area.",
    path: `${DEMO_SKILL_DIR}/release-notes/SKILL.md`,
    uses: 12,
    body: "# Release notes\n\n1. Run `git log --oneline <last-tag>..HEAD`.\n2. Group the commits by area: UI, server, docs.\n3. Write one plain line per change, for users, not developers.\n4. Show the draft in chat. Do not publish it.",
  },
  {
    name: "standup",
    source: "user",
    description: "Summarize what each agent in the room did since yesterday.",
    path: `${DEMO_SKILL_DIR}/standup/SKILL.md`,
    uses: 4,
    body: "# Standup\n\nRead the room's task board and the last day of each agent's log. Write three short lines per agent: done, next, blocked.",
  },
  {
    name: "deploy-check",
    source: "project",
    description:
      "Check that the site builds and the preview loads before a deploy.",
    path: `${DEMO_HOME}/antifeed/.claude/skills/deploy-check/SKILL.md`,
    project: `${DEMO_HOME}/antifeed`,
    body: "# Deploy check\n\n- `bun run build` passes.\n- The preview URL answers 200.\n- No console errors on the home page.",
  },
  {
    name: "grill-me",
    source: "isomux",
    description:
      "Interview the member about a plan until every branch of the decision tree is resolved.",
    path: "/opt/isomux/skills/grill-me/SKILL.md",
    uses: 2,
    body: "# Grill me\n\nAsk one question at a time about the plan. For each question, give your recommended answer.",
  },
  {
    name: "wrap-session",
    source: "isomux",
    description: "Check for loose ends and close the session cleanly.",
    path: "/opt/isomux/skills/wrap-session/SKILL.md",
    body: "# Wrap session\n\nList open threads, uncommitted work and promised follow-ups before you close.",
  },
];

function demoSkillCatalog(): SkillCatalogRes {
  const skills: SkillCatalogEntry[] = DEMO_SKILLS.filter(
    (s) => !demoDeletedSkills.has(s.path),
  ).map(({ body: _body, uses, ...s }) => ({
    ...s,
    kind: "skill",
    dir: s.path.replace(/\/[^/]+\/SKILL\.md$/, ""),
    editable: s.source === "user" || s.source === "project",
    uses: uses ?? 0,
  }));
  for (const path of demoSkillFiles.keys()) {
    if (skills.some((s) => s.path === path)) continue;
    const name = path.split("/").slice(-2)[0];
    const content = demoSkillFiles.get(path)?.content ?? "";
    skills.push({
      name,
      source: "user",
      kind: "skill",
      path,
      dir: DEMO_SKILL_DIR,
      editable: true,
      uses: 0,
      description: /description: (.+)/.exec(content)?.[1],
    });
  }
  return {
    engines: (["claude", "codex", "opencode"] as const).map((engine) => ({
      engine,
      skills:
        engine === "claude"
          ? skills
          : skills.filter((s) => s.source !== "project"),
    })),
    newSkillDir: DEMO_SKILL_DIR,
    home: DEMO_HOME,
  };
}

function demoSkillRead(path: string): SkillFileRes {
  if (demoDeletedSkills.has(path))
    throw new ApiError(404, "skill_not_found", "No skill has that path.");
  const stored = demoSkillFiles.get(path);
  if (stored)
    return {
      path,
      content: stored.content,
      rev: stored.rev,
      mtime: 0,
      editable: true,
    };
  const s = DEMO_SKILLS.find((x) => x.path === path);
  if (!s) throw new ApiError(404, "skill_not_found", "No skill has that path.");
  return {
    path,
    content: demoSkillFile(s.aliasFor ?? s.name, s.description ?? "", s.body),
    rev: 1,
    mtime: 0,
    editable: s.source === "user" || s.source === "project",
  };
}

export function skillRoutes(call: DemoCall): unknown {
  const { path, route, body } = call;

  if (route === "GET /api/skills") return demoSkillCatalog();
  if (route === "GET /api/skills/file")
    return demoSkillRead(
      new URLSearchParams(path.split("?")[1] ?? "").get("path") ?? "",
    );
  if (route === "PUT /api/skills/file") {
    const b = body as SkillSaveReq;
    const current = demoSkillRead(b.path);
    if (!current.editable)
      throw new ApiError(403, "read_only", "This skill is read-only.");
    if (current.rev !== b.expectedRev)
      throw new ApiError(409, "stale", "The skill file changed on disk.");
    const problem = b.path.endsWith("/SKILL.md")
      ? skillFileProblem(b.content)
      : null;
    if (problem)
      throw new ApiError(422, "invalid_skill", translatorFor("en").t(problem));
    const rev = current.rev + 1;
    demoSkillFiles.set(b.path, { content: b.content, rev });
    return { path: b.path, rev, mtime: 0 };
  }
  if (route === "DELETE /api/skills/file") {
    const b = body as { path: string; expectedRev: number };
    const current = demoSkillRead(b.path);
    if (!current.editable)
      throw new ApiError(403, "read_only", "This skill is read-only.");
    if (current.rev !== b.expectedRev)
      throw new ApiError(409, "stale", "The skill file changed on disk.");
    demoDeletedSkills.add(b.path);
    demoSkillFiles.delete(b.path);
    return;
  }
  if (route === "POST /api/skills") {
    const b = body as SkillCreateReq;
    const path = `${DEMO_SKILL_DIR}/${b.name}/SKILL.md`;
    if (demoSkillCatalog().engines[0].skills.some((s) => s.path === path))
      throw new ApiError(409, "skill_exists", "A skill with that name exists.");
    demoDeletedSkills.delete(path);
    const content = demoSkillFile(b.name, b.description, b.instructions ?? "");
    demoSkillFiles.set(path, { content, rev: 1 });
    return { path, content, rev: 1, mtime: 0, editable: true };
  }
  if (route === "GET /api/memory") {
    const query = new URLSearchParams(path.split("?")[1] ?? "");
    const scope = query.get("scope");
    const scopeId = query.get("scopeId");
    if (!(scope && Object.hasOwn(MEMORY_CAPS, scope)))
      throw new ApiError(400, "invalid_request", "Invalid memory scope");
    const key = demoMemoryKey(scope, scopeId);
    const text = demoMemory.get(key) ?? defaultDemoMemory(scope);
    return {
      text,
      version: versionOf(text),
      size: injectedMemorySize(text),
      cap: MEMORY_CAPS[scope as keyof typeof MEMORY_CAPS],
      scopeId: scope === "office" ? null : scopeId,
      name: null,
    } satisfies MemoryReadRes;
  }
  if (route === "PUT /api/memory") {
    const replacement = body as MemoryReplaceReq;
    const scopeId = replacement.scopeId ?? null;
    const key = demoMemoryKey(replacement.scope, scopeId);
    const current = demoMemory.get(key) ?? defaultDemoMemory(replacement.scope);
    if (replacement.version !== versionOf(current))
      throw new ApiError(409, "memory_conflict", "Memory changed");
    demoMemory.set(key, replacement.text);
    return { version: versionOf(replacement.text) } satisfies MemoryWriteRes;
  }
  return NO_ROUTE;
}
