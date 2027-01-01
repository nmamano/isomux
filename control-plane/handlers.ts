// One poll-once handler per operation kind.
//
// Slice 1 drove the box with three blocking loops: wait-for-SSH, the installer
// tick loop and the HTTPS wait. Nothing here loops. Each handler makes ONE
// bounded remote call and returns a verdict; the scheduler owns the waiting, so
// a crash between two polls is just a tick that did not happen rather than a
// half-finished flow nobody can resume.
//
// The slice-1 primitives are called, not reimplemented: the authorized_keys
// surgery, the pin-into-a-throwaway probe, the launch/tick protocol and the
// removal proof all still live in driver.ts.

import * as fs from "node:fs";
import * as path from "node:path";
import { CREATE_ARMED_PHASE } from "./create-latch.ts";
import { CreateNotSent, type CreateCoordinator } from "./create-coordinator.ts";
import { stopSignupsIn } from "./signup-gate-admin.ts";
import {
  CLEANUP_REMOTE_PATH,
  CLEANUP_UNIT_NAME,
  MAIL_RELAY_KEY_REMOTE_PATH,
  WRAPPER_REMOTE_PATH,
  composeRemoteScript,
  identityFor,
  installCustomerKey,
  installFile,
  installText,
  parseLaunch,
  parseRestart,
  parseTick,
  parseTimerEvidence,
  probeAndPinOnce,
  proveRemoval,
  renderCleanupUnits,
  resetHostKeyPin,
  revokeAccess,
  rewriteKeyWithExpiry,
  timerIsArmed,
  type TimerEvidence,
} from "./driver.ts";
import { ACCESS_WINDOW_MS } from "./access-window-policy.ts";
import { runtimeRepoFile } from "./runtime-files.ts";
import { failureEvidence, diagnosticText } from "./failure-evidence.ts";
import { destroyPrivateKey, type KeyPair } from "./keys.ts";
import { customerKeyFingerprint, validateCustomerSshKey } from "./key-lines.ts";
import { probeLiveness } from "./liveness.ts";
import type { LivenessResult } from "./liveness.ts";
import {
  clearAttentionIn,
  raiseAttention,
  raiseAttentionIn,
} from "./attention.ts";
import { resolveRecords, type DnsAnswers } from "./deprovision.ts";
import {
  WILDCARD_DNS_RUNG,
  wildcardDnsReasonFor,
  wildcardDnsVerdict,
  wildcardProbeHost,
  sameWildcardAnswers,
} from "./wildcard-dns.ts";
import { redactValues, type Reporter } from "./report.ts";
import { loadAnyRun, loadRun, saveRun, type RunRecord } from "./run-record.ts";
import {
  ObserverWriteFailed,
  RemoteTimeoutError,
  SSH_INTERNAL_EXIT,
  SshClient,
  classifyAuth,
  type Exec,
  type ExecResult,
  type SshTarget,
} from "./ssh.ts";
import {
  auditOutcomeOf,
  operationConditionReason,
  reasonLine,
} from "./tick.ts";
import type { HandlerContext, Handler, HandlerResult } from "./tick.ts";
import type { CreateRequest, InstanceView } from "./provider.ts";
import { ACTIVE_STATUSES, type InstanceRow } from "./store.ts";
import {
  issueCertificateCredential,
  revokeCertificateCredentials,
} from "./certificate-credentials.ts";
import { parseCertificateEndpoint } from "./certificate-service.ts";
import { issueMailRelayKey } from "./mail-relay.ts";
import type { OfficeDnsWriter } from "./cloudflare-dns.ts";

export interface HandlerDeps {
  exec: Exec;
  reporter: Reporter;
  runsDir: string;
  keysDir: string;
  /** Present only in the deployed provisioner that may reach a paid create. */
  coordinator?: CreateCoordinator;
  createRequest?: (instance: InstanceRow) => Promise<CreateRequest>;
  getCreatedAsset?: (providerId: string) => Promise<InstanceView>;
  /** Where the installer comes from. Injected so a test needs no 100KB fixture. */
  installerPath?: string;
  ownerName?: string;
  /** Public provisioner URL. Its absence refuses a hosted install. */
  certificateEndpoint?: string;
  /** DNS record reads are injected for the provisioning predicate's tests. */
  resolveDns?: (host: string) => Promise<DnsAnswers>;
  /** The configured target zone writer. Absent means DNS work retries loudly. */
  officeDns?: OfficeDnsWriter;
  probeHttps?: (
    host: string,
    expectedIpv4: string | undefined,
  ) => Promise<LivenessResult>;
  /**
   * Where a DASHBOARD-REQUESTED invite goes: the provisioner's in-memory
   * one-shot hold, and nowhere else.
   *
   * A narrow structural type rather than the class, so this file cannot reach
   * anything else on it. Present only in the long-lived provisioner; its
   * ABSENCE is what makes a customer-requested mint refuse rather than fall
   * back to printing a live credential at whoever is watching the process.
   */
  deliver?: {
    hold(operationId: string, instanceId: string, url: string): void;
  };
}

// ------------------------------------------------------- set_dns, repoint_dns

export function setDnsHandler(deps: HandlerDeps): Handler {
  return officeDnsHandler("set_dns", deps);
}

/**
 * The same write as set_dns, for an office whose provider address moved (a
 * plan change can move it). The asset reconcile opens it; nothing follows it.
 */
export function repointDnsHandler(deps: HandlerDeps): Handler {
  return officeDnsHandler("repoint_dns", deps);
}

function officeDnsHandler(
  kind: "set_dns" | "repoint_dns",
  deps: HandlerDeps,
): Handler {
  return {
    kind,
    timeoutIsRetryable: false,
    async run(ctx): Promise<HandlerResult> {
      const ipv4 = ctx.asset?.ipv4;
      // The provider asset starts with ipv4: null. The reconcile pass is the
      // one authority that fills it, and verify_https reads the same field.
      if (!ipv4) {
        return {
          kind: "retry",
          reason: "the instance has no IPv4 address to set office DNS against",
        };
      }
      if (!deps.officeDns) {
        const reason = "the Cloudflare office DNS writer is not configured";
        await ctx.store.tx(() =>
          raiseAttentionIn(ctx.store, {
            instanceId: ctx.instance.id,
            reasonClass: "operation_condition",
            sourceOpId: ctx.op.id,
            reason,
            severity: "warning",
            actor: "lifecycle",
          }),
        );
        return { kind: "retry", reason };
      }
      try {
        await remote(ctx, "set_office_dns", (signal) =>
          deps.officeDns!.replaceOfficeARecords(
            ctx.instance.name,
            ipv4,
            signal,
          ),
        );
      } catch (err) {
        return {
          kind: "retry",
          reason: `could not set office DNS: ${messageOf(err)}`,
        };
      }
      // The records now point at the address read above. If it is still the
      // asset's address, that also resolves an address move the reconcile
      // raised (tick.ts addressMoved). If another holder's poll moved it
      // during the write, nothing is resolved: the retry writes the newest.
      const assetId = ctx.asset?.id;
      const moved = assetId ? `ipv4:${assetId}` : null;
      const current = await ctx.store.tx(async () => {
        // FOR UPDATE: a poll that holds the row commits first and this reads
        // its address; a poll that comes later waits, then raises afresh.
        const now = assetId
          ? await ctx.store.sqlGet<{ ipv4: string | null }>(
              "select ipv4 from provider_assets where id = $1 for update",
              [assetId],
            )
          : null;
        if (now?.ipv4 !== ipv4) return false;
        for (const open of await ctx.store.openReasons(ctx.instance.id)) {
          if (open.source_op_id === ctx.op.id || open.source_op_id === moved) {
            await clearAttentionIn(
              ctx.store,
              ctx.instance.id,
              open.id,
              "lifecycle",
            );
          }
        }
        return true;
      });
      if (!current) {
        return {
          kind: "retry",
          reason: "the address moved while the office DNS was written",
        };
      }
      return {
        kind: "done",
        evidence: {
          host: ctx.instance.name,
          wildcard: `*.${ctx.instance.name}`,
          ipv4,
        },
      };
    },
  };
}

