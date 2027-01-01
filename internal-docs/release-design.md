# Isomux release channel

> Status: designed 2026-07-19; the shell-drivable core is implemented (see
> "Status" at the bottom for what shipped vs. what remains). Slice C1 of
> hosted isomux (task c91af4a4), see `hosted-isomux-design.md`.

## What a release is

A **CalVer git tag on the GitHub repo**: `v2026.7.19` (append `.2` for a
second tag the same day). SemVer would be noise - no library consumers, no
API-compat contract to encode - and CalVer makes a customer box's staleness
readable at a glance. Tags are annotated, and each gets a GitHub Release
with auto-generated notes. A release that needs a hand-written note (a
breaking change, a migration) gets it with `scripts/release.sh --notes-file
<path>`: the file's text goes verbatim above the generated notes, and the
update banner links to that page.

Source installs build the UI on the customer box (`bun run
build:ui`) and pin deps via the committed lockfile
(`bun install --frozen-lockfile`), so a tag plus a pinned Bun version fully
determines the deployment. Bun must be pinned in CI too, or the release
gate tests a different runtime than customer boxes run.

### Container publication

`.github/workflows/container-release.yml` runs on `release: published` in
`nmamano/isomux`. It builds the image from the event's commit natively on one
runner per architecture (`ubuntu-24.04` for linux/amd64, `ubuntu-24.04-arm` for
linux/arm64) through `deploy/container/build.sh`, and runs `smoke.py` and
`compose-check.py` with isolated state on each. Only after both pass does the
publish job push both images and one OCI index of them under
`ghcr.io/nmamano/isomux:RELEASE_TAG`, with `skopeo copy --all
--preserve-digests` (skopeo ships on GitHub's Ubuntu runners), and read the tag
back. The run summary records the source commit
and the index digest. Deploy by digest: Docker and Kubernetes resolve the index
digest to the node's image. Source installation and local image builds remain
available.

In each build job, with no registry credentials, `publish.py layout` runs the
built image's version reader with networking disabled and a read-only
filesystem. Its reported release and commit must match the publication target;
missing or wrong identity, an unreadable result, or a failed probe stops
publication. It then writes that exact image (its configuration and gzip
layers) as the layout artifact the publish job pushes; the publish job
rechecks every blob hash, the platform and the revision label.

A `workflow_dispatch` run is a probe: its images must report their commit and
no release, and the `rehearse` job publishes them the same way into
`ghcr.io/nmamano/isomux` by digest only, with no tag, then pulls the index the
way a Docker office and a node do. Rehearsals leave untagged package versions;
no tag moves. A local `registry:2` is not enough: the first multi-arch release
(v2026.9.28) passed that and failed on GHCR.

The container installer is downloaded from that same release tag, and checks
its bytes against the tag before changing the host. Its Compose/unit/seccomp
assets are embedded with `scripts/embed-deploy-scripts.ts`; do not publish a tag
with stale embeddings. It pulls the tag once, records the registry digest, and
uses that digest for startup and same-release repair. The guide's unpublished
image notice must be removed only after anonymous pull and real installer
acceptance pass. Container acceptance is in
`internal-docs/post-release-verification.md`.

Both stable releases and prereleases publish an exact CalVer tag. The release
script still creates a stable release; marking it as a prerelease immediately
afterward does not change the image rule. No `latest`, stable, or commit alias
is written, so a delayed job or release-status edit cannot move a channel tag.
Draft releases do not publish an image until published. GitHub documents
[`published` for both release types](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#release).

The workflow serializes runs per release tag and never cancels an active run.
A rerun preserves an existing image after it checks its source revision and
platform; it reports the original digest even if a rebuild has different bytes.
Tags published before arm64 support hold one amd64 image; a rerun accepts them
as they are and never rewrites them. A tag this workflow writes must read back
as the index of exactly the two images.
A different revision or a registry error fails the run without an overwrite.
The workflow must be the only writer of release tags. GHCR tags are mutable;
the digest is the immutable deployment identity. A failure after upload is safe
to rerun from Actions. A failed build or image check publishes nothing.

Only the publish job grants `packages: write` (with `contents: read`) to
`GITHUB_TOKEN`.
It needs no personal registry secret and does not edit releases. Cut releases
with the existing authenticated CLI flow: a release created by another Actions
workflow's `GITHUB_TOKEN` does not trigger this workflow. See GitHub's
[container publication guide](https://docs.github.com/en/actions/tutorials/publish-packages/publish-docker-images).

Activation: merge the workflow before cutting the first carrying release.
After its first successful publication, the package owner must set the
`isomux` package visibility to **Public** once. If that package already exists,
grant this repository Actions access before publication. GitHub defaults a new
package to private; repository visibility does not make the package public.
See [GHCR access and visibility](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).
Later cut releases publish automatically. No publication or visibility change
is part of local implementation checks.

**Gates.** CI already runs format, lint, tsc, the full test suite, the
UI build, and the control-plane web app's build/typecheck/lint on every
push to main (`.github/workflows/build.yml`). Tagging
adds two manual conditions:

1. The candidate has been serving Nil's own office (dogfooding is
   the smoke test - it exercises real agents, restarts, and the UI in a way
   no scripted check would).
2. Nil or a delegated agent runs a small `scripts/release.sh` that verifies
   the Build workflow itself is green for the commit (not merely "some
   check"), that the Install smoke and Member rig workflows are green for it
   too (and starts each one the commit has no run of), refuses to reuse an existing tag, tags (annotated),
   and pushes the tag. The script prints the path of a timestamped log and
   tees its complete release and pre-push output there.

**A release does not close main.** GitHub's main is the frozen branch, since
only Isomux Main's pushes move it. Local main stays open.

1. Isomux PM names the candidate X, a commit on local main. The office restarts
   on X and runs it for some hours before a later landing gets a restart. The
   release rigs test X.
2. Tasks land on local main as usual. Nothing after X is pushed before the tag
   exists, site-only changes included.
3. When Nil has signed off every item up to X, X is pushed, also when a newer
   point is signed off.
4. A late fix is only for a fault that the release must not have, or for a
   change that Nil asks for in an item of X. It is made on X, so the new
   candidate is F = X plus the fix. F gets the full CI and is pushed. Then F is
   merged into local main with a merge commit, which gets its own CI. A
   cherry-pick on both sides is not enough: the tag would not be in main's
   history, and `server/version.ts` and the update checker compare a box with
   the tag through that history. While GitHub's main is at X or F, Hosted
   deploys nothing newer.
5. `scripts/release.sh` runs in a worktree at the pushed commit. The commit must
   be the tip of GitHub's main until its Install smoke and Member rig runs
   exist, since both start only from the tip. After the tag, normal pushes go on.

The office runs X plus later landings, never exactly F: only CI,
GitHub's workflows and a rig run on F do. A fix that must stay private until the
release is a late fix, pushed last, directly before the tag.

**Trying `scripts/release.sh` without publishing.** The script pushes a real
tag to whatever `origin` is set, so run it only in a scratch clone whose
`origin` is a local bare repo. `RELEASE_SKIP_CI=1` skips the CI gates and the
GitHub Release, and refuses `--security` and `--notes-file`. To exercise those,
set `RELEASE_GH_REPO=owner/repo` instead and put a stub `gh` first on `PATH`
that records its arguments and answers `gh api .../actions/runs` with green
Build, Install smoke (release set) and Member rig runs, since the CI gates
then run.
`scripts/release-sh.test.ts` builds this sandbox.

**Bun invariant.** A box runs the Bun its release pins. Each version lives in
its own directory, `<dir>/<version>/bun` (`/usr/local/lib/isomux/bun` on a
system box, `$STATUS_DIR/bun` on a user-kind box), and the path the service
runs (`/usr/local/bin/bun`, the `BUN` of `update.conf`) is a hardlink of one of
them. The server writes the Bun path it was started by into each app unit's
PATH and the codex wrapper when that path resolves to the running binary, else
`process.execPath` (server/stable-bun-path.ts), so a symlink works too.
When the target pins another Bun, the updater runs the target's installer with
`ISOMUX_BUN_ONLY=1` before the dependency sync (the exact
`ISOMUX_INSTALL_BUN_MODE_VERSION=1` line is required, and the call is under
`env -i`, as for deps-only). The installer keeps the current Bun as
`<dir>/<its version>/bun` (by hardlink: the running server's file is never
rewritten), downloads the pinned one from Bun's GitHub release, checks it
against the sha256 the installer carries, and switches the path by rename. A
failure at any point leaves the path as it was. A rollback (failed build or
readiness, or a failed dependency sync) points the path back at the old version
before it rebuilds the old code. A successful update keeps the current and the
previous version and removes the rest. An already-on-target box on another Bun
switches and restarts. Container installs need none of this: the image carries
its Bun.

The installer carries the pin itself (`BUN_VERSION`) because deps-only runs
before the checkout, when the target's `package.json` is not on disk.
`deploy/install-bun.test.ts` holds it equal to `package.json`
`"packageManager"` and requires a hash for each Linux build (x64,
x64-baseline, aarch64). To move the pin, change both and add the three lines
from the release's `SHASUMS256.txt` to `bun_sha256`; keep the old lines.
The installer refuses a pin that is not x.y.z before the pin becomes a path:
the service user can write the checkout's `package.json`, and root runs the
Bun at that path.

The first update that carries this ran an older installed updater that only
warned. On a system box with apt, the target's deps-only mode switches Bun on
that update, but that update's rollback runs the old code on the new Bun.
User-kind and no-apt boxes, where the old updater skips deps-only, switch on
the update after. Exercised on a system box 2026-10-23 (task 92184d96): from
v2026.10.17.2 (Bun 1.4.2), an update switched to Bun 1.4.4, a later failed
update that pinned Bun 1.4.2 rolled back to the previous code on Bun 1.4.4,
and a failed first update came back healthy on the old code and Bun 1.4.4.

Cadence: on demand, when hosted boxes need something.

### Browser extension publication

`.github/workflows/extension-release.yml` also runs on `release: published`,
and once a day. It uploads the extension of the latest release to the Chrome
Web Store when its manifest version is newer than the store's. Most releases
do not change the extension, and those runs skip. `scripts/release.sh` does
not change for it. The rules are in `internal-docs/browser-extension.md`
("Chrome Web Store").

## Installer contract

`ISOMUX_REF` is a tag name (the installer also accepts branches/commits for
dev use). When unset, it resolves the default from
`GET api.github.com/repos/nmamano/isomux/releases/latest` (public,
unauthenticated) - no moving `stable` branch to maintain.

A full install restarts the office once more when its last step writes
`networkBind` or `trustedProxy` (`apply_proxy_settings`), because the server
reads both only at boot. Only fresh installs gain from this: existing boxes
already converge through the deps-only write and `scripts/update.sh`'s restart.

## Update path on a customer box

A `scripts/update.sh` committed in the repo (so each release ships updater
fixes), but always **executed as a copy** at a stable installer-owned path:
step 2 replaces the checkout under the script, and shells read scripts
incrementally, so running it in place can splice old and new updater logic
mid-flight. Its config (repo path, service name, state root, backup
destination, Bun path) comes from a root-of-trust file written by the
installer, never from the caller. It accepts only an exact CalVer tag,
resolves it to a commit, and refuses downgrades unless explicitly flagged.

It must run **outside the server process** - it restarts the server, which
would kill any in-server parent. Who runs it depends on the deployment, and
the config's `SERVICE_KIND` reconciles the two shapes:

- **VPS boxes (as installed by `deploy/install.sh`)**: a SYSTEM-level
  `isomux.service` under user `isomux`. The updater runs as root
  (`SERVICE_KIND=system`; git/bun steps drop to the service user, systemctl
  stays root). The operator runs `isomux-update <tag>` over SSH, or the
  owner clicks the in-UI trigger, which needs a narrow escalation since the
  server is unprivileged: a root-owned `isomux-update@.service` template
  unit the `isomux` user may start, granted by a polkit rule scoped to
  exactly that unit pattern and the start verb (polkit, not sudoers:
  sudoers matches arguments with globs where `*` also matches spaces, so a
  tag wildcard would additionally authorize arbitrary extra unit names on
  the same systemctl call). Detached so the restart can't kill its parent.
- **Dev-style boxes** (user-level service, like Nil's): `SERVICE_KIND=user`
  runs everything as the user with `systemctl --user`.

It takes a `flock` so invocations cannot overlap, and writes progress and
result to a status file **outside** `$ISOMUX_HOME`, because rollback may
replace that directory.

**Trust boundary (system deployments).** The service checkout and everything
in it are writable by the unprivileged service user, and agents run shell as
that user - so nothing root executes or installs may come from there.
Tag resolution and the installed-updater refresh go through a root-owned
bare repo (`$STATUS_DIR/trust.git`) that fetches `refs/tags/<target>`
straight from the configured `REPO_URL`: the remote is the only tag
authority (a tag planted in the service checkout is never consulted), the
non-forced tag fetch refuses a moved tag, and the service checkout is then
pinned to the trust-resolved commit hash. The installer sources the initial
updater copy the same way.

The downgrade refusal follows the same rule. The service user can rewrite the
checkout's history (a graft, a `.git/shallow` entry, an orphan commit) or
check out an older release, so an ancestry check there decides nothing on its
own. Root keeps `$STATUS_DIR/installed-release`, the tag of the last
successful update, which the installer writes when it installs a release tag.
Before anything else, the updater refuses a target that is older than that
record unless `--allow-downgrade` is given. A box without a record (one from
before it existed) takes the newest release tag in `trust.git` and records it
on that run. The ancestry check in the checkout still runs after it and can
only add a refusal. One limit remains: a box that was installed from a branch
or a commit and was never updated has no record and no release tag in
`trust.git`, so until its first update only the ancestry check applies.

1. Record the currently checked-out tag.
2. Resolve the target through the trust repo (above) and fetch the objects
   into the service checkout. Record the tag there too
   (`update-ref refs/tags/<tag>` at the trust-resolved commit): a bare
   `git fetch <url> refs/tags/<tag>` only moves `FETCH_HEAD`, and
   `server/version.ts` identifies the running release with
   `git tag --points-at HEAD`, so without it an updated box reports a bare sha
   and the banner keeps offering the release it already runs. Written before
   the already-on-target exit, so re-running the updater with the tag a box is
   on repairs a checkout updated before this existed.

   That missing-tag repair restarts the unchanged checkout so the process reads
   the repaired tag. If its first start fails after the stop succeeds, recovery
   restores the provisional tag first and then tries one guarded start. The
   order makes the new process agree with the checkout. Readiness decides
   whether the office recovered. A failed second start or readiness poll reports
   that the office is down and tells the member to look at the service log and
   run the update again. A readiness failure after a successful first start
   only restores the tag; a retry enters this repair arm again and makes the tag
   and process agree. If the tag cannot be restored, the message names the git
   command that restores it, then says to run the update again.

   The tag does not show that step 2b ever ran: an older updater can move a
   box to the target and record the tag without syncing the target's system
   dependencies. So finalize writes the target commit to
   `$STATUS_DIR/deps-synced`, and the already-on-target exit also needs that
   record. Without it, the run does 2b, restarts and writes the record, also
   when the tag is present. A box with no record syncs once. Like the tag, the
   record is provisional in this arm: a failed restart or readiness poll leaves
   it unwritten, so the retry syncs again. The record works in the installed
   updater, so it has effect from the update after the one that installs it.

   The tag and the record do not show that the office runs: the repair writes
   the tag before its restart, so a kill between the stop and the start leaves
   both. So the already-on-target exit also checks the office. When its unit
   is not active, or it does not answer `/readyz` within the readiness
   timeout, the run takes the restart above. When it answers but
   `installed-release` or the installed updater does not name the target (a
   crash or a failed refresh in finalize), the run writes them with no
   restart. Only an answering office with current records is a true no-op.

   Commits that are in neither the target nor a CalVer release are the
   owner's work, and the checkout would leave them only in git's reflog. So
   after every refusal and before its first change, the updater puts the
   branch `before-update-<7>` at the old commit (`keep_replaced_commits`), and
   stops when it cannot. It never moves a branch that is there. It names the
   branch in its log and its final status, and in `ISOMUX_KEPT_BRANCH` to the
   target's deps mode, which adds it to the office's update notes. An updater
   from before this sets no such variable: then deps mode makes the branch,
   and a failure only warns. A later full installer run does the same before
   its checkout (`keep_replaced_code`) and stops when it cannot. The office
   counts the owner's changes by a narrower rule (`server/own-changes.ts`): a
   commit of the upstream repository is not theirs.
2b. Then, still before the checkout, install the system dependencies the
   target needs by
   running THAT release's `deploy/install.sh` with `ISOMUX_DEPS_ONLY=1`
   (first the needrestart exclusion, so that apt here and later unattended
   upgrades never restart the office's units; then packages, the browser,
   the codex sandbox, the user-manager setup
   agents' apps run on, the installed memory-pressure policy, the release's
   pinned Bun (see the Bun invariant), and on a
   hosted office the certificate renewal helper and its units - not SSH
   mutation, unattended upgrades, or anything that decides the box's identity).
   On an installer-managed VPS it also installs the release's SSH hardening
   tool, which the update runs only as a check. When
   the box already has every listed package and the pinned Caddy, it runs no
   apt: the first later step that installs a package refreshes the lists
   first. It also leaves gh alone when gh is installed from the same key and
   source. Installed packages then upgrade only through unattended upgrades
   or a full installer run, and gh only through a full installer run,
   because unattended upgrades do not take GitHub's apt source. It refreshes and runs a
   hardening verifier on installer-managed VPSes. The installer records the
   firewall rules it opens. During updates it restores only missing recorded
   rules while ufw is active; it never enables ufw or changes its defaults.
   For an existing install with no record, the updater creates a back-fill
   record for the two fixed web rules only when it can see both rules open at
   that moment. The record marks that provenance as a back-fill, and the
   updater never guesses an SSH port. A failure prints a
   warning but does not stop the update. The target installer emits that warning
   on the first carrying release. The newly installed updater retains it in the
   final status file from the following update onward; nothing in the office UI
   reads that root-owned file. The target installer also writes
   `/var/lib/isomux-update-public/outcome.json` atomically with mode 0644. It
   contains only the target tag, a UTC timestamp, fixed outcome messages and
   the action notes among them, and survives the service restart. A note
   about an action, such as a restored firewall rule, is written at once, and
   a later sync for the same target keeps it; a condition is checked again by
   each sync. The restarted office reads it at boot
   (`server/update-checker.ts`) and, when it names the running release and
   has messages, shows them to owners on the update screen and in the Update
   pane. A checkout-only updater
   cannot deliver a dependency a release
   starts requiring: boxes installed before the Node.js step kept a dead
   terminal panel through every update. The release's own installer is the
   single declaration of what it needs, and the bytes come from the
   root-owned trust repo, like the updater refresh.

   **This widens the trust boundary**, and deliberately: the target commit's
   installer now runs as ROOT before the checkout, where previously only the
   updater did. `trust.git` stops the service user from substituting it, but
   nothing attests the release itself - whoever controls `REPO_URL` and its
   release tags already controls the code the box runs, and now also controls
   root code. Two mitigations: the target must carry the exact
   `ISOMUX_INSTALL_DEPS_MODE_VERSION=1` line (a release that merely mentions
   the flag is skipped, so an older installer can never be run as a full
   install on a live box), and it is invoked under `env -i` with a fixed PATH,
   HOME and the mode flag, so the updater's own environment cannot change what
   it does - an inherited `DRY_RUN` would otherwise make a sync report success
   without installing anything.

   The authority itself is not new, only its timing: `finalize` already
   installs the target's `scripts/update.sh` as root, so the next update runs
   target-tag code as root either way. This brings that forward to the current
   update and to before readiness, where a bad release has not yet had to
   prove it boots.

   It runs before the checkout so a failure leaves nothing of isomux's to
   undo, and skips (with a note) on user-kind boxes, boxes without apt, and
   targets whose installer predates the mode. The no-apt skip is a deliberate
   portability choice with a real cost: the update proceeds without the
   target's system requirements, and readiness cannot detect the resulting
   degradation (a dead terminal panel answers `/readyz` perfectly well). The
   alternative is failing closed there and requiring an explicit override.

   Caddy comes from the pinned GitHub release Debian package, for amd64 or
   arm64, checked against that release's SHA512 checksums before apt installs it.
   Bump `CADDY_VERSION` in `deploy/install.sh` with Isomux releases and keep the
   manual domain guide's version in sync. The updater's deps-only pass applies
   the pin; an installed equal or newer version is left alone. Caddy no longer
   receives upgrades from Cloudsmith through apt. Both installer package paths
   remove the old `caddy-stable.list` and its keyring before apt update, because
   a failed repository blocks unrelated package updates. This removal does not
   change Caddy's package, configuration, or service.

   Deps mode restores Caddy's exact active AND enabled state on both the
   success and failure paths, and fails the sync if it cannot: on an
   unverifiable office `install_packages` stops and masks the proxy with no
   `configure_caddy` to follow, and on a verified one apt is free to upgrade
   Caddy and start a proxy the operator had deliberately turned off. A stop
   signal runs the failure path too. The snapshot (with the operator's mask)
   stays in a root-only file until the restore works, so the next sync after
   a kill restores what the killed sync found.

   Deps mode replaces a Caddyfile only when it is byte-exact an older text of
   the installer, so a changed template needs its old text as a migration
   source. The texts are `deploy/caddy/*.caddyfile`. A container update does
   the same through `deploy/container/install-update-support.sh`, which knows
   the older texts by their sha256 and whose failures only warn.

   When deps mode adds access logging to an exact installer-owned Caddyfile,
   it creates or repairs both configured log files for the account declared by
   the Caddy unit before root validation. The Caddyfile transaction does not
   commit on `systemctl restart` alone: it waits briefly for Caddy's port-80
   redirect, which needs neither a certificate nor the isomux upstream. A
   failed check restores the previous Caddyfile and verifies that the restored
   front door serves before the migration can become a warning. If restoration
   does not serve, the dependency sync fails.

   At the end of the target release's dependency-only installer, after it
   restores Caddy, the installer records
   `networkBind: "loopback"` and `trustedProxy: "same-host"`, each only when
   its key is absent, and only when the active Caddy config currently proxies
   to `127.0.0.1:4000`. The write preserves the state file's owner, group and
   mode. A stopped proxy or an explicit value of either key is left alone.

   Installed packages are additive and are NOT undone by a later rollback; a
   failed dependency step can leave host packages partly changed.

   Memory-policy convergence runs after Caddy state restoration. It refreshes
   the target release's installed helper, applies its unit drop-ins and runtime
   settings, and stays non-fatal. It does not create or resize swap, and it
   does not restart Caddy or the office. The script calls `daemon-reload` after
   writing the drop-ins. [`systemctl(1)`](https://www.freedesktop.org/software/systemd/man/latest/systemctl.html#daemon-reload)
   says that this reloads all unit files, and
   [`systemd.service(5)`](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html#Restart=)
   defines `Restart=` at process exit. The update therefore relies on the new
   Caddy restart policy at its next exit, but this effect is unverified on a
   real box because release verification must not touch one.
3. Check out the trust-resolved commit, then `bun install --frozen-lockfile`
   and `bun run build:ui`. On failure, the
   running server process is untouched, but `node_modules` and the
   live-served `ui/dist` may already be dirty: recover by checking out the
   old tag, reinstalling its lockfile, and rebuilding its UI (and report if
   recovery itself fails).
4. Stop the service, wait until inactive. The office is down from here
   until the readiness poll passes, so nothing slow runs in this window.
   A stop that fails rolls back as in step 7.
5. (Removed.) Updaters before 2026-10 tarred the whole state root here,
   with the service stopped. On a large office that took over ten minutes of
   down time per update, and the state root now stays in place.
6. Start the service; poll `GET /readyz` (unauth; answered only once the
   boot migrations have run, since the listener binds after them;
   rate-limited with loopback exempt so the poll cannot manufacture a
   rollback). On a system deployment with a Caddy unit, an inactive Caddy
   qualifies the successful result with a public-front-door warning in both
   output and the durable status file. It does not trigger a rollback:
   the code rollback cannot repair Caddy.
7. On failed readiness, roll back the code: stop and wait inactive (never
   rebuild under a live or crash-looping process), point Bun back at the old
   version, check out the previous tag, reinstall, build, start, report in the
   status file. `git clean` then removes the files a newer build wrote and an
   older `.gitignore` does not name, or the next update would refuse the
   checkout as dirty. The state root stays as the new version left it, but see
   "Small state copy".
8. Finalize: record the previous and the installed release, prune old Bun
   versions, refresh the installed updater, record the dependency sync and
   remove the journal. A crash before the journal goes sends the retry down
   the full path, which writes the records again; the dependency record comes
   last as defense in depth. Every step is guarded: a failure is a warning in
   the final status, never an exit with no status.

**Interrupted updates.** A power cut, a restart of the server or a kill at
any step ends in a working office, and nobody runs the update again (task
16627d00). Before its first change (the Bun switch) the updater installs
`isomux-update-resume.service` and writes `$STATUS_DIR/update-journal`: the
commit and Bun the box ran, the target, the installed release, the start time
and a phase. The phase says what the disk holds, and each one is written only
after the disk was synced for it:

| Phase      | The disk                                                       | The resume                                             |
| ---------- | -------------------------------------------------------------- | ------------------------------------------------------ |
| `deps`     | The old release. Bun, packages and Caddy can have changed.     | Points Bun back.                                       |
| `mixed`    | Can hold parts of two releases, on the way to the target.      | Restores the old release.                              |
| `whole`    | The target, not yet seen answering.                            | Starts it; lands it, or restores the old release.      |
| `landed`   | The target, which answered.                                    | Writes the records.                                    |
| `back`     | Can hold parts of two releases, on the way back.               | Restores the old release.                              |
| `restored` | The old release, not yet seen answering.                       | Starts it.                                             |

The unit runs `$STATUS_DIR/resume-updater --resume`, a copy of the updater
that began the update, at boot and after an update that failed or was killed (the
updater starts the unit itself, and the update unit has `OnFailure=`). It never runs the update again: an update that stops the
machine would then loop at every boot. It is `Type=notify` and ordered before
the office, and sends `READY=1` once the journal and Bun are right. A second
part holds the office off a mixed disk, because systemd starts the office also
when the resume dies: an `ExecCondition` drop-in on the office's unit refuses a
start in `mixed` and `back`. systemd does not repeat a refused start, so each
recovery starts the office itself. A resume that fails (no disk space, no
memory) exits with an error, and systemd runs it again after 30 s, up to every
10 minutes; the status file names the state.

After a hard cut a file can be empty although git's index, or `bun install`,
takes it for whole. The resume therefore drops the index, `node_modules` and
the packages that the update put in Bun's cache. The old release then comes
back from the cache, with no network. A checkout that a person moved to another
commit is left as it is, and its journal goes; a journal that git cannot check
stays. Once the office answers, the target's installer runs
with `ISOMUX_DEPS_RECOVER=1` (`dpkg --configure -a`, a new install of a package
that the cut left half unpacked or without a dependency, and Caddy as the cut sync found it).

An older updater does not sync what it fetches, so the target's updater syncs
the disk when it arms the resume. A hard cut before that can leave the
release's tag empty. The office runs the old release, but the older updater then
refuses every release. A full install repairs it (`drop_torn_git`).

A full install removes the journal before it changes the checkout. `isomux-update <tag>` with a journal in
place takes the old release from it, owns the changes in the checkout, and
rolls back in full on a failure.

Limits:

- An older updater (before this) writes a journal of two lines, with no phase.
  The target's installer arms the resume in its Bun or dependency step, so that
  first update is covered from there on; the resume reads such a journal as
  `back`.
- On a user-kind box an older updater runs no such step. On a system box with no
  apt it runs one only when the target pins another Bun. Without the step, the
  second update is the first one covered.
- An update that a person ran in a shell and that a SIGKILL ends with no restart
  of the server is resumed at the next boot.
- The first container update that carries this is run by an older updater, which
  has no way back. The second one is covered.
- A full install after a cut in the restore of the small state copy (below)
  removes the journal. The office can then start on half a restore, and the next
  update puts the old copy back over what people did since. Their files are in
  the replaced folder.

**Containers.** A container update has the same journal, phases, resume unit and
gate. Before the stop, the updater copies every file that it replaces on the
server (settings, units, its own tools, the release records) to
`$STATUS_DIR/container-previous` and syncs the disk, docker's images included.
`mixed` stands while the new files are put in place, and `whole` after a sync. The
way back puts the copy back and starts the old image, which goes only after
`landed`. A failure in a run takes the same way. A new run is refused while a
journal stands, except in `deps` and `restored`: there the old release is whole
on the disk, so a release with a fix can go in when the old one does not answer.
Without the resume unit no container update starts. `formal/update/Container.tla`
holds the order.

**Stop signals.** A stop of the update unit or a Ctrl-C runs the recovery that
a failure in the same phase runs. The updater then goes on through further stop
signals and always writes its final status. A stop during finalize lets the
update finish. The update unit's `TimeoutStopSec` (600 s) holds the longest
rollback; the installer writes it, and the dependency sync writes it to a box
that has the unit. When the machine shuts down (`systemctl is-system-running`
says `stopping`), the updater undoes nothing and exits: systemd starts no
service then, and the next boot resumes.

The code-only rollback rests on three things: releases keep state readable
by older releases, back to v2026.10.11, a migration copies the files it touches
before it changes them (`server/migrations.ts`), and the daily backup covers the
rest.

**Small state copy.** A release before v2026.10.11 cannot use what a newer one
writes: its task board is `tasks.json`, which the newer one deletes, and
v2026.8.22 to v2026.8.27 do not start with an OpenCode agent in `agents.json`.
So the newer release copies the regular files at the top of the state root to
`<state root>-before-update` at its first boot there, before it writes anything
(`server/state-before-update.ts`), and does not start when it cannot. Only an
office with an `update.conf` that names its state root makes the copy; a
container makes none. The rollback puts the copy back between the stop and the
old code (`restore_small_state`), and keeps what it replaces in
`<state root>-replaced-by-rollback-<time>`. A mark beside the state root covers
the restore, so a run or a resume after a cut finishes it before it starts any
release. The journal says `back` or `mixed` while the mark is there, so the gate
refuses a start on half of it.
Folders stay as they are: old releases read newer logs and app records, and a
sign-in that was renewed must not go back. The updater drops the copy when the
update lands or rolls back, always after the journal, and leaves the three
newest replaced folders when an update lands. A retry after a cut can find an
office that answers, on a release that the journal calls whole, and that started
after the journal's last write. People may have worked on
it, so that release becomes the one to go back to, and the copy goes. A resume
that goes back always puts the copy back: what people did since is in the
replaced folder. The old
release counts only when `office.sqlite` is not there: some old releases answer
on the newer state, with an empty task board. A person who goes back to an old
release by hand after a cut gets the copy too, before that release starts.

**An older installed updater.** An updater from before v2026.10.8 stops the
office, packs the whole state root, and on a failed update unpacks it again. It
runs the target's deps-only mode before that stop, so the target's installer
takes the update over there (`hand_over_old_updater`): it installs the target's
updater from `trust.git`, and restarts the update unit (started by the button)
or ends the old run and starts the unit (a terminal). The office stays up. If
the hand-over fails, the old run stops too, with the office on its old version.
With `--allow-downgrade` it only installs the updater, and the person runs the
command again. It does not reach v2026.7.23 (its updater runs no installer), a
box without apt, or a user-kind install. An updater from v2026.10.8 to
v2026.10.10 has the short stop but does not put the small state copy back.

**Role of the daily backups** (`~/isomux-backups`, 7-day retention): the
only full copy of the state. They are up to 24h stale and date-only-named.

**Progress.** The lock holder writes `progress.json` at every phase: a
random attempt id, the phase name, the result, its own pid, start ticks
and boot id, the target tag, and epoch-second times (the start, each phase's
start, and the end once finished). A failed record also carries the
updater's message, the same one status.json keeps, with URL userinfo removed,
control characters stripped and cut to 1000 bytes (`public_message`): every
session of the office gets it, so that cleanup is the boundary. The owner
sees it on the failed update screen, with a copy button, and in the attempt's
audit entry. A container updater writes it to
`/run/isomux-update`, which the office container mounts read only; another
system-kind updater to `/var/lib/isomux-update-public` (root-owned, readable
by the office service); a user-kind one to `STATUS_DIR`. The office server
polls it (`server/update-progress.ts`), turns a running record whose process
is gone into a failure (in a container only a new boot id proves that: the
host pid is in another pid namespace), and puts attempt, phase, result and
start (plus the target, a failure's message, `restartSafe` and `cut`) on `update_status`. `cut` is a running record whose process is gone, or a failed one with `"unfinished":true`: the journal is still there, so the next run accepts changed files. Without it, an office with changed files that are not committed dims "Update now". After an accepted launch the server reports
"requested" until the file names a new attempt. Every open tab follows that
to a full-screen update screen with the elapsed time (`ui/update-watch.ts`).
An older container updater writes the file where the container cannot
see it: the office's tabs show "requested" until the restart,
and the version they come back to decides done or failed.

A running record says `"restartSafe":true` while a restart of the server ends in
a working office: before the journal is there, and from then on when the resume
unit is installed (`restart_safe`). A git update goes on without that unit, with
a warning, and then has no mark. From 10 minutes on, the update screen and the
page below say when the update started and, in place of "You do not need to
restart the server.", when to restart it: 30 minutes after the start, where they
also say that the update takes longer than usual. From then on they offer the
restart with no time (`shared/update-steps.ts`). Without the mark, as from an
older updater, or without a start time, that line stays. The resume after a
restart writes a new start, so the count begins again.

While nothing answers on the office's port, Caddy shows a page
(`handle_errors` in `deploy/caddy/*.caddyfile`) to a browser that asks for
one, with the status 502; every other request gets the bare 502. The page is
a Go template that Caddy fills in for each request, so it works with the
office process gone. `scripts/office-down-page.ts` generates it as
`deploy/office-down.html` from the catalogs, with the update screen's own
texts, and it goes to `/usr/local/lib/isomux/office-down.html`. It reads the
two public `progress.json` files and `/proc`: a running record whose process
lives shows the step and the time, anything else shows that the office does
not answer and what an owner can do. Where `/proc` hides the process, the
record counts for 30 minutes. Anyone can open the page and Caddy's templates
escape nothing, so it prints no value of a record or a request, only seconds
that it computed itself and the start of the update as a whole number: the
script writes the times in the visitor's time zone. With no script the page
names no time. An app's address says nothing about the office. An
update installs the page only when its updater writes a record: with none, the
page would advise a restart in the middle of that update.

The server writes one `office.update` audit entry (actor `updater`) per
finished attempt with times: target, result, start, end and each phase's
seconds. A rollback enters no phase of its own, so its time counts in the
phase that failed (a failed rollback then enters `recovery-failed`). Whichever server first sees the finished record writes it (the old
one for a failure before the stop, the new one after the restart); the
attempt id in the entry's targets keeps it to one. A stuck update shows as an
`office.triggerUpdate` with no `office.update` after it.

## Update trigger: three options

The tension: a restart kills every in-flight agent turn. Queued and
scheduled messages survive, sessions resume - so the harm is interruption
and lost partial work, not data loss. The customer is best placed to judge
whether an interruption right now is acceptable.

**A. Operator-pushed.** Control plane rolls out to the fleet on our
schedule. Uniform fleet, security fixes land fast; but we restart into a
customer's running agents blind, and every rollout is our pager.

**B. Customer-clicked.** The isomux UI shows an "update available" banner;
the customer clicks when it suits them. Zero surprise, lowest ops load.
Cost: the fleet fragments across versions and stragglers linger.

**C. Automatic with maintenance window.** The box self-updates at a quiet
hour if no agent has run a turn recently. No clicks, but "quiet hour" is
shaky in an office with cronjobs and scheduled self-messages that
legitimately run at 4am, and it's the most machinery.

**Recommendation: B, with an operator override for security fixes.** The
server already tracks which agents are mid-turn, so the button can say
"update now (2 agents busy)" or offer "apply when idle". All three options
call the same `update.sh`; A and C are policy layers that can be added
later without redesign. For the initial influencer-comped fleet, B is also
the honest match for our support capacity.

## Status

Shipped (the shell-drivable slice):

- Version identity, derived from git so nothing can drift from the tag:
  `server/version.ts` (exact tag / describe / commit) and authenticated
  `GET /api/version`.
- Unauth `GET /readyz` with the per-IP limiter (`server/ready-limiter.ts`),
  loopback exempt.
- `scripts/release.sh` (CI-green gate via check-runs, the install-smoke and member-rig gates, tag pushed with --no-verify since that gate already covers the tagged commit, tag-reuse refusal,
  annotated CalVer tag, push, GitHub Release with an optional hand-written
  note from `--notes-file`) and `scripts/update.sh`
  (everything above; no state snapshot since 2026-10).
  Failure paths are exercised in `scripts/update-sh*.test.ts` /
  `scripts/release-sh.test.ts` against sandboxed fixtures.
- Installer integration: `deploy/install.sh` writes
  `/etc/isomux/update.conf`, installs `isomux-update`, installs the bun
  `package.json` `"packageManager"` pins in the side-by-side layout of the Bun
  invariant (CI pins the same via setup-bun's `bun-version-file`), and defaults `ISOMUX_REF` to the latest GitHub
  release. The `main` fallback is bootstrap-only: the official repo falls
  back solely on a genuine no-releases 404 and fails closed on
  transport/parse errors (a GitHub hiccup must not silently install
  un-gated main); forks stay lenient.
- The release-aware update surface (recommendation B). One checker,
  `server/update-checker.ts`, with two modes keyed on the presence of
  `/etc/isomux/update.conf`: absent (source checkouts) gives full context
  across both dimensions - the running tag/commit, the latest release and
  whether it's newer, and main's commit lead - staying quiet when the box
  is ahead of main (copy matrix in `shared/update-notice.test.ts`); present
  (updater-managed boxes) compares the running
  release (`server/version.ts`) against the repo's latest GitHub release
  (owner/repo from the conf's `REPO_URL`), staying quiet while no release
  exists (`releases/latest` 404). The banner and modal follow the mode
  ("new release" instead of commit drift), and owners get the trigger:
  `GET`/`POST /api/office/update` (owner-only, `office:admin`) with a
  busy-agent confirm step, launching the installed updater DETACHED -
  `systemctl start --no-block isomux-update@<tag>.service` on system boxes
  (root-owned template unit + polkit rule, written by the installer as
  described above), `systemd-run --user` running `UPDATER_PATH` on
  user-kind boxes, a clean "not updater-managed" refusal without a conf.
- Image deployments without a host updater (Render, Kubernetes, other
  container hosts; task a80d8bbb). With no `update.conf` and no Git checkout,
  the identity comes from `version-info.json` or, on a Render build, from
  `RENDER_GIT_COMMIT`, and the checker runs release mode against upstream
  `nmamano/isomux` (never a fork channel). A release-tagged image compares
  tags. An untagged image (Render builds a main commit) asks the compare API
  for `<latest tag>...<running sha>`: behind shows the notice; identical,
  ahead, diverged and 404 publish quiet; a failed call keeps the prior status.
  A security release gets its own compare. The status carries
  `apply: {kind: "host"} | {kind: "image", guide}`: with the image action the
  pane has no Update now and links the platform guide (a Homebrew keg, then
  `KUBERNETES_SERVICE_HOST`, then `RENDER`, else the container reference).
- Homebrew on macOS (task 7438350b). The tap is the public repo
  `isomux/homebrew-isomux` (`brew install isomux/isomux/isomux`). Its formula
  builds the release's GitHub source tarball with the bun version the release
  pins, writes `version-info.json` like a container build, and runs the office
  as a `brew services` launchd agent; its launcher takes `PATH` from the
  user's login shell. A keg reports `source: "image"`: `git()` in
  `server/version.ts` sets `GIT_CEILING_DIRECTORIES` to the parent of the
  install root, because on Apple silicon the Cellar sits inside Homebrew's own
  checkout (`/opt/homebrew`) and git would otherwise report Homebrew's commit.
  `pickCheckerMode` picks the `homebrew` guide when the real path of the
  install root contains `/Cellar/isomux/`; the pane names
  `brew upgrade isomux`, then `brew services restart isomux`.
  `scripts/release.sh` does not touch the tap. The tap's bump workflow runs
  every hour: when a newer release exists it rewrites the formula, installs it
  from source on Apple silicon and Intel runners, starts it as a service, and
  checks the agent CLIs in the keg, the reported tag, the `homebrew` guide and
  that the keg's file list does not change. It commits to the tap's main only
  when both runners pass. A failed run leaves the formula on the last good
  release and shows as a failed run in the tap's Actions tab. GitHub emails a
  failed scheduled run to the account that last changed the workflow's
  schedule (nmamano), which is how a release that does not reach the tap
  gets noticed. GitHub turns off a public repo's schedule after 60 days with
  no repository activity; after a release pause that long, turn the bump
  workflow back on in the tap's Actions tab (checked 2026-10-21).
  While the formula is still on the tap's first release (v2026.10.17.2, which
  predates Homebrew support), the bump skips a newer release whose
  `server/update-checker.ts` lacks the Cellar rule; once the formula moves
  past that tag the rule never runs again.
- Security-release designation and sticky detection data. `scripts/release.sh
  --security` writes the exact machine-readable marker into the GitHub Release
  body. Release-mode checks preserve `releases/latest` as the banner target and
  scan published, stable CalVer release history to a complete short page. They
  expose the newest marked release after the running tag on the update-status
  wire. The header notice, the Updates page and the office-update ask card say
  that it is a security update; the updater does not consume the field. A
  malformed or incomplete scan publishes nothing. The scan uses 2 GitHub calls
  normally and 3 once history reaches 100 releases. It refuses after 21 in one
  check. The hourly check and the Refresh button (`POST
  /api/office/update/check`) share one gate, `server/release-check.ts`, which
  keeps manual checks to 30 calls an hour, so both stay below the anonymous
  60/hour budget. At 2,000 releases it keeps
  the prior whole update status every cycle until the mechanism changes; it
  never converts an incomplete scan into a null security floor. Option C
  remains deferred.

Remaining:

- First real release: run `scripts/release.sh` once, then flip the
  installer expectation that `releases/latest` 404s.

- ~~`internal-docs/backup-restore.md` (referenced by `backup.ts`) still does
  not exist; the daily-backup restore procedure is undocumented.~~ Written
  2026-07-31, exercised 2026-08-01. The updater does not depend on it, but
  operators do; the runbook also covers deleting the `pre-update-*`
  snapshots older updaters left. Both restore shapes
  were run end to end on the test box against v2026.7.23 - in place, and
  onto a provider-rebuilt blank Ubuntu 24.04 (fresh `deploy/install.sh`,
  then the backup over it): users, rooms, agents, tasks, memory, chat
  history and sign-in all came back, no code changes needed. Current daily
  archives omit persisted credentials; a restore drill must now verify
  app-token re-minting.
  One gap the
  drill exposed is a policy call, not a bug: the daily tarballs only ever
  exist on the box they protect, so "the VPS died" also loses the backups
  unless someone copies them off.
- The v2026.7.23 bridge needs two updater invocations. Its installed updater
  predates target dependency sync: the first invocation installs the current
  code and refreshes the stable updater copy, but cannot install new system
  dependencies. It also leaves the target tag absent from the service
  checkout. Re-run the same target once. The current updater recognizes that
  untagged, already-on-target shape, runs the target release's narrow
  deps-only installer, records the tag, and restarts so the app user-manager
  drop-in takes effect. A box that has the tag but no dependency record (step
  2) takes the same path. A tagged invocation with the record, an answering
  office and current records remains a true no-op.
  Existing app hostnames are separate: the updater deliberately never rewrites
  Caddy because the operator must add wildcard DNS and opt into that migration;
  follow `docs/self-hosted.md`.
- The in-UI trigger's busy-agent confirm has never been exercised with an
  agent genuinely mid-turn: the count comes from live agent state, and the
  test box has no model credentials, so it is always 0 there.
