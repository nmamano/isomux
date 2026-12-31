// The move routes of the old office (task 78733adf). /api/move/* is public
// for the auth wall: the new box has no session of this office. Each route
// but the redeem takes the move session as a bearer (hash compare). The
// front door answers them before the auth wall, like the webhook ingress,
// rate-limited like /readyz for off-box callers.
//
//   POST /api/move/redeem          {token, newBox} -> pairs ("code" -> "paired")
//   POST /api/move/preflight       -> 202 {id}
//   GET  /api/move/preflight/:id   -> the job status
//   POST /api/move/lock            {preflightId} -> 202, the MOVE lock
//   GET  /api/move/status          -> {state}
//   POST /api/move/manifest, GET /api/move/manifest/:id[/data],
//   POST /api/move/batch           -> the live pass in "paired" (slice 4a;
//                                     servePull, no SQLite snapshot)
//
// A copy pairing (task 63490736) never locks: preflight and lock answer 409
// copy_only, the pull reads a backup copy, and POST /api/move/done ends the
// pairing.
//
// The lock mirrors lockOfficeFromRoute (server/office-lockdown-route.ts):
// units record + state "move" (a failure answers 500 and changes nothing),
// lock this process, close the sockets, audit, answer, then stop with the
// move stop step: no quarantine and no LOCKDOWN marker. The service manager
// (Restart=always, checked) starts the process again, and the boot gate
// starts the MOVE-locked server.

import { rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { AuditActor } from "../shared/audit.ts";
import { errMessage } from "../shared/errors.ts";
import type { MoveOutsideFolders } from "../shared/office-move.ts";
import { endOfficeLeftovers } from "./office-lockdown-route.ts";
import {
  getStopFinalStep,
  restartOfficeProcess,
  setStopFinalStep,
} from "./server-stop.ts";
import {
  checkMoveSession,
  markMoveLocked,
  moveKindOf,
  moveStateRootRefusal,
  MOVE_PREFLIGHT_FRESH_MS,
  readMoveBody,
  readMoveState,
  redeemMoveCode,
  type MoveBoxInfo,
  type MoveRedeemRefusal,
  type MoveState,
} from "./office-move.ts";
import {
  MOVE_MEMBER_UNITS_FILE,
  moveMembersLockRefusal,
  writeMemberUnitsRecord,
  type MoveMember,
  type MoveMembersCheck,
  type MoveMemberUnits,
} from "./office-move-members.ts";
import type { MovePullDeps } from "./office-move-pull.ts";
import { movePullRouteOf, servePull } from "./move-locked-office.ts";
import type {
  MovePreflightJobs,
  MovePreflightResult,
  TurnInFlight,
} from "./office-move-preflight.ts";
import {
  MOVE_UNITS_FILE,
  writeUnitsRecord,
  type AgentUnit,
} from "./office-move-units.ts";

export const MOVE_API_PREFIX = "/api/move/";

export interface OfficeMoveRouteDeps {
  stateRoot: string;
  /** This box, as the redeem compares it. */
  ours(): MoveBoxInfo;
  preflight: MovePreflightJobs;
  turnsInFlight(): TurnInFlight[];
  /** The office unit's Restart= value, or null without a unit. */
  restartPolicy(): string | null;
  /** Members with their own OS user, read now (slice 3): the lock refuses
   *  while any member has one. */
  memberOsUsers(): MovePreflightResult["memberOsUsers"];
  /** Slice 5c-1: checkMoveMembers, read at the lock. When given, the lock
   *  refuses 409 member_os_users only with moveMembersLockRefusal, records
   *  the ready members in the state `move`, and stops and disables their
   *  units (the record first). */
  moveMembers?(): Promise<MoveMembersCheck>;
  /** Slice 5c-1: her units, through her runner (Q5). */
  stopMemberUnits?(member: MoveMember, units: AgentUnit[]): void;
  /** Slice 5b: the folders outside the home, read now: the lock refuses
   *  (409 folders_changed) when the move list differs from the preflight's,
   *  and records it in the state. */
  outsideFolders?(): MoveOutsideFolders;
  listUnits(): AgentUnit[];
  /** Locks this process (lockOfficeNow) and closes every socket. */
  lockProcess(): void;
  /** Slice 4: the pull routes in `paired` (the live pass); without it they
   *  answer 404 here. */
  pull?: MovePullDeps;
  audit(input: {
    operation:
      | "office.pairMove"
      | "office.lockForMove"
      | "office.moveExpired"
      | "office.movePulled"
      | "office.moveDone";
    actor: AuditActor;
    state?: MoveState;
  }): void;
  /** Stops the process after the answer, with the move stop step. The
   *  harness injects a recorder. */
  requestStop(units: AgentUnit[]): void;
  /** Company sign-in paused the member of this id, or they are no office
   *  owner now: their code and the new office that paired with it open
   *  nothing. */
  paused?(memberId: string): boolean;
  /** Off-box rate limit (allowReadyRequest's posture, its own budget). */
  allow(source: { onBox: boolean; client: string }): boolean;
  now(): Date;
}

export interface OfficeMoveFrontDoor {
  /** Drops an expired code or pairing (audited). The office's 1 min timer. */
  sweep(): void;
  /** Slice 4: the pairing ended (the owner's cancel, a lockdown; an expiry
   *  calls it itself). Stops every walk and batch stream in flight and
   *  deletes the move scratch folder. */
  endPull(): void;
  /** The answer to a /api/move/* request, or null for any other path. */
  handle(
    req: Request,
    url: URL,
    source: { onBox: boolean; client: string },
  ): Promise<Response | null>;
}

/** The audit actor of the new box's requests. */
export const MOVE_AUDIT_ACTOR: AuditActor = {
  kind: "office_move",
  id: "move",
  name: "New office",
};

/** How long after the lock's answer the process stops: time for the answer
 *  to go out. */
const STOP_DELAY_MS = 250;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });

