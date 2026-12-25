// The apps an agent made when its manager changes (task cf032293): each app
// the agent made that the old manager owns moves to the new manager. A host
// move names the apps that move (JudgedApp); any other app stays. A member
// removal and restore move apps the same way (moveApps, task cfcb76f8). A moved
// app reads only its new owner's personal secrets, so its grants leave the
// old manager's secrets. The ids go to the manager change's audit row.

import type { AppRecord } from "../shared/types.ts";
import { errMessage } from "../shared/errors.ts";
import { msg, type LogMessage } from "../shared/i18n/log-message.ts";
import type { AppGrant } from "./secret-store.ts";
import type { ManagerMoveRequests } from "./secret-requests.ts";

export interface AppOwnerMoveDeps {
  listApps: () => AppRecord[];
  updateOwner: (
    name: string,
    owner: { userId: string; username: string },
  ) => void;
  // The names of the secrets in `userId`'s scope that lost the grant.
  releaseApp: (userId: string, grant: AppGrant) => string[];
  // An id for the audit row of the manager change (noteAuditTarget).
  noteTarget: (id: string) => void;
  log?: (line: string) => void;
}

export interface AppOwnerMove {
  // The apps whose record names the new manager now.
  moved: AppRecord[];
  // Per moved app, the secret names it lost in the old manager's scope.
  released: { app: string; names: string[] }[];
}

// An app whose folder a host move judged for the new host. It moves only as
// it was then: the same registration, in the same folder.
export type JudgedApp = Pick<AppRecord, "name" | "createdAt" | "cwd">;

export function moveAgentApps(
  deps: AppOwnerMoveDeps,
  input: {
    agentId: string;
    from: string | null;
    to: { id: string; name: string };
    // The only apps that may move; null: every one (a change on one host).
    only: readonly JudgedApp[] | null;
  },
): AppOwnerMove {
  const { agentId, from, to, only } = input;
  const candidates = deps
    .listApps()
    .filter(
      (app) =>
        app.createdByAgentId === agentId &&
        app.userId === from &&
        (only === null ||
          only.some(
            (judged) =>
              judged.name === app.name &&
              judged.createdAt === app.createdAt &&
              judged.cwd === app.cwd,
          )),
    );
  return moveApps(deps, { apps: candidates, from, to });
}

// Moves each of `apps` (by name and registration) that `from` owns now to
// `to`. Also the apps of a removed member that no live agent of theirs made,
// and those a restore moves back (task cfcb76f8). An app deleted and
// registered again under the same name is another app and stays.
export function moveApps(
  deps: AppOwnerMoveDeps,
  input: {
    apps: readonly { name: string; createdAt: number }[];
    from: string | null;
    to: { id: string; name: string };
  },
): AppOwnerMove {
  const { from, to } = input;
  const log = deps.log ?? ((line: string) => console.error(line));
  const before = deps.listApps();
  const candidates = input.apps.filter((app) =>
    before.some(
      (a) =>
        a.name === app.name &&
        a.createdAt === app.createdAt &&
        a.userId === from,
    ),
  );
  for (const app of candidates) {
    try {
      deps.updateOwner(app.name, { userId: to.id, username: to.name });
    } catch (err) {
      log(`[manager] the app ${app.name} did not move: ${errMessage(err)}`);
    }
  }
  // The registry decides what moved: an update that threw or changed
  // nothing leaves the app, and its secrets, with the old manager.
  const after = deps.listApps();
  const moved = candidates.flatMap((app) => {
    const live = after.find(
      (a) => a.name === app.name && a.createdAt === app.createdAt,
    );
    return live && live.userId === to.id ? [live] : [];
  });
  const released: AppOwnerMove["released"] = [];
  for (const app of moved) {
    deps.noteTarget(app.name);
    if (from === null) continue;
    let names: string[] = [];
    try {
      names = deps.releaseApp(from, {
        name: app.name,
        createdAt: app.createdAt,
      });
    } catch (err) {
      log(
        `[manager] the secrets of ${from} could not release the app ${app.name}: ${errMessage(err)}`,
      );
    }
    for (const name of names) deps.noteTarget(name);
    released.push({ app: app.name, names });
  }
  return { moved, released };
}

// The agent's note on what a manager change did to its apps' secrets, its
// requests and its webhooks' secrets: `member` is the new manager, `previous`
// the old one. Empty when nothing changed.
export function managerMoveNote(
  member: string,
  previous: string,
  apps: AppOwnerMove,
  requests: ManagerMoveRequests,
  // The webhooks with a new secret that the agent was told about.
  newSecretHooks: readonly string[] = [],
): LogMessage[] {
  const note: LogMessage[] = [];
  for (const { app, names } of apps.released)
    if (names.length > 0)
      note.push(
        msg("systemEntries.managerMove.released", {
          app,
          member,
          previous,
          names: names.join(", "),
        }),
      );
  if (requests.reopened.length > 0)
    note.push(
      msg("systemEntries.managerMove.reopened", {
        member,
        names: requests.reopened.map((r) => r.name).join(", "),
      }),
    );
  for (const { name, app, code } of requests.notReopened)
    note.push(
      app !== undefined
        ? msg("systemEntries.managerMove.giveApp", { member, app, name })
        : code === "secret_exists" ||
            code === "variable_exists" ||
            code === "mcp_server_exists"
          ? msg("systemEntries.managerMove.usesOwn", { member, name })
          : msg("systemEntries.managerMove.notReopened", { name }),
    );
  if (requests.passOn.length > 0)
    note.push(
      msg("systemEntries.managerMove.passOn", {
        previous,
        names: requests.passOn.map((r) => r.name).join(", "),
      }),
    );
  if (requests.withdrawnBot)
    note.push(msg("systemEntries.managerMove.botWithdrawn", { previous }));
  if (newSecretHooks.length > 0)
    note.push(
      msg("systemEntries.managerMove.webhookSecrets", {
        names: newSecretHooks.join(", "),
      }),
    );
  return note;
}
