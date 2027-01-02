---
description: What the Isomux installer does, its parameters, app hostnames, memory needs and limits, and the proxy and domain options of each deployment.
---

# Hosting reference

Choose a complete setup guide on the [hosting page](self-hosted.md). This page covers optional configuration and deployment boundaries.

## What the installer does

Everything below is one script, [`deploy/install.sh`](https://github.com/nmamano/isomux/blob/main/deploy/install.sh).

- Installs bun, build-essential, python3, GitHub CLI, git, Caddy, and Chrome (headless, for page-preview cards); fetches Isomux and builds it.
- Runs Isomux as a systemd service under a dedicated `isomux` user, restarting on failure and on boot.
- Makes new files readable only by the `isomux` account. To share them, for example with a web server, set `UMask=0022` with `sudo systemctl edit isomux`, restart, and keep the files outside `/home/isomux`.
- Sets up the `isomux` account so apps agents build keep running without anyone logged in and start again after a reboot.
- Serves your domain through Caddy with an automatic Let's Encrypt certificate. Caddy keeps a size-bounded request log for 14 days and redacts invite and app sign-in credentials from URLs. Its admin API is turned off, since anything on the box could otherwise reconfigure the proxy without a credential - so apply Caddyfile edits with `systemctl restart caddy`, not `reload`. While the office updates or does not answer, Caddy shows a page that says so. If you edited the Caddyfile, updates do not change it: copy the `handle_errors` blocks from the [domain guide](hosting-domain.md) to get that page.
- Hardens the box: firewall allowing only web traffic and, unless disabled, SSH; key-only SSH auth in the general SSH settings (a `Match` rule for one user or address keeps its own setting); unattended security updates (a standard Ubuntu feature - it patches system packages, never Isomux itself). These updates do not restart Isomux: when a restart is due, the office header and the Updates pane say so, and an owner restarts it from there.
- Checks that the `isomux` account cannot log in as root, and stops the install if the account can. See [root access](#root-access).
- Sets up out-of-memory protection and caps the office's memory below the box's RAM, leaving room for SSH. Boxes under 4 GB are not capped. See [running out of memory](#running-out-of-memory).
- Makes the sandbox that Codex agents run their tools in actually work. On Ubuntu 24.04 that takes one small AppArmor policy file which the sandbox's own package doesn't ship. The installer tries the sandbox first and only acts if it is broken, so a box where it already works is left alone. If the installer still can't get the sandbox working, the install carries on and says so in the output.
- Claims the office owner with the server's setup key before the box is exposed, then mints your invite link.

## Agent process isolation

On Linux, each agent session runs in its own process namespace, so an agent sees only its own processes and cannot read the environment of other agents. A member's OpenCode agents share one namespace. Inside it, sudo, setuid programs and nested sandboxes (such as Chrome's own sandbox or rootless podman) do not work. To turn it off, an office owner clears **Isolate agent processes** in Office Settings. It is off on macOS, and where the host does not let bubblewrap make a namespace, such as Docker's default security profile. On Ubuntu with bubblewrap's AppArmor profile, that profile would block network access for browsers such as Chrome. The installer adds AppArmor rules that keep those browsers out of it. On your own hardware, run `sudo bash deploy/bwrap-apparmor.sh` once from your checkout; until then, it is off. Every process that a session starts stops when the session ends, also a detached one. To keep work running after an agent's session or a schedule run, start it as a transient service with `systemd-run --user --unit=<name> --same-dir --collect -E PATH <command>`: it runs outside the namespace and sees every process of the OS user, as without isolation. This is not a security boundary: an agent can still act as another agent. See the [isolation model](isolation-model.md).

## Process limit

On Linux, Isomux stops an agent session that runs 1,000 processes at once, or about 1,800 threads (more on a server with over 16 cores), so that a runaway command does not freeze the office. The agent's chat says so, and the other agents go on. Work outside the session (`systemd-run --user`, Docker, ssh), apps and terminals are not counted.

## Root access

Agents run as the `isomux` account, so anything that account can do, an agent can do. If that account can log in as root, it can turn off every guardrail Isomux puts in front of it.

The installer checks this itself. It tries to log in as that account at every address SSH answers on, and asks what the account may do with `sudo`. It checks when the account is created and again before it prints the invite link. If it gets in, or cannot tell, the install stops. The check cannot be skipped; fix the box instead.

What the check promises when it passes: the Isomux service account cannot log in as root over SSH on this box, and cannot sudo. There is one deliberate exception - that account can ask root to apply an Isomux release, which is what the update button in the office header runs. It can start nothing else.

The usual cause of a failure is a key file kept on the server that root accepts. The key from your own computer is fine - that file stays on your computer. A key made _on_ the box, for GitHub or a deploy script, is not: anything running there can read it and log in as root with it. When the check fails it names the file and tells you which line to remove.

After fixing it:

```bash
sudo isomux-harden-ssh
```

That command applies the SSH hardening and re-runs the check. A pass is a snapshot of the moment it runs - giving root a new key later reopens the hole - so run the command again whenever root's key list changes.

Each Isomux update re-runs a check of the firewall and the SSH boundary on an installer-managed VPS, and prints a warning when either no longer holds. The same check, on demand, is `sudo isomux-verify-hardening --check`; it changes no settings.

## Parameters

Environment variables for the default direct-host installation, set before running:

| Variable              | Default        | Meaning                                                                  |
| --------------------- | -------------- | ------------------------------------------------------------------------ |
| `ISOMUX_INSTALL_MODE` | `host`         | Set to `container` for the [AWS container installation](hosting-aws.md). |
| `DOMAIN`              | (required)     | Public domain for the office.                                            |
| `ISOMUX_REF`          | latest release | Git branch, tag, or commit to install.                                   |
| `ISOMUX_REPO`         | GitHub         | Git repo to install from (for forks).                                    |
| `SSH_PORT`            | `22`           | SSH port to allow through the firewall; `none` keeps SSH closed.         |
| `DRY_RUN`             | (unset)        | Set to `1` to print what would run instead of running it.                |

## App hostnames

Each app an agent registers can get its own address, like `hello.office.example.com`, open from any device and behind the same sign-in as the office. A fresh install sets up the proxy side, and the wildcard A record ([VPS guide](hosting-vps.md)) points the names at the server. An office installed before this existed gets the proxy side from one re-run of the installer, or from adding the site block to `/etc/caddy/Caddyfile` by hand; an update replaces only a byte-exact older installer rendering that has the block.

The Apps page shows a short link such as `office.example.com/hello`, which opens the app with a chat widget.

Certificates are obtained per app when the app is registered. Two things follow:

- The office answers 404 for every name under its domain that is not a live app, so a subdomain you pointed at this server for something else stops working after updating.
- Deleting an app stops new certificates immediately, but TLS may keep terminating from Caddy's warm cache until its next cold load.

A tailnet office (`*.ts.net`) keeps port links: Tailscale has no wildcard names, so app hostnames can't resolve there.

## How much memory an office needs

| Engine      | Idle agent   | Busy agent |
| ----------- | ------------ | ---------- |
| Claude Code | 195-253 MB   | 314-421 MB |
| Codex       | about 120 MB | 136-158 MB |

Add about 260 MB for the office server and about 1 GB for the operating system.

What the agents run costs more than the agents. A large build can take 3 GB (an Isomux build did), and tests and browsers add up the same way. Several builds at once is the usual way an office runs out of memory: an 8 GB box ran 10 or more agents most of the time, but not several builds at once.

## Running out of memory

A busy office can use up the box's memory. Left to the kernel that ends badly: the machine swaps until nothing responds, SSH included, and on a cloud box only a reboot from the provider's console brings it back.

Isomux handles its half automatically: when memory is almost used up, it ends the largest command of an agent, and the chat says which one and how much it used. The agent goes on, unless the agent itself used the memory; then send a message to continue. A very large build can be ended this way too. The office also marks every process it starts as a better out-of-memory kill candidate than the office server itself. Linux only, no setup, no privileges.

The box-wide half is [earlyoom](https://github.com/rfjakob/earlyoom), which kills one process when under 5% of the memory is left. The order is deliberate: the processes the office starts go first, largest first, then the office server and Caddy, and last of all what keeps the box reachable and usable at all - SSH, Tailscale, DNS, networking. Anything it kills from that last group is set to keep retrying rather than give up, so a burst of kills can't leave DNS or the office switched off for good. The same setup also gives the box a swap file of up to 8 GB if the box has none, smaller only if the disk cannot hold that, and tells the kernel to prefer dropping caches over swapping. On a box with 4 GB of RAM or more, it caps the office's memory at 85% of the RAM less 1 GB, leaving room for SSH. 20% of that cap, at most 1.5 GB, stays for the office server, so agents and their commands cannot use up its memory. The agents of each member with their own OS user get the same limit as the office's agents. The cap reaches a running office without a restart, whether it runs as a system or a user service. At each boot the cap follows the box's RAM. A small root timer re-applies the office's own kill-order stamp within a minute of any office restart - a user-level service cannot hold that setting itself.

The [VPS install](hosting-vps.md) sets all of this up and leaves the tool on the box:

```bash
sudo isomux-oom-protect --dry-run   # print what would change
sudo isomux-oom-protect
```

On your own hardware, the same script runs from your checkout as `sudo bash deploy/oom-protect.sh`, and installs itself at `/usr/local/sbin/isomux-oom-protect`. Either way the run is safe on a live office: nothing but earlyoom is restarted, and swap the box already has is left exactly as it is, even when it is smaller than a fresh install would get - replacing live swap means taking it offline first, which is not something to do to a running box on your behalf. The run prints the commands if you want to do it yourself.

macOS and Windows get neither half - both mechanisms are Linux-specific.

## Slow moments

When the office stops answering for 200 ms or more, its log gets a line that starts with `[event-loop]`. The line names what started in that moment (requests, turns, schedules) and what was still running.

## Your own code changes

If you change the office's code, check it before you restart. In the checkout, `bun build --target=bun server/isomux-office.ts --outdir=/tmp/isomux-check` finds syntax errors, missing files and missing exports. An update replaces your commits and keeps them in a branch; it stops when a changed file is not committed. The Updates page lists your changed files for an owner.

## Locking the office down

When the office is down or under attack, the rescue command on the office's machine checks it, locks it, rolls it back and writes a report for support. It needs no running office, and only `agent` uses a model. On an install made by the installer (a VPS or an AWS container), run it as root: `sudo isomux-rescue <command>`. Otherwise run it as the user that runs Isomux, in the checkout: `bun run rescue <command>`.

- `status` shows the service, the ready check, the lock, the version with your own code changes, free disk, the last backup and the last log lines. When the office is down, it also shows the error that ended its last start. It exits 0 when the office serves, 1 when it is down and 2 when it is locked.
- `lockdown --reason "<why>"` locks the office. It revokes every sign-in, API token, invite, browser extension pairing and computer pairing, ends every agent, and stops schedules, webhooks, apps and messaging bridges. The office then shows only a locked page; updates still install. Add `--stop` to keep the office stopped instead, also after a reboot.
- `unlock` removes the lock and starts the office. Owners then sign in again with the [owner sign-in recovery](access-and-invites.md). An office that [moved](#moving-an-office-to-another-machine) still shows only that it moved.
- `restart` restarts the office and waits until it answers.
- `export [folder]` writes a readable copy of the office's content to a new folder: every conversation, task, ask, memory and file. It removes secret values and leaves out credentials. Without a folder, it picks one and prints it. The office can be up, down or locked. On a container install, the container must run: start a stopped one first (a locked office starts locked).
- `rollback [release]` goes back to the release the last update replaced, or to the release you name, through the updater. It prints the command that goes forward again. A locked office stays locked: the updater refuses a release without locked mode, and does not start an office that `lockdown --stop` stopped. On a checkout, `bun run rescue rollback` prints the steps instead.
- `report [file] [--note "<what you tried>"]` writes an incident report for Isomux support: the status, the last update, the lock history and the last log lines, with secret values removed. Read it before you send it.
- `agent [--cli claude|codex] [folder]` writes an export and a report to a new folder and starts Claude Code or Codex there, to find out with you what is wrong. The agent gives you the commands to run; it sends what it reads to its model provider. As root, it runs as the user `isomux-rescue`, made on first use: install the CLI and sign in as that user (`sudo -iu isomux-rescue`). On a checkout, it runs with the rights of the office's user. Delete the folder when you are done.

A lockdown keeps provider keys and connection tokens, but nothing uses them while locked. If they may have leaked, rotate them at the provider. It also takes the client secret and the refresh tokens of company sign-in out of use. An owner enters the secret again after the unlock: [get back in](company-sign-in.md#get-back-in). A lock and an unlock each add a row to the audit log.

From inside the office, an owner or an agent whose manager is an owner can restart the office, lock it and export its content with the `/isomux-rescue` skill. The restart needs a service that starts the office again by itself, as the installer's does. Only an owner signed in to the office in a browser can download the export, and the file is deleted an hour after it is ready. A lock signs everyone out at once, and the office stops. If its service manager starts it again, it starts locked. Code that runs as the office's user can remove a lock made from inside the office, on every install: for a lock it cannot remove, run `lockdown` on the machine.

Run the command from a login shell on the machine, not from an office terminal or agent shell: stopping the office would end it. The lock holds against members, tokens and agents. On an install that is not run as root, code that already runs as the office's user can remove the lock. In a container, apps start again at boot before the office stops them, so a locked office's apps can run for a few seconds after a reboot.

Restoring a backup from before the lock does not bring the sign-ins back: the first start after a restore ends every sign-in.

## Member OS users

A member with their own OS user ([access and invites](access-and-invites.md#give-a-member-their-own-os-user)) needs root on the office's machine to turn it on.

- **Installer (VPS, Hosted Isomux).** The command is `/usr/local/sbin/isomux-member-user`, which the installer and each update install. On Hosted Isomux, run it over SSH as root.
- **Docker.** The command runs in the container with `docker exec -u 0`. The container makes the member's user again at each start. Each member gets their own copy of the agent programs, about 1 GB, on the data volume. Their apps cannot run, because the container has no user service manager.
- **Not supported:** Kubernetes (the pod never runs as root), Render, macOS, and an office that you run from a checkout as your own user.

`lockdown` stops a member's apps too. `lockdown --stop` on an installer box also stops their user's services and keeps them stopped after a reboot, and `unlock` starts them again. In a container, `--stop` stops the container.

## Moving an office to another machine

An owner moves an office as it is, with its agents and their chats, apps, schedules, files, sign-ins and secrets, in Settings → Housekeeping → Move office. It needs no root or SSH, so it works on Hosted Isomux too.

1. Install Isomux on the new machine, with the same home folder for the office user and the same or a newer release. Both offices must run as the installer's service, which restarts by itself.
2. On the old office, get a move code. It works for one hour.
3. On the new office, paste the code. The new office checks the old one and shows what runs there: agents that work, services agents made, packages installed with sudo, and app files that name the old address. Then it copies the old office while it still runs.
4. Lock the old office. It stops and shows a moving page, and the new office copies what changed since its first copy. Lock after the first copy is done: the old office then stops for a shorter time.
5. Finish. The new office restarts with the copy and shows a report. The old office then shows that it moved.

What belongs to the old address or machine stays: members sign in again, and invites, the browser extension's pairing, paired computers, notification devices, the key of the Hosted mail relay and the SSH keys that log in to the old machine do not move. The report lists what to set up again. The files of members with their own OS user move too; their agents wait until root runs the command for each of them on the new machine, which the report shows. Before the lock, a cancel on either office ends the move. After it, the old office stays locked until someone enters the move code on its moving page.

Folders outside the office user's home that agents, apps or schedules use move too, to the same path. On the new machine, each one must be missing or empty and belong to the office's user. The new office shows the root command that fixes one. To put such a folder on a new disk, mount the disk at the folder's parent, not at the folder: a disk's top folder holds lost+found. Temporary folders, links and folders of other users stay on the old machine.

### Copying an office

A copy gives a new machine the office's work while this office stays open: its members, agents with their chats, apps, schedules and tasks. In Settings → Housekeeping → Move office, get a copy code instead of a move code, and paste it on the new office. The new machine has the same needs as for a move. The old office makes a backup, and the new office copies that.

- **Not copied:** secrets, sign-ins, bots, and what is outside the office's data folder, such as agents' project folders. On the new office, Settings → Finish the copy asks for each one; every member sees their own.
- **Turned off:** schedules, apps, webhooks and company sign-in, so nothing runs in both offices by itself. A public app is private there until an office owner makes it public again.
- **Kept:** the secrets and sign-ins that you entered in the new office before the copy, except OpenCode's.

## Enterprise Contract

A company of more than 10 people that uses Isomux commercially needs an enterprise account at [cloud.isomux.com/enterprise](https://cloud.isomux.com/enterprise). In each of its offices, an owner checks "This office is part of an Enterprise Contract" in Settings -> Office -> Enterprise and pastes the secret from the account page. Until a secret is accepted, agents take no messages and the office adds no members.

The office then asks the account for a seat before it adds a member and frees the seat when it removes one. It sends only a random office id and its member count ([security audit, section 8.12](security-audit.md)). When the account has no free seat, the office refuses the add and says so; IT adds seats on the account page. Nobody is ever locked out once a secret is accepted. An account can go over its seats in two ways: an office adds members while it cannot reach Isomux (it adds them anyway and sends the count at its next hourly check-in), or a secret is pasted in an office that has more members than the account has free seats. IT sees the new count on the account page. When IT makes a new secret, paste it in each office: until then each office refuses new members. Unchecking the box, or pasting the secret of another account, frees the office's seats on the old account. When the office cannot reach Isomux, it tries again at each hourly check-in. When the office lost its secret file, or IT made a new secret, the office cannot free them: IT removes the office on the account page.

## Network bind

`~/.isomux/office-config.json` can set `networkBind` to `"loopback"`, `"all"`, or `"auto"`. `"auto"` binds loopback before the office has an owner or while external access is off, and all interfaces otherwise. Remove the field to use the same runtime default while allowing the installer or updater to select `"loopback"` when it verifies a local proxy. An explicit `"auto"` opts out of that automatic installer change. The loopback listener uses IPv4 `127.0.0.1`; callers that use `localhost` fall back to it on dual-stack hosts.

## What each deployment covers

Two facts set the boundary: whether a proxy sits in front of Isomux, and whether the office has a real domain. Only a real domain gives apps their own web addresses.

Every shape supports [Claude on Amazon Bedrock or Google Vertex AI](llm-providers.md#claude-on-amazon-bedrock-or-google-vertex-ai).
The operator supplies the AWS or Google Cloud credentials, region, and model access; the installer does not configure either cloud.

**Hosted Isomux** in the first two rows is [the paid managed service](https://isomux.com/hosted), where we run the server for you.

## Proxy and real domain

| Shape                               | Reach the office | App addresses                                                        | Firewall                                                                                      | Request log                                                                                                                                 | Isomux does not cover                                                                      |
| ----------------------------------- | ---------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| New Hosted Isomux office            | Its HTTPS domain | One hostname per app                                                 | The installer configures it. Updates verify it and report a warning without changing it.      | Caddy records client address, host, redacted path, status, and time for 14 days.                                                            | Provider controls and traffic that bypasses Caddy.                                         |
| Existing Hosted Isomux office       | Its HTTPS domain | One hostname per app                                                 | The installer owns it. Updates verify it and report a warning without changing it.            | The first update adds the same 14-day Caddy log when the front-door config still matches the installer exactly.                             | Provider controls, traffic that bypasses Caddy, and request history before logging starts. |
| Self-hosted VPS installed by Isomux | Its HTTPS domain | One hostname per app                                                 | The operator owns it. The installer configures it, and updates verify it without changing it. | A current install records the same 14-day Caddy log. An update adds it to an exact older installer rendering; an edited file is left alone. | Provider controls, operator changes, and traffic that bypasses Caddy.                      |
| Hand-provisioned VPS                | Its HTTPS domain | One hostname per app when the operator configured the wildcard proxy | The operator owns and verifies it. Isomux updates do not assume the installer configured it.  | Only what the operator configured. An update changes only a byte-exact installer Caddyfile.                                                 | Firewall setup, proxy maintenance, retention, and traffic that bypasses the proxy.         |

When an active Caddy config forwards to `127.0.0.1:4000`, an install or update records that fact in the office config. After the install or update restarts Isomux, the direct `:4000` address stops answering; the Caddy address keeps working. This also applies to a hand-provisioned VPS. Set `networkBind` to `"all"` in `~/.isomux/office-config.json` before the update to keep the direct port.

The same step sets `trustedProxy` to `"same-host"`, so Isomux rate-limits each client by the address Caddy sends in `X-Forwarded-For`. Behind your own proxy on the same machine, set `"trustedProxy": "same-host"` in `~/.isomux/office-config.json` and restart Isomux. The proxy must send `X-Forwarded-For`. The container images set `"load-balancer"` themselves. On Render it is unchecked whether more than one proxy is in front; if there is, the limits apply per Render proxy, not per client.

Agent, cron-run and app tokens work only from the machine itself. Isomux refuses them on a request that came through a proxy, which it recognizes by an `X-Forwarded-For`, `Forwarded` or `X-Real-IP` header. A proxy or tunnel that sends none of these looks like the machine itself.

## Containers

The container setups also have a proxy and a real domain.

| Shape             | Reach the office                            | App addresses        | Firewall                                                                                                    | Request log                                                                   | Isomux does not cover                                                     |
| ----------------- | ------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| AWS EC2 container | Its HTTPS domain                            | One hostname per app | The installer configures it. Container updates do not verify it.                                            | Caddy keeps the same 14-day log as a VPS install.                             | AWS controls such as the security group, and traffic that bypasses Caddy. |
| Render            | Its HTTPS domain                            | One hostname per app | Isomux does not configure one.                                                                              | No Isomux access log. Render's service logs show office output.               | Render's platform controls, its service logs, and copies of the disk.     |
| Kubernetes (EKS)  | Its HTTPS domain, through the load balancer | One hostname per app | The cluster operator owns it. The manifests add an egress policy that blocks the instance metadata address. | No Isomux access log. The manifests do not turn on load balancer access logs. | The cluster, node settings, the load balancer, and the log pipeline.      |

## Proxy and no real domain

| Shape                                   | Reach the office             | App addresses                              | Firewall                                                             | Request log                                                   | Isomux does not cover                                                |
| --------------------------------------- | ---------------------------- | ------------------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------- |
| Home box with Tailscale Serve or Funnel | Its `*.ts.net` HTTPS address | No separate hostnames; use each app's port | The operator owns it. The installer does not configure or verify it. | No Isomux Caddy access log. Tailscale controls any proxy log. | Tailscale policy, firewall policy, proxy logs, and direct app ports. |

The Isomux installer and updater do not manage this shape, so updates do not change its network bind.

## No proxy and no real domain

| Shape                 | Reach the office        | App addresses                              | Firewall                                                             | Request log               | Isomux does not cover                                         |
| --------------------- | ----------------------- | ------------------------------------------ | -------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------- |
| Home box on a tailnet | `http://name:4000`      | No separate hostnames; use each app's port | The operator owns it. The installer does not configure or verify it. | No front-door access log. | Tailnet access, firewall policy, request logs, and app ports. |
| One local machine     | `http://localhost:4000` | No separate hostnames; use each app's port | The machine owner controls it.                                       | No front-door access log. | Other local processes and any exposure the operator adds.     |

These shapes do not run the system installer or its service-account updater. They get neither its firewall verification nor its Caddy access log, and updates do not change their network bind.