const fail = (
  status: number,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
): Response => json({ error: { code, message }, ...extra }, status);

const sessionInvalid = () =>
  fail(
    401,
    "move_session_invalid",
    "No move session, or it is wrong or expired.",
  );

const TOO_LARGE = Symbol("too large");

// The body as JSON; undefined when it does not parse; TOO_LARGE over 64 KB.
async function readJson(req: Request): Promise<unknown> {
  const text = await readMoveBody(req);
  if (text === null) return TOO_LARGE;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const tooLarge = () =>
  fail(413, "body_too_large", "The body is larger than 64 KB.");

function asBoxInfo(v: unknown): MoveBoxInfo | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const b = v as Record<string, unknown>;
  const nullableString = (x: unknown) => x === null || typeof x === "string";
  if (
    !nullableString(b.release) ||
    !nullableString(b.commit) ||
    (b.stateRoot !== undefined && typeof b.stateRoot !== "string") ||
    typeof b.homePath !== "string" ||
    b.homePath.length === 0
  )
    return null;
  return {
    release: b.release,
    commit: b.commit,
    homePath: b.homePath,
    // A new box before slice 2b sends none: the redeem refuses it as a
    // different state root.
    stateRoot: typeof b.stateRoot === "string" ? b.stateRoot : "",
  };
}

