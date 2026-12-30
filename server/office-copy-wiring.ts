// The page "Finish the copy" over the live office (task 63490736).

import { existsSync } from "node:fs";
import type { CopyOwner } from "../shared/office-copy.ts";
import { appRegistry } from "./app-registry.ts";
import { loadCompanySignIn } from "./company-sign-in/settings.ts";
import { STATE_ROOT } from "./config.ts";
import { resolveCwd } from "./cwd-utils.ts";
import {
  hasMemberOsUser,
  memberOsUserIds,
  memberOsUserState,
} from "./member-os-users.ts";
import { createCopyPage, type CopyPage } from "./office-copy-page.ts";
import type { CopyFolder, CopySetupFile } from "./office-copy-pause.ts";
import {
  everyCopyRow,
  type CopyLive,
  type CopyLiveWork,
} from "./office-copy-rows.ts";
import { collectCopySetup, type CopySetup } from "./office-copy-setup.ts";
import {
  agentManager,
  cronjobManager,
  providerAccountManager,
} from "./office-managers.ts";
import { createSecretStore } from "./secret-store.ts";
import { listUsers } from "./users.ts";
import { webhookRegistry } from "./webhooks/registry.ts";

let page: CopyPage | null = null;

/** This office's page, built at the first use. */
export function currentCopyPage(): CopyPage {
  page ??= createCopyPage({ stateRoot: STATE_ROOT, live, missingFolders });
  return page;
}

/** Per boot: the harness boots several offices in one process. */
export function resetCopyPage(): void {
  page = null;
}

async function live(file: CopySetupFile): Promise<CopyLive> {
  const names = collectCopySetup({ stateRoot: STATE_ROOT, madeBy: null });
  return {
    names,
    emptySecrets: emptySecrets(file),
    signedIn: await signedIn(file, names),
    companySignInOn: companySignInOn(),
    schedules: cronjobManager.listCronjobs().map((job) => ({
      id: job.id,
      userId: job.userId ?? null,
      on: job.enabled,
    })),
    apps: reads<CopyLiveWork[]>(
      () =>
        appRegistry.list().map((app) => ({
          id: app.name,
          userId: app.userId ?? null,
          on: app.shouldRun !== false,
          createdAt: app.createdAt,
        })),
      () =>
        file.paused.apps.map(({ name, createdAt }) => ({
          id: name,
          userId: null,
          on: false,
          createdAt,
        })),
    ),
    webhooks: reads<CopyLiveWork[]>(
      () =>
        webhookRegistry.list().map((hook) => ({
          id: hook.id,
          userId: hook.userId ?? null,
          on: hook.enabled,
        })),
      () =>
        file.paused.webhooks.map(({ id }) => ({ id, userId: null, on: false })),
    ),
    agents: agentManager.getAllAgents().map((a) => ({
      id: a.id,
      name: a.name,
      cwd: resolveCwd(a.cwd),
    })),
    existingFolders: (file.folders ?? [])
      .map((f) => f.path)
      .filter((path) => existsSync(path)),
    copiedMembers: memberOsUserIds().filter((userId) => {
      const state = memberOsUserState(userId);
      return state.kind === "isolated" && state.movedIn?.copied === true;
    }),
    userIds: listUsers().map((u) => u.id),
  };
}

// A store that does not read closes no row: `unknown` says that nothing
// happened.
function reads<T>(read: () => T, unknown: () => T): T {
  try {
    return read();
  } catch (err) {
    console.error("[move-in] the copy's page could not read a store:", err);
    return unknown();
  }
}

function emptySecrets(file: CopySetupFile): CopyLive["emptySecrets"] {
  const store = createSecretStore();
  return file.setup.secrets.flatMap(({ owner, shapes }) =>
    reads<{ name: string }[]>(
      () => store.list(owner).filter((s) => s.needsValue),
      () => shapes,
    ).map(({ name }) => ({ owner, name })),
  );
}

function companySignInOn(): boolean {
  const settings = loadCompanySignIn();
  return settings !== "unreadable" && settings.enabled;
}

/** The providers of the open rows that are signed in now. */
async function signedIn(
  file: CopySetupFile,
  names: CopySetup,
): Promise<CopyLive["signedIn"]> {
  const closed = new Set(file.closed);
  const asked = everyCopyRow(file)
    .filter((row) => row.kind === "provider" && !closed.has(row.id))
    .map((row) => ({ owner: row.owner, id: row.name }));
  const checked = await Promise.all(
    asked.map(async (one) => ((await hasSignIn(one, names)) ? [one] : [])),
  );
  return checked.flat();
}

function hasSignIn(
  { owner, id }: { owner: CopyOwner; id: string },
  names: CopySetup,
): Promise<boolean> | boolean {
  // OpenCode keeps its sign-ins in a database. The office cannot read that of
  // a member with their own OS user: their row ends with Skip.
  if (id !== "claude" && id !== "codex")
    return names.providers.some(
      (p) => Bun.deepEquals(p.owner, owner) && p.ids.includes(id),
    );
  return providerAccountManager.signedIn(
    owner.kind === "office" ? { office: true } : { userId: owner.userId },
    id,
  );
}

/** The folders of the live agents that are not on this machine, by member.
 *  A member with their own OS user has theirs in a home that the office
 *  cannot read. */
function missingFolders(): CopyFolder[] {
  const found = new Map<string, CopyFolder>();
  for (const agent of agentManager.getAllAgents()) {
    if (hasMemberOsUser(agent.userId)) continue;
    const path = resolveCwd(agent.cwd);
    if (existsSync(path)) continue;
    const owner: CopyOwner = agent.userId
      ? { kind: "user", userId: agent.userId }
      : { kind: "office" };
    const key = JSON.stringify([owner, path]);
    const folder = found.get(key) ?? { owner, path, agentIds: [] };
    folder.agentIds.push(agent.id);
    found.set(key, folder);
  }
  return [...found.values()];
}