// --------------------------------------------------------------- utilities

function evidenceOf(ctx: HandlerContext): Record<string, unknown> {
  try {
    return JSON.parse(ctx.op.evidence) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function runFor(ctx: HandlerContext, deps: HandlerDeps): RunRecord {
  const runId = ctx.instance.run_id;
  if (!runId) throw new Error(`instance ${ctx.instance.id} has no run record`);
  const rec = loadRun(deps.runsDir, runId);
  if (!rec) throw new Error(`no run record ${runId} under ${deps.runsDir}`);
  return rec;
}

function targetFor(rec: RunRecord): SshTarget {
  return {
    host: rec.ipv4,
    user: rec.loginUser,
    identityFile: rec.privateKeyPath,
    knownHostsFile: rec.knownHostsFile,
  };
}

/**
 * An ssh client whose every call is bounded by what is LEFT of the handler's
 * shared budget.
 *
 * A per-child bound is not a bound on a handler that runs several children, so
 * the client is handed a function rather than a number: each call re-reads the
 * remaining budget, and a call with nothing left is refused before it starts
 * rather than killed halfway.
 */
function sshFor(
  ctx: HandlerContext,
  rec: RunRecord,
  deps: HandlerDeps,
  /** The STEP this client belongs to. Every child it runs is audited under this
   * name, so a primitive that issues three commands leaves three records. */
  label: string,
  secrets: string[] = [],
  captureFailure = true,
): SshClient {
  return new SshClient(
    targetFor(rec),
    captureFailure
      ? {
          async run(argv, opts) {
            // Diagnostics can contain key comments or owner names; evidence is operator-only.
            let result;
            try {
              result = await deps.exec.run(argv, opts);
            } catch (err) {
              // No output was returned. Replace stale diagnostics, but keep the
              // original transport exception and its ambiguity classification.
              try {
                ctx.recordFailure?.(failureEvidence(label, null, ""));
              } catch {
                /* Observation only. */
              }
              throw err;
            }
            if (result.code !== 0) {
              // Observation cannot change transport or audit classification.
              try {
                ctx.recordFailure?.(
                  failureEvidence(
                    label,
                    result.code,
                    `${result.stdout}\n${result.stderr}`,
                    secrets,
                  ),
                );
              } catch {
                /* Keep the command's original verdict. */
              }
            }
            return result;
          },
        }
      : deps.exec,
    "yes",
    () => ctx.budget.claim(label),
    (phase, kind) => ctx.audit(label, phase, kind),
  );
}

/**
 * Run fn and take every secret out of the message of what it throws. A failed
 * upload's message quotes the box's output, which can echo what went in on
 * stdin. The error keeps its class, so its classification does not change.
 */
async function withSecretsRedacted<T>(
  secrets: readonly string[],
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof Error) {
      err.message = redactValues(err.message, secrets);
      // A stack read before this point holds the old message.
      if (err.stack) err.stack = redactValues(err.stack, secrets);
    }
    throw err;
  }
}

/**
 * Run one remote step: claim budget, record that it STARTED, act, record the
 * outcome. `fn` gets a signal that aborts when the claimed budget runs out; a
 * call that does its own I/O must pass it on (ssh clients claim their own).
 *
 * The `started` row goes down BEFORE the call is issued, which is the only crash
 * boundary we can actually guarantee: a process that dies mid-call leaves a
 * started event with no outcome, and that is exactly the state a human needs to
 * see. Details are classified - never remote output, never a URL.
 */
async function remote<T>(
  ctx: HandlerContext,
  action: string,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const signal = AbortSignal.timeout(ctx.budget.claim(action));
  await ctx.audit(action, "started");
  let out: T;
  try {
    out = await fn(signal);
  } catch (caught) {
    // Classified by the signal, not the error: each transport rejects an abort
    // in its own way, and an aborted call may still have acted.
    const err = signal.aborted
      ? new RemoteTimeoutError(`${action} exceeded its remote budget`, {
          cause: caught,
        })
      : caught;
    // A call that threw may still have acted, so the audit says ambiguous
    // rather than failed whenever the transport is what gave up.
    try {
      await ctx.audit(action, auditOutcomeOf(err));
    } catch {
      // The original error describes the situation better than this one.
    }
    throw err;
  }
  try {
    await ctx.audit(action, "succeeded");
  } catch (err) {
    try {
      await ctx.audit(action, "ambiguous");
    } catch {
      // The store is the thing that is failing; there is nowhere else to say so.
    }
    // The call HAPPENED. A storage failure here must never come back as a plain
    // failure, or a scheduler would retry a mutation the box already applied.
    throw new ObserverWriteFailed(
      `${action} ran and could not be recorded: ${messageOf(err)}`,
    );
  }
  return out;
}