export function createOfficeMoveFrontDoor(
  deps: OfficeMoveRouteDeps,
): OfficeMoveFrontDoor {
  // Slice 4: the live pass's streams of the current pairing end with it.
  let pullAbort = new AbortController();
  const endPull = () => {
    pullAbort.abort();
    pullAbort = new AbortController();
    if (!deps.pull) return;
    deps.pull.manifests.clear();
    deps.pull.copy?.manifests.clear();
    // It lists every path, and a snapshot may sit there.
    rmSync(deps.pull.batch.scratchDir, { recursive: true, force: true });
  };

  // Drops an expired code or pairing, audited once, and its preflights.
  const currentState = (): MoveState | null => {
    const { current, dropped } = readMoveState(deps.stateRoot, deps.now());
    if (dropped) {
      deps.preflight.clear();
      endPull();
      try {
        deps.audit({
          operation: "office.moveExpired",
          actor: MOVE_AUDIT_ACTOR,
          state: dropped,
        });
      } catch (err) {
        console.error("[move] could not write the audit row:", err);
      }
    }
    return current;
  };

  const redeem = async (
    req: Request,
    source: { onBox: boolean; client: string },
  ): Promise<Response> => {
    if (!source.onBox && !deps.allow(source))
      return fail(429, "rate_limited", "Too many requests. Try again later.");
    const body = await readJson(req);
    if (body === TOO_LARGE) return tooLarge();
    const b =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    const newBox = asBoxInfo(b?.newBox);
    if (!b || typeof b.token !== "string" || !b.token || !newBox)
      return fail(
        400,
        "invalid_request",
        "The body must be {token, newBox: {release, commit, homePath}}.",
      );
    currentState();
    const ours = deps.ours();
    const res = redeemMoveCode(deps.stateRoot, {
      token: b.token,
      newBox,
      ours,
      oursOnDisk: moveStateRootRefusal(ours),
      ...(deps.paused ? { paused: (id: string) => deps.paused!(id) } : {}),
      now: deps.now(),
    });
    if (res.ok) {
      deps.preflight.clear();
      try {
        deps.audit({ operation: "office.pairMove", actor: MOVE_AUDIT_ACTOR });
      } catch (err) {
        console.error("[move] could not write the audit row:", err);
      }
      return json({
        session: res.session,
        sessionExpiresAt: res.sessionExpiresAt,
        // Slice 2c-1: the key is always there (null: a system unit or none);
        // the new office refuses an answer without it as an older release.
        office: { ...res.office, officeUnit: res.office.officeUnit ?? null },
        ...(res.kind ? { kind: res.kind } : {}),
      });
    }
    if (res.status === 403)
      return fail(403, res.error, "The move code is wrong, used or expired.");
    return fail(409, res.error, refusalMessage(res.error), {
      ours: res.ours,
      theirs: res.theirs,
    });
  };

  const lock = async (
    req: Request,
    state: MoveState & { sessionHash: string },
  ): Promise<Response> => {
    if (state.state !== "paired")
      return fail(
        409,
        "not_paired",
        "The office is already locked for the move.",
      );
    const body = await readJson(req);
    if (body === TOO_LARGE) return tooLarge();
    const preflightId =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as { preflightId?: unknown }).preflightId
        : undefined;
    if (typeof preflightId !== "string" || !preflightId)
      return fail(400, "invalid_request", "The body must be {preflightId}.");
    const pf = deps.preflight.status(preflightId, state.sessionHash);
    const now = deps.now();
    if (
      !pf ||
      pf.state !== "ready" ||
      now.getTime() - pf.result.finishedAt > MOVE_PREFLIGHT_FRESH_MS
    )
      return fail(
        409,
        "preflight_stale",
        "Run the preflight again: this one is unknown, not finished or too old.",
      );
    if (deps.restartPolicy() !== "always")
      return fail(
        409,
        "no_service_manager",
        "The office must run under a service that restarts it always (Restart=always).",
      );
    // Read now, not from the preflight. Slice 5c-1: a member with their
    // own OS user moves when their runner can send their home; the check
    // says why not for each one.
    let ready: MoveMember[] = [];
    let memberUnits: MoveMemberUnits[] = [];
    if (deps.moveMembers) {
      let check: MoveMembersCheck;
      try {
        check = await deps.moveMembers();
      } catch (err) {
        console.error("[move] could not check the members:", err);
        return fail(
          500,
          "lock_failed",
          "The office could not check its members with their own OS user. It is not locked.",
        );
      }
      const refusal = moveMembersLockRefusal(check);
      if (refusal)
        return fail(
          409,
          "member_os_users",
          "Some members with their own OS user cannot move now. Fix the reason shown for each of them, then check again.",
          refusal,
        );
      if (!("broken" in check)) {
        ready = check.ready;
        memberUnits = ready.map((m) => ({
          userId: m.userId,
          osUser: m.osUser,
          units: check.members.find((i) => i.userId === m.userId)?.units ?? [],
        }));
      }
      // The check waited for the runners: the pairing may have ended, or its
      // maker may have been paused.
      currentState();
      const again = sessionOf(req);
      if (again?.state !== "paired" || again.sessionHash !== state.sessionHash)
        return fail(409, "not_paired", "The move pairing ended.");
    } else {
      const members = deps.memberOsUsers();
      if ("broken" in members || members.names.length > 0)
        return fail(
          409,
          "member_os_users",
          "Members with their own OS user cannot move yet. Turn it off for each of them, then check again.",
          members,
        );
    }
    const seen = new Set(pf.result.turnsInFlight.map((t) => t.agentId));
    const current = deps.turnsInFlight();
    const added = current.filter((t) => !seen.has(t.agentId));
    if (added.length > 0)
      return fail(
        409,
        "turns_changed",
        "Agents started working after the preflight. Run it again.",
        { turnsInFlight: current, newAgentIds: added.map((t) => t.agentId) },
      );
    // Slice 5b: the folders that move must be the ones the new office
    // checked (C4).
    let outside: string[];
    try {
      outside = (deps.outsideFolders?.().move ?? []).map((f) => f.path).sort();
    } catch (err) {
      console.error("[move] could not read the folders outside the home:", err);
      return fail(
        500,
        "lock_failed",
        `The office could not read its folders outside the home: ${errMessage(err)}. It is not locked.`,
      );
    }
    const agreed = (pf.result.outsideFolders?.move ?? [])
      .map((f) => f.path)
      .sort();
    if (
      outside.length !== agreed.length ||
      outside.some((p, i) => p !== agreed[i])
    )
      return fail(
        409,
        "folders_changed",
        "The folders outside the home changed after the preflight. Run it again.",
        { outside, preflight: agreed },
      );
    // The records and the state first: a failure changes nothing.
    const dropMemberUnits = () => {
      for (const name of [
        MOVE_MEMBER_UNITS_FILE,
        `${MOVE_MEMBER_UNITS_FILE}.tmp`,
      ])
        try {
          if (!statSync(join(deps.stateRoot, name)).isDirectory())
            rmSync(join(deps.stateRoot, name), { force: true });
        } catch {
          // Not there.
        }
    };
    if (memberUnits.length > 0)
      try {
        writeMemberUnitsRecord(deps.stateRoot, memberUnits);
      } catch (err) {
        console.error("[move] could not write the members' units record:", err);
        dropMemberUnits();
        return fail(
          500,
          "lock_failed",
          "The office could not record the units of its members. It is not locked.",
        );
      }
    let units: AgentUnit[];
    try {
      units = deps.listUnits();
      writeUnitsRecord(deps.stateRoot, units);
    } catch (err) {
      console.error("[move] could not write the units record:", err);
      rmSync(join(deps.stateRoot, `${MOVE_UNITS_FILE}.tmp`), { force: true });
      dropMemberUnits();
      return fail(
        500,
        "lock_failed",
        "The office could not record its units. It is not locked.",
      );
    }
    try {
      markMoveLocked(deps.stateRoot, {
        preflightId,
        now,
        outside,
        members: ready,
      });
    } catch (err) {
      console.error("[move] could not write the move state:", err);
      rmSync(join(deps.stateRoot, MOVE_UNITS_FILE), {
        force: true,
        recursive: true,
      });
      dropMemberUnits();
      return fail(
        500,
        "lock_failed",
        "The office could not record the move. It is not locked.",
      );
    }
    try {
      deps.lockProcess();
    } catch (err) {
      console.error("[move] could not lock the process:", err);
    }
    try {
      deps.audit({ operation: "office.lockForMove", actor: MOVE_AUDIT_ACTOR });
    } catch (err) {
      console.error("[move] could not write the audit row:", err);
    }
    console.log("[move] locked for the move; stopping the office");
    setTimeout(() => {
      // Her units first, through her runner, while this process still runs
      // (Q5); the record is written.
      for (const m of ready) {
        const mine = memberUnits.find((u) => u.userId === m.userId)?.units;
        if (!mine || mine.length === 0 || !deps.stopMemberUnits) continue;
        try {
          deps.stopMemberUnits(m, mine);
        } catch (err) {
          console.error(`[move] could not stop the units of ${m.name}:`, err);
        }
      }
      try {
        deps.requestStop(units);
      } catch (err) {
        console.error("[move] could not stop the office:", err);
      }
    }, STOP_DELAY_MS);
    return json({ locked: true }, 202);
  };

  // The state that the request's move session opens. While the member who made
  // the code is paused or no office owner, a pairing opens nothing; a locked office goes on.
  const sessionOf = (req: Request) => {
    const state = checkMoveSession(
      deps.stateRoot,
      req.headers.get("authorization"),
      deps.now(),
    );
    const paused =
      state?.state === "paired" &&
      state.byId !== undefined &&
      deps.paused?.(state.byId);
    return paused ? null : state;
  };

  return {
    sweep: () => {
      currentState();
    },
    endPull,
    async handle(req, url, source) {
      if (!url.pathname.startsWith(MOVE_API_PREFIX)) return null;
      const path = url.pathname.slice(MOVE_API_PREFIX.length);
      if (path === "redeem" && req.method === "POST")
        return redeem(req, source);

      // Slice 4: the pull while paired (the live pass).
      const pullRoute = movePullRouteOf(req.method, url.pathname);
      if (pullRoute) {
        if (!deps.pull) return fail(404, "not_found", "No such move route.");
        currentState();
        const paired = sessionOf(req);
        if (!paired) return sessionInvalid();
        return servePull(req, pullRoute, {
          stateRoot: deps.stateRoot,
          now: () => deps.now(),
          pull: deps.pull,
          state: paired,
          allowed: "paired",
          signal: pullAbort.signal,
          onFirstServed: (served) => {
            try {
              deps.audit({
                operation: "office.movePulled",
                actor: MOVE_AUDIT_ACTOR,
                state: served,
              });
            } catch (err) {
              console.error("[move] could not write the audit row:", err);
            }
          },
          // A copy's pairing (task 63490736): over, with the office open.
          onDone: (ended) => {
            endPull();
            deps.audit({
              operation: "office.moveDone",
              actor: MOVE_AUDIT_ACTOR,
              state: ended,
            });
          },
        });
      }

      const route =
        path === "preflight" && req.method === "POST"
          ? "startPreflight"
          : path.startsWith("preflight/") && req.method === "GET"
            ? "preflightStatus"
            : path === "lock" && req.method === "POST"
              ? "lock"
              : path === "status" && req.method === "GET"
                ? "status"
                : null;
      if (!route) return fail(404, "not_found", "No such move route.");

      currentState();
      const state = sessionOf(req);
      if (!state) return sessionInvalid();
      if (
        moveKindOf(state) === "copy" &&
        (route === "startPreflight" || route === "lock")
      )
        return fail(
          409,
          "copy_only",
          "This code gives a copy of the office. The office stays open.",
        );

      switch (route) {
        case "status":
          return json({ state: state.state });
        case "startPreflight": {
          if (state.state !== "paired")
            return fail(
              409,
              "not_paired",
              "The office is already locked for the move.",
            );
          const started = deps.preflight.start(state.sessionHash);
          return started.ok
            ? json({ id: started.id }, 202)
            : fail(409, "preflight_running", started.message);
        }
        case "preflightStatus": {
          let id = "";
          try {
            id = decodeURIComponent(path.slice("preflight/".length));
          } catch {
            // A bad % sequence names no preflight.
          }
          const status = id
            ? deps.preflight.status(id, state.sessionHash)
            : null;
          return status
            ? json(status)
            : fail(404, "not_found", "No such preflight.");
        }
        case "lock":
          return lock(req, state);
      }
    },
  };
}

