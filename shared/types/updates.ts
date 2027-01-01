// Updates: a release check and a running update.
// Imported through shared/types.ts.

// Update-available status feeding the header banner (server/update-checker.ts).
// Mode is decided by the box shape: "commit" on source checkouts (what HEAD
// runs vs. the repo's latest release and the GitHub main tip - the notice
// gives full context across both dimensions so pulling is an informed choice),
// "release" on updater-managed boxes with an /etc/isomux/update.conf (running
// release vs. the repo's latest GitHub release - the banner means "a new
// release exists", applied via the owner-only update trigger), and on
// container images with no update.conf (applied with the platform's own
// deployment; see `apply`). See
// internal-docs/release-design.md. Commit-mode copy is composed from this
// shape in shared/update-notice.ts.
export type UpdateStatusWire =
  | {
      mode: "commit";
      // False = quiet: fully current, ahead of main (local-only commits), or
      // diverged. Ahead-of-main quiet is absolute, even with a newer release
      // out.
      updateAvailable: boolean;
      // A file the office process has mapped (a system library, Bun) was
      // replaced on disk: the office runs the old copy until it restarts
      // (server/restart-due.ts). Absent: false.
      restartDue?: boolean;
      // Hosted only: Ubuntu asks for a restart of the whole server
      // (readServerRestartDue). Present only while it is due.
      serverRestartDue?: true;
      // The owner's own changes to the code (server/own-changes.ts). Absent:
      // none, or not known.
      ownChanges?: OwnChanges;
      // When the last completed release check ended, epoch ms. Absent: none
      // completed since the office started.
      checkedAt?: number;
      // This office runs no release checks (no GitHub repository to ask, or no
      // commit to compare).
      checksOff?: true;
      // What this box runs: the exact CalVer tag when HEAD is at one, else
      // null with the full HEAD sha as the display identity.
      current: { release: string | null; sha: string };
      // The repo's latest GitHub release; null when none exist yet.
      latest: { tag: string; url: string | null } | null;
      // This box vs. `latest`: "current" (on it), "behind" (latest is newer),
      // "ahead" (past it), "unknown" (no CalVer release reachable from HEAD).
      // Meaningless while `latest` is null.
      releaseStanding: "current" | "behind" | "ahead" | "unknown";
      // Commits the GitHub main tip has beyond this box's reference point:
      // the newest of {HEAD's tag, latest release} when HEAD is tagged, else
      // HEAD itself. 0 while quiet.
      mainAhead: number;
    }
  | {
      mode: "release";
      updateAvailable: boolean;
      // As in commit mode.
      restartDue?: boolean;
      serverRestartDue?: true;
      ownChanges?: OwnChanges;
      checkedAt?: number;
      checksOff?: true;
      // What this box runs: the exact release tag when pinned to one, else
      // null with `version` (git describe) as the display fallback. `base`:
      // the newest release under the running commit when it is not at one.
      current: {
        release: string | null;
        version: string | null;
        base?: string;
      };
      // The repo's latest release; null when none exist yet (pre-first-release
      // boxes stay quiet).
      latest: {
        tag: string;
        publishedAt: string | null;
        url: string | null;
      } | null;
      // Newest marked security release after the running tag. This remains set
      // when a later ordinary release is newest, because that release contains
      // the fix too. Null means the complete release scan found none. The UI
      // reads it through securityUpdateDue (shared/update-notice.ts).
      securityUpdate: {
        tag: string;
        publishedAt: string | null;
        url: string | null;
      } | null;
      // How the owner applies a release. "host": the installed host updater
      // (update.conf present; the pane offers Update now). "image": a container
      // with no host updater (Render, Kubernetes, other hosts); the owner
      // deploys the new release with the platform, and `guide` picks the
      // platform guide the pane links.
      apply: UpdateApply;
      // The running or last update on an updater-managed box, from the
      // updater's progress file (server/update-progress.ts). Absent or null:
      // no record. "requested": the launch was accepted and the updater has
      // not published its first phase yet.
      progress?: UpdateProgressWire | null;
      // What the installer reported about the update that brought this
      // version up (server/update-checker.ts readUpdateOutcome). Present only
      // with messages and only for the running release.
      outcome?: UpdateOutcomeWire;
    };

// Changes to the office's code that come from no release and not from the
// repository it was installed from.
export interface OwnChanges {
  commits: number;
  // Changed files that are not committed, untracked ones included. An update
  // stops on them.
  files: number;
  // The release that the own commits sit directly on; null when upstream
  // commits are in between.
  release: string | null;
  // The branch in which an update keeps the commits (scripts/update.sh); null
  // with no own commits, and with open files, whose commit gives it another
  // name.
  branch: string | null;
}

// The files of the own changes, as GET /api/office/update lists them for an
// owner: not committed ones first, each group by name, a file in both once.
export interface OwnFiles {
  files: { path: string; open: boolean }[];
  // How many more there are.
  more: number;
}

export interface UpdateOutcomeWire {
  target: string;
  // UTC timestamp the installer wrote.
  at: string;
  // English sentences from the installer, shown as written.
  messages: string[];
}

export interface UpdateProgressWire {
  attempt: string | null;
  // A phase name from scripts/update.sh; null while requested.
  phase: string | null;
  result: "requested" | "running" | "ok" | "failed";
  // When the updater started this attempt, epoch ms. Null or absent while
  // requested, and for a record from an older updater.
  started?: number | null;
  // A running attempt only: the updater says that a restart of the server ends
  // in a working office now. Absent: not known, as from an older updater.
  restartSafe?: boolean;
  // The attempt ended and left the checkout in the middle of an update. The
  // next run finishes it, so changed files do not stop that one.
  cut?: true;
  // The release tag the attempt goes to. Null or absent while requested and
  // for a record from an older updater.
  target?: string | null;
  // A failed attempt only: the updater's own message. Every session gets
  // this event, so the updater's sanitize and redaction is the boundary.
  message?: string | null;
}

export type UpdateApply =
  | { kind: "host" }
  | {
      kind: "image";
      guide: "kubernetes" | "render" | "container" | "homebrew";
    };