function privilegeArgvFor(loginUser: string): string[] {
  return loginUser === "root" ? [] : ["sudo", "-n"];
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Read a string out of persisted evidence. Anything that is not a string is
 * treated as absent rather than stringified: evidence is JSON we wrote, and a
 * field of the wrong shape is a bug to notice, not to coerce. */
function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

// ------------------------------------------------------------ wait_for_ssh

/**
 * Wait for the box to authenticate our key, one probe per tick.
 *
 * The crash ordering is the interesting part. The run's known_hosts must be
 * cleared before the first probe, or a pin from a previous life survives into
 * this run. So the removal happens FIRST and the "it was removed" evidence is
 * recorded SECOND: a crash in between repeats a harmless removal, whereas
 * recording first could skip the removal entirely and leave a stale pin that
 * every later connection would trip over.
 */
export function waitForSshHandler(deps: HandlerDeps): Handler {
  return {
    kind: "wait_for_ssh",
    // Read-only: a probe that timed out changed nothing on the box.
    timeoutIsRetryable: true,
    async run(ctx): Promise<HandlerResult> {
      const rec = runFor(ctx, deps);
      const ev = evidenceOf(ctx);
      if (!ev.pinReset) {
        resetHostKeyPin(rec.knownHostsFile);
        return { kind: "progress", evidence: { pinReset: true, probes: 0 } };
      }
      const probes = Number(ev.probes ?? 0);
      const outcome = await remote(ctx, "ssh_probe", () =>
        probeAndPinOnce({
          target: targetFor(rec),
          exec: deps.exec,
          // Holder and attempt in the name: two holders never share a temp path.
          tempKnownHosts: path.join(
            deps.keysDir,
            `${rec.runId}.known_hosts.${ctx.fence.holder.replace(/[^A-Za-z0-9]/g, "")}.${probes}`,
          ),
          timeoutMs: () => ctx.budget.claim("ssh_probe"),
        }),
      );
      if (outcome.kind === "authenticated") {
        if (rec.state === "reinstall_requested") {
          rec.state = "reachable";
          saveRun(deps.runsDir, rec);
        }
        return {
          kind: "done",
          evidence: { pinReset: true, authenticated: true },
        };
      }
      const last = outcome.kind === "rejected" ? "rejected" : outcome.reason;
      if (last !== ev.last) {
        return {
          kind: "progress",
          evidence: { pinReset: true, probes: probes + 1, last },
        };
      }
      return {
        kind: "waiting",
        evidence: { pinReset: true, probes: probes + 1, last },
      };
    },
  };
}

// ------------------------------------------------ wait_for_package_manager

/**
 * The box is not ready when SSH answers: a rebuilt cloud image runs its own apt
 * work on boot and holds the dpkg lock for minutes. One check per tick, using
 * the remote script's `once` mode - the loop mode would sleep inside a tick.
 */
export function waitForPackageManagerHandler(deps: HandlerDeps): Handler {
  return {
    kind: "wait_for_package_manager",
    timeoutIsRetryable: true,
    async run(ctx): Promise<HandlerResult> {
      const rec = runFor(ctx, deps);
      const ev = evidenceOf(ctx);
      const ssh = sshFor(ctx, rec, deps, "package_manager_probe");
      const res = await remote(ctx, "package_manager_probe", () =>
        ssh.pipe(
          [...privilegeArgvFor(rec.loginUser), "bash", "-s", "--", "once"],
          fs.readFileSync(runtimeRepoFile("waitApt"), "utf8"),
        ),
      );
      const out = res.stdout.trim();
      if (out.includes("RESULT: ready")) {
        return { kind: "done", evidence: { ready: true } };
      }
      if (!out.startsWith("RESULT: busy")) {
        return { kind: "retry", reason: `unreadable package-manager probe` };
      }
      // The reason string is the evidence: while it changes, the box is making
      // progress rather than being stuck on one holder.
      return out === ev.busy
        ? { kind: "waiting", evidence: { busy: out } }
        : { kind: "progress", evidence: { busy: out } };
    },
  };
}

// ----------------------------------------------------------- first_contact

/**
 * Rewrite our authorized_keys line to carry an absolute expiry, and prove it
 * took. Nothing else may happen on the box until this succeeds: until the
 * read-back passes, the box holds a key with no ceiling.
 */
export function firstContactHandler(deps: HandlerDeps): Handler {
  return {
    kind: "first_contact",
    async run(ctx): Promise<HandlerResult> {
      const rec = runFor(ctx, deps);
      const expiresAt = ctx.instance.access_window_expires_at;
      if (!expiresAt) {
        // The same refusal the driver makes, one layer earlier: a missing
        // ceiling stops the run at every layer.
        return {
          kind: "fatal",
          reason:
            "the instance has no access-window ceiling; refusing to rewrite an " +
            "authorized_keys line without an absolute expiry instant",
        };
      }
      if (expiresAt - ctx.instance.created_at > ACCESS_WINDOW_MS) {
        return {
          kind: "fatal",
          reason:
            "the instance has a prelaunch access-window ceiling over seven days; " +
            "delete and recreate it before provisioning",
        };
      }
      const ssh = sshFor(ctx, rec, deps, "arm_expiry");
      const contact = await remote(ctx, "arm_expiry", () =>
        rewriteKeyWithExpiry(
          ssh,
          identityFor(rec.loginUser),
          { algorithm: rec.algorithm, blob: rec.blob },
          new Date(expiresAt),
        ),
      );
      rec.expiry = contact.expiry;
      rec.boxClockUtc = contact.boxClockUtc;
      saveRun(deps.runsDir, rec);
      ctx.report(`expiry confirmed on the box: ${contact.expiry}`);
      return {
        kind: "done",
        evidence: { expiry: contact.expiry, boxClockUtc: contact.boxClockUtc },
      };
    },
  };
}

// ---------------------------------------------------- install_customer_key

/**
 * Put the customer's key on the box, then tell the cleanup timer about it.
 *
 * customer-key.ts opens this for every key, whenever the customer saved it, so
 * it may run beside the installer or on a serving office. The fingerprint is
 * written last: it means that the key is on the box AND that the cleanup of our
 * own key checks for it. The invite, the removal of our access and the restart
 * of a closed office all read it.
 */
export function installCustomerKeyHandler(deps: HandlerDeps): Handler {
  return {
    kind: "install_customer_key",
    async run(ctx): Promise<HandlerResult> {
      const raw = ctx.instance.customer_ssh_key;
      // Nothing to install: a row the setup chain opened before the key left
      // it, or a removal of our access that cleared the key first.
      if (!raw) return { kind: "done", evidence: { skipped: true } };
      if ((ctx.instance.access_window_expires_at ?? 0) <= ctx.now) {
        return {
          kind: "fatal",
          reason:
            "the access window closed before the customer's key was on the server",
        };
      }
      const key = validateCustomerSshKey(raw);
      if (!key.ok) {
        return {
          kind: "fatal",
          reason: "the stored customer SSH key is invalid",
        };
      }
      const rec = runFor(ctx, deps);
      const ev = evidenceOf(ctx);
      // Setup is about to restart the box, or it is down. Progress, not
      // waiting: nothing is stuck, and that step has deadlines of its own.
      const restarting = (await ctx.store.operationsFor(ctx.instance.id)).some(
        (op) =>
          op.kind === "restart_for_updates" &&
          ACTIVE_STATUSES.includes(op.status) &&
          (JSON.parse(op.evidence) as { phase?: unknown }).phase ===
            "restarting",
      );
      if (restarting) return { kind: "progress", evidence: ev };
      if (ev.phase !== "on_server") {
        let line: "added" | "existing";
        try {
          line = await remote(ctx, "install_customer_key", () =>
            installCustomerKey(
              sshFor(ctx, rec, deps, "install_customer_key"),
              identityFor(rec.loginUser),
              key,
              rec.blob,
            ),
          );
        } catch (err) {
          ctx.report(`customer key installation failed: ${messageOf(err)}`);
          return {
            kind: "ambiguous",
            reason: "the box did not confirm the customer key",
          };
        }
        return { kind: "progress", evidence: { phase: "on_server", line } };
      }

      const armed = await armCleanup(ctx, deps, rec, key.blob);
      if (!armed.ok) return { kind: "retry", reason: armed.reason };
      const fingerprint = customerKeyFingerprint(key.blob);
      const updated = await ctx.store.casInstance(
        ctx.instance.id,
        ctx.instance.version,
        {
          ssh_login_user: rec.loginUser,
          customer_ssh_key_fingerprint: fingerprint,
        },
      );
      if (!updated)
        return { kind: "retry", reason: "the instance row changed" };
      await ctx.audit("install_customer_ssh_key", "succeeded", fingerprint);
      return { kind: "done", evidence: { installed: true, line: ev.line } };
    },
  };
}

// ---------------------------------------------------------- arm_revocation

/**
 * Arm the box-local backstop at the access ceiling, and read systemd's own
 * answer back. `systemctl enable --now` exiting 0 says the command was
 * accepted, not that a timer is loaded, active, persistent and pointed at OUR
 * instant.
 *
 * Safe to run again on an armed box: install_customer_key does, to give the
 * cleanup the customer's key to look for. It writes no run record.
 */
async function armCleanup(
  ctx: HandlerContext,
  deps: HandlerDeps,
  rec: RunRecord,
  customerBlob: string | null,
): Promise<{ ok: true; timer: TimerEvidence } | { ok: false; reason: string }> {
  const identity = identityFor(rec.loginUser);
  await remote(ctx, "install_cleanup_script", () =>
    installText(
      sshFor(ctx, rec, deps, "install_cleanup_script"),
      identity,
      composeRemoteScript(["authorizedKeys", "cleanup"]),
      CLEANUP_REMOTE_PATH,
      "0755",
    ),
  );
  const units = renderCleanupUnits(
    identity.authorizedKeysPath,
    rec.blob,
    new Date(ctx.instance.access_window_expires_at ?? 0),
    customerBlob,
  );
  const unitSsh = sshFor(ctx, rec, deps, "install_cleanup_units");
  await remote(ctx, "install_cleanup_units", async () => {
    await installText(
      unitSsh,
      identity,
      units.service,
      `/etc/systemd/system/${CLEANUP_UNIT_NAME}.service`,
      "0644",
    );
    await installText(
      unitSsh,
      identity,
      units.timer,
      `/etc/systemd/system/${CLEANUP_UNIT_NAME}.timer`,
      "0644",
    );
  });
  const enable = await remote(ctx, "enable_cleanup_timer", () =>
    sshFor(ctx, rec, deps, "enable_cleanup_timer").script(
      `set -euo pipefail\nsystemctl daemon-reload\nsystemctl enable --now ${CLEANUP_UNIT_NAME}.timer\n`,
    ),
  );
  if (enable.code !== 0) {
    return { ok: false, reason: "arming the cleanup timer failed" };
  }
  const shown = await remote(ctx, "read_cleanup_timer", () =>
    sshFor(ctx, rec, deps, "read_cleanup_timer").script(
      `systemctl show ${CLEANUP_UNIT_NAME}.timer ` +
        `-p UnitFileState -p ActiveState -p Persistent -p NextElapseUSecRealtime ` +
        `-p TimersCalendar\n`,
    ),
  );
  const timer = parseTimerEvidence(shown.stdout);
  if (!timerIsArmed(timer, units.onCalendar)) {
    return {
      ok: false,
      reason:
        `the cleanup timer is not armed for OUR instant (wanted ` +
        `${units.onCalendar}, systemd reports ${timer.onCalendar || "nothing"})`,
    };
  }
  return { ok: true, timer };
}

export function armRevocationHandler(deps: HandlerDeps): Handler {
  return {
    kind: "arm_revocation",
    async run(ctx): Promise<HandlerResult> {
      const rec = runFor(ctx, deps);
      if (!rec.expiry) {
        return {
          kind: "fatal",
          reason:
            "no confirmed expiry on the run; first contact has not passed",
        };
      }
      // Only a key that is on the box already. A later one arms the cleanup
      // again itself (install_customer_key).
      const { customer_ssh_key, customer_ssh_key_fingerprint } = ctx.instance;
      const customer =
        customer_ssh_key && customer_ssh_key_fingerprint
          ? validateCustomerSshKey(customer_ssh_key)
          : null;
      if (customer && !customer.ok) {
        return {
          kind: "fatal",
          reason: "the stored customer SSH key is invalid",
        };
      }
      const armed = await armCleanup(ctx, deps, rec, customer?.blob ?? null);
      if (!armed.ok) return { kind: "retry", reason: armed.reason };
      rec.timerArmed = armed.timer;
      rec.state = "first_contact_done";
      saveRun(deps.runsDir, rec);
      return { kind: "done", evidence: { timer: armed.timer } };
    },
  };
}

// ----------------------------------------------------------- run_installer

/**
 * Drive install.sh through the box wrapper, one tick at a time.
 *
 * The persisted phase decides what may happen, and each phase has exactly one
 * legal act:
 *
 *   staged                 -> allocate a runId and PERSIST IT, without launching
 *   launching              -> tick; if the box has no generation, re-issue the
 *                             launch with the SAME runId. The wrapper refuses to
 *                             reuse a generation directory, so the BOX arbitrates
 *                             whether the launch we were unsure about happened
 *   awaiting_publication   -> tick only. An UNCONFIRMED or LOCKED launch is
 *                             never relaunched, for the same reason an ambiguous
 *                             create is never replayed
 *   running                -> tick
 *
 * Persisting the runId BEFORE the launch is what makes a crash between the
 * remote launch and the result write recoverable: recovery reads a runId, ticks,
 * and can only ever re-issue the same generation.
 */
export function runInstallerHandler(deps: HandlerDeps): Handler {
  return {
    kind: "run_installer",
    async run(ctx): Promise<HandlerResult> {
      const rec = runFor(ctx, deps);
      const ev = evidenceOf(ctx);
      const phase = str(ev.phase);
      const identity = identityFor(rec.loginUser);
      const secrets: string[] = [];
      const ssh = sshFor(ctx, rec, deps, "run_installer", secrets);
      const attempts = (ev.attempts as unknown[]) ?? [];
      const retainedFailure =
        ev.failure === undefined ? {} : { failure: ev.failure };

      if (phase === "") {
        const parsedEndpoint = parseCertificateEndpoint(
          deps.certificateEndpoint,
        );
        if ("reason" in parsedEndpoint) {
          return { kind: "fatal", reason: parsedEndpoint.reason };
        }
        const certificateEndpoint = parsedEndpoint.url;
        // A retry replaces the prior unused identity. The raw token exists only
        // here and in the root-owned file sent on stdin; it is never evidence,
        // an argument, or a log field.
        // The box's mail relay key (task 3be8a01f part 6b) is issued in the
        // same transaction, so a box never gets one without the other, and is
        // kept off every record the same way.
        const { credential, relayKey } = await ctx.store.tx(async () => {
          await revokeCertificateCredentials(ctx.store, ctx.instance.id);
          const credential = await issueCertificateCredential(
            ctx.store,
            ctx.instance.id,
          );
          const relayKey = await issueMailRelayKey(ctx.store, ctx.instance.id);
          return { credential, relayKey };
        });
        secrets.push(credential.token, relayKey);
        await remote(ctx, "stage_certificate_identity", () =>
          withSecretsRedacted(secrets, async () => {
            const made = await ssh.script(
              `${rec.loginUser === "root" ? "" : "sudo -n "}install -d -m 0700 -o root -g root /etc/isomux/renewal\n`,
            );
            if (made.code !== 0)
              throw new Error(
                "could not create the renewal identity directory",
              );
            await installText(
              ssh,
              identity,
              `${JSON.stringify({ endpoint: certificateEndpoint.href, token: credential.token })}\n`,
              "/etc/isomux/renewal/enrollment.json",
              "0600",
            );
            // install.sh's seed_mail_relay moves it into the office's mail
            // settings and deletes it.
            await installText(
              ssh,
              identity,
              `${relayKey}\n`,
              MAIL_RELAY_KEY_REMOTE_PATH,
              "0600",
            );
          }),
        );
        await remote(ctx, "stage_wrapper", () =>
          installFile(
            ssh,
            identity,
            runtimeRepoFile("wrapper"),
            WRAPPER_REMOTE_PATH,
            "0755",
          ),
        );
        // Upload the installer from THIS tree rather than curling it from
        // GitHub: the point of driving it is to test the installer we have.
        await remote(ctx, "stage_installer", () =>
          installText(
            ssh,
            identity,
            fs.readFileSync(
              deps.installerPath ?? runtimeRepoFile("installer"),
              "utf8",
            ),
            "/tmp/isomux-install.sh",
            "0755",
          ),
        );
        return {
          kind: "progress",
          evidence: { phase: "staged", attempts, ...retainedFailure },
        };
      }

      if (phase === "staged") {
        // Persisted before anything is launched. Nothing else happens this tick.
        const runId = `install-${ctx.now}-${attempts.length}`;
        return {
          kind: "progress",
          evidence: { phase: "launching", runId, attempts, ...retainedFailure },
        };
      }

      const runId = str(ev.runId);
      if (!runId) {
        return {
          kind: "retry",
          reason: "no runId recorded for this generation",
        };
      }

      const tick = parseTick(
        (
          await remote(ctx, "installer_tick", () =>
            ssh.script(`${WRAPPER_REMOTE_PATH} tick\n`),
          )
        ).stdout,
      );

      // Does the box's `current` point at OUR generation? Anything else - no
      // generation at all, or one from an earlier attempt that crashed and left
      // `current` behind - means ours has not published.
      const currentRunId = tick.state === "none" ? "" : tick.runId;
      const oursIsCurrent = currentRunId === runId;

      if (!oursIsCurrent) {
        if (phase === "awaiting_publication") {
          // Ruled: an unconfirmed launch is resolved by ticking, never by
          // launching again.
          return { kind: "waiting", evidence: ev };
        }
        if (phase !== "launching") {
          // We believed our generation was running, and the box says otherwise.
          // That is evidence for a human; it is never our success or our crash.
          return {
            kind: "ambiguous",
            reason:
              `the box's current generation is ${currentRunId || "none"}, not ours ` +
              `(${runId}); not treating another run's verdict as ours`,
          };
        }
        const launch = parseLaunch(
          await remote(ctx, "installer_launch", () =>
            ssh.script(
              `${rec.loginUser === "root" ? "" : "sudo -n "}${WRAPPER_REMOTE_PATH} launch "$1" env DOMAIN="$2" OWNER_NAME="$3" bash /tmp/isomux-install.sh\n`,
              [runId, rec.host, deps.ownerName ?? "Owner"],
            ),
          ),
        );
        switch (launch.kind) {
          case "confirmed":
          case "already-exists":
            return {
              kind: "progress",
              evidence: {
                phase: "running",
                runId,
                attempts,
                ...retainedFailure,
              },
            };
          case "unconfirmed":
            return {
              kind: "progress",
              evidence: {
                phase: "awaiting_publication",
                runId,
                attempts,
                launch: launch.reason,
                ...retainedFailure,
              },
            };
          case "failed":
            return { kind: "retry", reason: `launch failed: ${launch.reason}` };
        }
      }

      // Below this line the tick is known to be about OUR generation, which is
      // the precondition for advancing or concluding the operation at all.
      if (tick.state === "running") {
        const marker = diagnosticText(tick.step);
        return marker === ev.step
          ? { kind: "waiting", evidence: { ...ev, phase: "running" } }
          : {
              kind: "progress",
              evidence: { ...ev, phase: "running", step: marker },
            };
      }
      if (tick.state === "finished" && tick.exit === 0) {
        return {
          kind: "done",
          evidence: { ...ev, phase: "finished", exit: 0 },
        };
      }
      // A confirmed crashed or non-zero generation is the ONLY thing that may
      // enter a retry, and the retry re-stages so a FRESH runId is allocated -
      // the old generation's exit and log stay on the box, untouched.
      const verdict =
        tick.state === "crashed"
          ? "crashed"
          : `exit ${tick.state === "finished" ? tick.exit : "?"}`;
      const lastStep = tick.state === "none" ? "" : diagnosticText(tick.step);
      let logTail = "";
      // A failed diagnostic read cannot change the known installer's verdict.
      try {
        if (/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(runId)) {
          const tail = await remote(ctx, "installer_failure_tail", () =>
            ssh.script(
              `${rec.loginUser === "root" ? "" : "sudo -n "}${WRAPPER_REMOTE_PATH} tail "$1"\n`,
              [runId],
            ),
          );
          if (tail.code === 0) logTail = tail.stdout;
        }
      } catch {
        /* Diagnostics must not stop the known failure's retry. */
      }
      return {
        kind: "retry",
        reason: `installer generation ${runId} ${verdict} at step ${lastStep}`,
        evidence: {
          phase: "staged",
          attempts: [...attempts, { runId, verdict, step: lastStep }],
          failure: failureEvidence(
            lastStep,
            tick.state === "finished" ? tick.exit : null,
            logTail,
            secrets,
          ),
        },
      };
    },
  };
}

// ----------------------------------------------------- restart_for_updates

/**
 * Restart a new server once, before the customer gets in, when Ubuntu asks for
 * it: its first boot installs a kernel that only a restart loads.
 *
 * The boot id is the proof and the guard. It is stored before any restart
 * command, and the box itself compares it before it restarts, so a crash, a
 * timeout or a lost answer can repeat the command and never the restart. That
 * is why a timeout here is a plain retry although the step changes the box.
 */
export function restartForUpdatesHandler(deps: HandlerDeps): Handler {
  return {
    kind: "restart_for_updates",
    timeoutIsRetryable: true,
    async run(ctx): Promise<HandlerResult> {
      const rec = runFor(ctx, deps);
      const ev = evidenceOf(ctx);
      const call = (label: string, file: "waitApt" | "restartForUpdates") => {
        const ssh = sshFor(ctx, rec, deps, label);
        return (...args: string[]) =>
          remote(ctx, label, () =>
            ssh.pipe(
              [...privilegeArgvFor(rec.loginUser), "bash", "-s", "--", ...args],
              fs.readFileSync(runtimeRepoFile(file), "utf8"),
            ),
          );
      };
      const probeApt = call("package_manager_probe", "waitApt");
      const read = call("restart_read", "restartForUpdates");
      const restart = call("restart_for_updates", "restartForUpdates");
      // ssh's own failure: the box is down, or it is going down as planned.
      // Never progress: ssh words one outage in several ways, and a box that
      // stays down must reach its deadline.
      const noAnswer = (res: ExecResult): HandlerResult => {
        const auth = classifyAuth(res);
        const last = auth.kind === "inconclusive" ? auth.reason : auth.kind;
        return { kind: "waiting", evidence: { ...ev, last } };
      };
      const unreadable = (res: ExecResult, what: string): HandlerResult => ({
        kind: "retry",
        reason: `unreadable ${what} (exit ${res.code})`,
      });

      const bootId = str(ev.bootId);
      if (str(ev.phase) === "restarting") {
        // Before the package manager: a box on its new boot is done, also while
        // that boot is still at its own package work.
        const res = await read();
        if (res.code === SSH_INTERNAL_EXIT) return noAnswer(res);
        const now = parseRestart(res.stdout);
        if (now.kind !== "needed" && now.kind !== "not-needed")
          return unreadable(res, "restart check");
        if (now.bootId !== bootId)
          return { kind: "done", evidence: { restarted: true } };
      }

      const apt = await probeApt("once");
      if (apt.code === SSH_INTERNAL_EXIT) return noAnswer(apt);
      const busy = apt.stdout.trim();
      if (busy.startsWith("RESULT: busy")) {
        // As in wait_for_package_manager, a new reason is progress. Not after
        // the boot id is stored: from there the step has one deadline.
        return {
          kind: bootId || busy === ev.busy ? "waiting" : "progress",
          evidence: { ...ev, busy },
        };
      }
      if (!busy.startsWith("RESULT: ready"))
        return unreadable(apt, "package-manager probe");

      if (!bootId) {
        const res = await read();
        if (res.code === SSH_INTERNAL_EXIT) return noAnswer(res);
        const now = parseRestart(res.stdout);
        if (now.kind === "not-needed")
          return { kind: "done", evidence: { restarted: false } };
        if (now.kind !== "needed") return unreadable(res, "restart check");
        return {
          kind: "progress",
          evidence: { phase: "restarting", bootId: now.bootId },
        };
      }

      const res = await restart(bootId);
      if (res.code === SSH_INTERNAL_EXIT) return noAnswer(res);
      const answer = parseRestart(res.stdout);
      if (answer.kind === "restarted")
        return { kind: "done", evidence: { restarted: true } };
      if (answer.kind !== "restarting")
        return unreadable(res, "restart command");
      return { kind: "waiting", evidence: ev };
    },
  };
}

// ------------------------------------------------------------ verify_https

export function verifyHttpsHandler(deps: HandlerDeps): Handler {
  return {
    kind: "verify_https",
    timeoutIsRetryable: true,
    async run(ctx): Promise<HandlerResult> {
      const ev = evidenceOf(ctx);
      const asset = ctx.asset;
      const assetIpv4 = asset?.ipv4;
      if (!assetIpv4) {
        return {
          kind: "retry",
          reason:
            "the instance has no IPv4 address to verify wildcard DNS against",
        };
      }
      const child = wildcardProbeHost(ctx.instance.id, ctx.instance.name);
      const wildcardReason = wildcardDnsReasonFor(ctx.instance.name, assetIpv4);
      let answers: DnsAnswers;
      try {
        answers = await remote(ctx, "dns_probe", () =>
          (deps.resolveDns ?? resolveRecords)(child),
        );
      } catch (err) {
        // A resolver failure establishes NOTHING about the record. It is not
        // evidence of absence, and can never advance this readiness gate.
        return {
          kind: "retry",
          reason: `could not read wildcard DNS for ${child}: ${messageOf(err)}`,
        };
      }
      const wildcard = wildcardDnsVerdict(answers, assetIpv4);
      if (!wildcard.ready) {
        await ctx.store.tx(() =>
          raiseAttentionIn(ctx.store, {
            instanceId: ctx.instance.id,
            reasonClass: "operation_condition",
            sourceOpId: ctx.op.id,
            reason: wildcardReason,
            severity: "warning",
            actor: "lifecycle",
          }),
        );
        const evidence = {
          rung: WILDCARD_DNS_RUNG,
          wildcard: wildcard.detail,
          a: answers.a,
          aaaa: answers.aaaa,
        };
        return ev.rung === WILDCARD_DNS_RUNG &&
          ev.wildcard === wildcard.detail &&
          sameWildcardAnswers(ev, answers)
          ? { kind: "waiting", evidence }
          : { kind: "progress", evidence };
      }

      await ctx.store.tx(async () => {
        for (const open of await ctx.store.openReasons(ctx.instance.id)) {
          if (open.source_op_id === ctx.op.id) {
            await clearAttentionIn(
              ctx.store,
              ctx.instance.id,
              open.id,
              "lifecycle",
            );
          }
        }
      });

      const live = await remote(ctx, "liveness_probe", () =>
        deps.probeHttps
          ? deps.probeHttps(ctx.instance.name, assetIpv4)
          : probeLiveness(ctx.instance.name, {}, assetIpv4),
      );
      if (live.rung === "ok") return { kind: "done", evidence: { rung: "ok" } };
      return live.rung === ev.rung
        ? { kind: "waiting", evidence: { rung: live.rung } }
        : {
            kind: "progress",
            evidence: { rung: live.rung, detail: live.detail },
          };
    },
  };
}

// ------------------------------------------------------------- mint_invite

/**
 * Mint an owner invite and hand it over exactly once.
 *
 * WHERE IT GOES IS DECIDED BY THE ROW, not by how this process was wired. A row
 * carrying `via: "dashboard"` was opened by a customer through requests.ts, and
 * its URL goes to the in-memory hold the seam serves - never to the operator's
 * terminal, where it would land in a journal belonging to someone who is not
 * the owner. Any other row is the operator's own interactive mint and keeps
 * slice 1's reporter path with its redacted-transcript contract.
 *
 * Either way the URL reaches exactly one sink: not the evidence, not the audit
 * row, not the JSONL, not an error message. That last one is why this handler
 * does not use the firstLineOf(stdout, stderr) pattern the rest of the driver
 * uses - it would put remote output on an error path.
 */
export function mintInviteHandler(deps: HandlerDeps): Handler {
  return {
    kind: "mint_invite",
    async run(ctx): Promise<HandlerResult> {
      const rec = runFor(ctx, deps);
      const ev = evidenceOf(ctx);
      const phase = str(ev.phase);
      const forDashboard = str(ev.via) === "dashboard";

      // FAIL CLOSED, AND BEFORE THE REMOTE CALL. A customer's invite minted in
      // a process with nowhere to deliver it would have to go somewhere, and
      // every "somewhere" available here is wrong: a terminal, a journal, a
      // row. So nothing is minted at all. Fatal rather than retry: no amount
      // of waiting gives this process a delivery channel.
      if (forDashboard && !deps.deliver) {
        return {
          kind: "fatal",
          reason:
            "this process has no delivery channel for a dashboard-requested " +
            "invite; refusing to mint a credential it cannot hand to its owner",
        };
      }

      // Did we ENTER this invocation with a marker? That, and only that, is
      // recovery: it means some earlier invocation got as far as intending to
      // mint, and a URL may already be in the operator's hands. Setting the
      // marker ourselves below is not evidence of anything - it is what we are
      // about to do.
      const isRecovery = phase === "minting" || ev.minted === true;

      // A URL cannot be un-printed, so the intent is persisted BEFORE the
      // remote seam - through the fence, in this same invocation, so the normal
      // path is one tick and one link. A process killed after the print and
      // before the result is written comes back with the marker and knows to
      // warn.
      if (!isRecovery) {
        const marked = await ctx.store.casOperation(ctx.fence, {
          // THE STAMP IS CARRIED FORWARD. This write replaces the evidence
          // wholesale, and a later attempt re-reads it to decide where the URL
          // goes - so dropping `via` here would make a retried customer mint
          // look like an operator's and print their credential to a terminal.
          evidence: {
            phase: "minting",
            ...(forDashboard ? { via: "dashboard" } : {}),
          },
          evidence_at: ctx.now,
        });
        if (!marked) {
          return {
            kind: "retry",
            reason: "lost the fence before recording the intent to mint",
          };
        }
      }

      const ssh = sshFor(ctx, rec, deps, "mint_invite", [], false);
      const minted = await remote(ctx, "mint_invite", () =>
        ssh.pipe(
          [...privilegeArgvFor(rec.loginUser), "bash", "-s"],
          fs.readFileSync(runtimeRepoFile("mintInvite"), "utf8"),
        ),
      );
      if (minted.code !== 0) {
        return { kind: "retry", reason: "minting the invite failed" };
      }
      const url = minted.stdout.trim();
      if (forDashboard) {
        // The one write of this value anywhere, and it is to memory in this
        // process. The customer's browser collects it through the seam; the
        // hold drops it on collection, on its TTL, and on restart.
        deps.deliver!.hold(ctx.op.id, ctx.instance.id, url);
      } else {
        if (isRecovery || ctx.op.attempt > 0) {
          // A second mint revokes the first unconsumed link, so the operator is
          // told rather than left holding a dead URL that looks fine. Only on
          // the operator path: a customer's page already knows that asking
          // again replaces their link.
          deps.reporter.line(
            "the invite printed earlier is no longer valid; use this one",
          );
        }
        deps.reporter.invite(url);
      }
      return {
        kind: "done",
        // STATUS ONLY. `minted: true` says a link was produced; nothing here
        // says anything about what it was.
        evidence: {
          phase: "minted",
          minted: true,
          mintedAt: ctx.now,
          ...(forDashboard ? { via: "dashboard" } : {}),
        },
      };
    },
  };
}

// ----------------------------------------------------------- revoke_access

/**
 * Remove our key, prove it, destroy our half.
 *
 * There is no fatal arm. A failed revocation is never quietly abandoned: it
 * raises attention and keeps retrying with persisted backoff, because the
 * box-local timer means a failure here costs a broken promise about WHEN, not a
 * broken guarantee. Only a classified public-key rejection concludes it.
 */
export function revokeAccessHandler(deps: HandlerDeps): Handler {
  return {
    kind: "revoke_access",
    async run(ctx): Promise<HandlerResult> {
      const rec = runFor(ctx, deps);
      const identity = identityFor(rec.loginUser);
      const ssh = sshFor(ctx, rec, deps, "revoke_key");
      const customer = ctx.instance.customer_ssh_key
        ? validateCustomerSshKey(ctx.instance.customer_ssh_key)
        : null;
      if (customer && !customer.ok) {
        return {
          kind: "fatal",
          reason: "the stored customer SSH key is invalid",
        };
      }
      let customerObservation:
        "present" | "missing" | "duplicate" | "not-supplied";
      try {
        customerObservation = await remote(ctx, "revoke_key", () =>
          revokeAccess(ssh, identity, rec.blob, customer?.blob),
        );
      } catch (err) {
        // The reason is CLASSIFIED, not the remote error text. Attention
        // reasons and audit rows are durable, and remote output is where key
        // material and invite URLs live - so the detail goes to the operator's
        // live transcript and nowhere that outlives the run.
        ctx.report(`revocation attempt failed: ${messageOf(err)}`);
        return {
          kind: "ambiguous",
          reason: "the box did not confirm our key was removed from disk",
        };
      }
      const proof = await remote(ctx, "prove_removal", () =>
        // Bounded like every other remote call: an unbounded proof could outlive
        // the lease that authorised it.
        proveRemoval(targetFor(rec), deps.exec, () =>
          ctx.budget.claim("prove_removal"),
        ),
      );
      if (!proof.proven) {
        return {
          kind: "ambiguous",
          reason: `REVOCATION NOT PROVEN: ${proof.reason}`,
        };
      }
      destroyPrivateKey({
        privateKeyPath: rec.privateKeyPath,
        publicKeyPath: rec.publicKeyPath,
      } as KeyPair);
      let cleared = await ctx.store.casInstance(
        ctx.instance.id,
        ctx.instance.version,
        { customer_ssh_key: null },
      );
      if (!cleared) {
        const fresh = await ctx.store.getInstance(ctx.instance.id);
        if (fresh) {
          cleared = await ctx.store.casInstance(fresh.id, fresh.version, {
            customer_ssh_key: null,
          });
        }
      }
      if (!cleared) {
        return {
          kind: "ambiguous",
          reason:
            "revocation was proven but the stored customer key was not cleared",
        };
      }
      if (
        customerObservation !== "present" &&
        customerObservation !== "not-supplied"
      ) {
        await raiseAttention(ctx.store, {
          instanceId: ctx.instance.id,
          sourceOpId: "",
          reasonClass: "operation_condition",
          reason: "the customer's SSH key changed before access revocation",
          severity: "warning",
          detail: `operation=${ctx.op.id} customer-key=${customerObservation}`,
        });
        await ctx.store.tx(() =>
          ctx.store.appendAudit({
            actor: "control-plane",
            instance_id: ctx.instance.id,
            action: "observe_customer_ssh_key",
            target: ctx.op.id,
            outcome: customerObservation,
            detail: null,
          }),
        );
      }
      rec.state = "revoked";
      saveRun(deps.runsDir, rec);
      ctx.report(
        "proof: sshd refused the removed key (publickey). Access is gone.",
      );
      return {
        kind: "done",
        evidence: { proven: true, customerKey: customerObservation },
      };
    },
  };
}

// --------------------------------------------------------- create_instance

/**
 * The money operation.
 *
 * Its whole shape is "one call, ever". Any persisted armed or unresolved state
 * means the paid call MAY have happened, and the only legal remote action from
 * there is find - there is no branch in this function that can reach
 * armAndCreate once evidence exists.
 */
export function createInstanceHandler(deps: HandlerDeps): Handler {
  return {
    kind: "create_instance",
    async run(ctx): Promise<HandlerResult> {
      const coordinator = deps.coordinator;
      const build = deps.createRequest;
      if (!coordinator || !build) {
        return {
          kind: "fatal",
          reason: "no create coordinator is wired into this process",
        };
      }
      const ev = evidenceOf(ctx);
      const built = await build(ctx.instance);
      // An operator's later order (order-again.ts) names its own intent. With
      // the evidence lost, the first order's id is the safe one: it is latched.
      const req = { ...built, intentId: str(ev.intentId) || built.intentId };
      const { intentId } = req;
      const intent = await ctx.store.getIntent(intentId);

      // ---- find-only recovery. Reached by every state except "nothing yet".
      if (
        ev.phase === CREATE_ARMED_PHASE ||
        ev.phase === "quarantine" ||
        (intent &&
          (intent.state === "intended" || intent.state === "ambiguous"))
      ) {
        return quarantineFind(ctx, coordinator, intentId, deps);
      }
      if (intent?.state === "created" || ev.phase === "created") {
        const providerId = intent?.provider_id ?? str(ev.providerId);
        if (!providerId) {
          // A created intent with no provider id is a box we paid for and
          // cannot name. Advancing the chain here would certify success on
          // evidence that identifies nothing.
          return {
            kind: "ambiguous",
            reason:
              `intent ${intentId} is recorded as created but carries no provider ` +
              `id; a human has to identify the box before anything else happens`,
          };
        }
        try {
          await adoptAsset(ctx, providerId, intentId);
          persistRunProvider(ctx, deps, providerId);
        } catch (err) {
          return { kind: "ambiguous", reason: messageOf(err) };
        }
        return { kind: "done", evidence: { phase: "created", providerId } };
      }
      if (intent?.state === "rejected" || ev.phase === "rejected") {
        return {
          kind: "fatal",
          reason:
            `the provider rejected the order (${intent?.reason ?? "no reason recorded"}); ` +
            `only an operator can order again (cli.ts order-again)`,
        };
      }

      // ---- the one arm that may spend. Reachable only with nothing persisted.
      try {
        const adoption = { refusal: null as AdoptionRefusal | null };
        const outcome = await coordinator.armAndCreate(
          req,
          ctx.fence,
          async (settled, op) => {
            if (settled.outcome !== "created") {
              // The provider may have no room for the next order either, and
              // an unclear answer can be that too. First in this callback: the
              // gate row is locked before the audit sequence.
              await stopSignupsIn(ctx.store, {
                by: "control-plane",
                reason:
                  `order ${req.intentId} for ${op.instance_id} ` +
                  (settled.outcome === "rejected"
                    ? "was refused"
                    : "got an unclear answer") +
                  `: ${settled.reason}`,
                instanceId: op.instance_id,
              });
            }
            if (settled.outcome === "rejected") {
              // In the settle's transaction: the op is terminal from here, so a
              // crash before the tick's finish would leave no other raise. The
              // finish raises the same reason and dedupes to this row.
              await raiseAttentionIn(ctx.store, {
                instanceId: op.instance_id,
                sourceOpId: op.id,
                reasonClass: "operation_condition",
                reason: operationConditionReason(
                  op.kind,
                  reasonLine(rejectedReason(settled.reason), ctx.instance),
                ),
                severity: "critical",
              });
            }
            if (settled.outcome === "created") {
              adoption.refusal = await adoptAssetIn(
                ctx,
                op.instance_id,
                settled.providerId,
                intentId,
              );
              if (!adoption.refusal) {
                persistRunProvider(ctx, deps, settled.providerId);
              }
            }
          },
        );
        if (adoption.refusal) {
          await persistAdoptionRefusal(ctx, adoption.refusal);
          return { kind: "ambiguous", reason: adoption.refusal.message };
        }
        if (outcome.outcome === "created") return { kind: "done" };
        if (outcome.outcome === "rejected") {
          return { kind: "fatal", reason: rejectedReason(outcome.reason) };
        }
        return {
          kind: "ambiguous",
          reason: `create ambiguous: ${outcome.reason}`,
        };
      } catch (err) {
        if (err instanceof CreateNotSent)
          return {
            kind: "retry",
            reason: `the order was not sent: ${err.message}`,
          };
        // The paid call may have started, or the latch may have refused before
        // it started. Ambiguous preserves the safe backoff. With no armed
        // evidence or intent, a later attempt can re-arm after access heals.
        return {
          kind: "ambiguous",
          reason: `create may have happened: ${messageOf(err)}`,
        };
      }
    },
  };
}

function rejectedReason(reason: string): string {
  return `provider rejected: ${reason}`;
}

/** Bounded quarantine: find, and only find. There is deliberately no path from
 * here back to a create. */
async function quarantineFind(
  ctx: HandlerContext,
  coordinator: CreateCoordinator,
  intentId: string,
  deps: HandlerDeps,
): Promise<HandlerResult> {
  let found;
  try {
    found = await coordinator.resolve(intentId);
  } catch (err) {
    return {
      kind: "ambiguous",
      reason: `find could not establish anything: ${messageOf(err)}`,
    };
  }
  if (found?.confidence === "exact") {
    if (!found.providerId) {
      return {
        kind: "ambiguous",
        reason: `find claimed an exact match with no provider id for ${intentId}`,
      };
    }
    try {
      await adoptAsset(ctx, found.providerId, intentId);
      persistRunProvider(ctx, deps, found.providerId);
    } catch (err) {
      return { kind: "ambiguous", reason: messageOf(err) };
    }
    ctx.report(`adopted ${found.providerId} for intent ${intentId}`);
    return {
      kind: "done",
      evidence: { phase: "adopted", providerId: found.providerId },
    };
  }
  if (found?.confidence === "unproven") {
    return {
      kind: "ambiguous",
      reason:
        `find matched ${found.providerId} but cannot prove it is ours; ` +
        `not adopting on unproven evidence`,
    };
  }
  // Nothing yet. Keep polling; the quarantine's absolute deadline is what
  // eventually raises a human, and it never opens a second intent.
  return { kind: "waiting", evidence: { phase: "quarantine", intentId } };
}

function persistRunProvider(
  ctx: HandlerContext,
  deps: HandlerDeps,
  providerId: string,
): void {
  const runId = ctx.instance.run_id;
  if (!runId) throw new Error(`instance ${ctx.instance.id} has no run id`);
  const rec = loadAnyRun(deps.runsDir, runId);
  if (!rec) throw new Error(`no prepared run ${runId}`);
  if (rec.instanceId && rec.instanceId !== providerId) {
    throw new Error(
      `prepared run ${runId} already names provider ${rec.instanceId}`,
    );
  }
  rec.instanceId = providerId;
  saveRun(deps.runsDir, rec);
}

// --------------------------------------------------------- wait_for_address

export function waitForAddressHandler(deps: HandlerDeps): Handler {
  return {
    kind: "wait_for_address",
    async run(ctx): Promise<HandlerResult> {
      if (!deps.getCreatedAsset) {
        return { kind: "fatal", reason: "no provider address reader is wired" };
      }
      const asset = await ctx.store.assetForInstance(ctx.instance.id);
      if (!asset?.provider_id) {
        return { kind: "waiting", evidence: { phase: "provider_id" } };
      }
      const view = await deps.getCreatedAsset(asset.provider_id);
      if (!view.ipv4) {
        return { kind: "waiting", evidence: { phase: "address" } };
      }
      await ctx.store.tx(async () => {
        const current = await ctx.store.assetForInstance(ctx.instance.id);
        if (!current || current.provider_id !== asset.provider_id) {
          throw new Error(`provider asset moved while its address was read`);
        }
        if (
          current.ipv4 !== view.ipv4 &&
          !(await ctx.store.casAsset(current.id, current.version, {
            ipv4: view.ipv4,
          }))
        ) {
          throw new Error(
            `provider asset moved while its address was recorded`,
          );
        }
        const runId = ctx.instance.run_id;
        const rec = runId ? loadAnyRun(deps.runsDir, runId) : null;
        if (!rec)
          throw new Error(`no prepared run record for ${ctx.instance.id}`);
        saveRun(deps.runsDir, {
          ...rec,
          instanceId: asset.provider_id as string,
          ipv4: view.ipv4 as string,
          state: "reachable",
        });
      });
      return { kind: "done", evidence: { ipv4: view.ipv4 } };
    },
  };
}

async function adoptAsset(
  ctx: HandlerContext,
  providerId: string,
  intentId: string,
): Promise<void> {
  const refusal = await ctx.store.tx(() =>
    adoptAssetIn(ctx, ctx.instance.id, providerId, intentId),
  );
  if (refusal) {
    await persistAdoptionRefusal(ctx, refusal);
    throw new Error(refusal.message);
  }
  return;
}

interface AdoptionRefusal {
  heldInstanceId: string;
  providerId: string;
  instanceId: string;
  intentId: string;
  message: string;
}

async function persistAdoptionRefusal(
  ctx: HandlerContext,
  refusal: AdoptionRefusal,
): Promise<void> {
  await ctx.store.tx(() =>
    raiseAttentionIn(ctx.store, {
      instanceId: refusal.heldInstanceId,
      reasonClass: "operation_condition",
      sourceOpId: "",
      reason: `provider asset ${refusal.providerId} was refused adoption by instance ${refusal.instanceId}; it is already assigned to another instance`,
      severity: "critical",
      actor: "create-instance",
      detail: `intent=${refusal.intentId}; observed=${new Date(ctx.now).toISOString()}`,
    }),
  );
}

/**
 * Idempotent: a retry after a crash finds the row already there. A provider ID
 * held by another instance is a TYPED REFUSAL, not a throw: the create outcome
 * and latch settlement must commit before the caller raises attention in a
 * separate transaction and reports ambiguity.
 */
async function adoptAssetIn(
  ctx: HandlerContext,
  instanceId: string,
  providerId: string,
  intentId: string,
): Promise<AdoptionRefusal | null> {
  if (!providerId) {
    throw new Error(`refusing to adopt an empty provider id for ${intentId}`);
  }
  const held = await ctx.store.assetForProviderId(providerId);
  if (held && held.instance_id !== instanceId) {
    return {
      heldInstanceId: held.instance_id,
      providerId,
      instanceId,
      intentId,
      message:
        `provider asset ${providerId} belongs to ${held.instance_id}; ` +
        `refusing adoption by ${instanceId}`,
    };
  }
  const existing = await ctx.store.assetForInstance(instanceId);
  if (existing?.provider_id === providerId) return null;
  if (existing?.provider_id && existing.provider_id !== providerId) {
    // Two different boxes for one instance is the failure class the whole
    // create path exists to prevent. It is never resolved automatically.
    throw new Error(
      `instance ${instanceId} already holds provider asset ${existing.provider_id}; ` +
        `refusing to replace it with ${providerId}`,
    );
  }
  if (existing) {
    if (
      !(await ctx.store.casAsset(existing.id, existing.version, {
        provider_id: providerId,
        asset_state: "active",
      }))
    ) {
      throw new Error(
        `provider asset ${existing.id} moved while adopting ${providerId}`,
      );
    }
    return null;
  }
  await ctx.store.createAsset({
    id: `asset-${instanceId}`,
    instance_id: instanceId,
    provider: "contabo",
    provider_id: providerId,
    intent_id: intentId,
    asset_state: "active",
    ipv4: null,
    service_ends_at: null,
    host_key_fingerprint: null,
    next_reconcile_at: ctx.now,
  });
  return null;
}

/** The SSH provisioning chain. Provider operations are composed beside it in
 * run-roster.ts, where their credential boundary is visible. */
export function boxHandlers(deps: HandlerDeps): Handler[] {
  return [
    waitForSshHandler(deps),
    waitForPackageManagerHandler(deps),
    firstContactHandler(deps),
    installCustomerKeyHandler(deps),
    armRevocationHandler(deps),
    setDnsHandler(deps),
    repointDnsHandler(deps),
    runInstallerHandler(deps),
    restartForUpdatesHandler(deps),
    verifyHttpsHandler(deps),
    mintInviteHandler(deps),
    revokeAccessHandler(deps),
  ];
}