function refusalMessage(error: MoveRedeemRefusal): string {
  switch (error) {
    case "state_root_outside_home":
      return "The office's data folder is not a real folder inside the office user's home.";
    case "state_root_differs":
      return "The office's data folder is in another place on the two machines.";
    case "home_path_differs":
      return "The office user's home folder differs between the two machines.";
    case "release_older":
      return "The new machine runs an older Isomux release. Update it first.";
    case "release_unknown":
      return "One machine does not run an Isomux release, and the two run different code.";
  }
}

/** The move stop step: the previous final step, the office's leftover
 *  processes, then stopAppsForMove and stopUnitsForMove. Never the
 *  credential quarantine. Each step logs its own failure and does not skip
 *  the next. */
export function moveStopStep(deps: {
  previous: ((signalAt: number) => Promise<unknown>) | null;
  endLeftovers(): Promise<number>;
  stopApps(): void;
  stopUnits(): void;
}): (signalAt: number) => Promise<void> {
  return async (signalAt) => {
    try {
      await deps.previous?.(signalAt);
    } catch (err) {
      console.error("[move] the stop-reap step failed:", err);
    }
    try {
      const ended = await deps.endLeftovers();
      if (ended > 0) console.log(`[move] ended ${ended} office processes`);
    } catch (err) {
      console.error("[move] could not end the office processes:", err);
    }
    try {
      deps.stopApps();
    } catch (err) {
      console.error("[move] could not stop the apps:", err);
    }
    try {
      deps.stopUnits();
    } catch (err) {
      console.error("[move] could not stop the units:", err);
    }
  };
}

/** The production stop of the move lock: after the stop hooks and the
 *  stop-reap step, ends the office's leftover processes, stops the apps and
 *  the units (moveStopStep), then raises SIGTERM on this process. The
 *  service manager (Restart=always) starts it again, in the MOVE-locked
 *  server. */
export function requestStopForMove(input: {
  stopApps: () => void;
  stopUnits: () => void;
}): void {
  setStopFinalStep(
    moveStopStep({
      previous: getStopFinalStep(),
      endLeftovers: endOfficeLeftovers,
      stopApps: input.stopApps,
      stopUnits: input.stopUnits,
    }),
  );
  restartOfficeProcess();
}
