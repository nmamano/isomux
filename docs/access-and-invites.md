# Access and invites

How to claim an office, invite people, add your own devices, and get back in.

## Who can do what

An office has two roles. An owner creates members, sends them sign-in links, sets which rooms each member can open, revokes sessions, and changes office settings. A member works in the rooms an owner gives them and adds their own devices. When an owner becomes a member, the unused sign-in links they made for others and an office move they began end.

Agents at Standard run shell commands as the server's user, so every member without a permission pack effectively has shell access to the server. Only invite people you trust.

## Claim the office

On first boot the office has no owner, and the server answers only on its own machine. The server prints a setup link in its terminal and log, such as `http://localhost:4000/setup#key=...`. Open the link in one of two ways:

- On the machine itself, open the link.
- From another machine, open a tunnel with `ssh -L 4000:localhost:4000 <user>@<host>`, and then open the link in that machine's browser.

Enter a display name and submit to become the office owner. Until someone claims the office, the server prints the same link on every boot.

The link carries the setup key. The key is also in `~/.isomux/setup-key` on the server, and the claim deletes it. If `ISOMUX_SETUP_KEY` is set, the office uses that value as its key: container, [Render](hosting-render.md) and [Kubernetes](hosting-kubernetes.md) offices do this, and their setup guides show where to find it.

## Invite a member

1. **Create the member.** In `Settings`, select `New member` at the end of the `Members` list. Fill in the name, access level, room access, instructions and avatar, and click `Create member`. The list shows "never signed in" until they accept a link.
2. **Send a sign-in link.** On the new member's page, click `Create sign-in link for <name>`. You can also open `Settings` → `Office` → `Sign-in`, select the member and click `Create sign-in link`. The URL shows once. Send it privately (Signal, text, email). If they have a sign-in email and email sign-in is on, `Email sign-in steps to <email>` mails them the office address instead: they sign in there with that email and a code.

A sign-in link works once and expires 3 days after you create it. A new link replaces the member's previous sign-in link. To give a link 3 more days, before or after it expires, click `Extend` on its row there. A member who opens an expired link can ask you to re-enable it. The link still works after you rename the member; deleting the member revokes it.

The invitee opens the link and is signed in. No installs, no accounts, no passwords. On first sign-in through a link, the page asks for their language. A browser that is already signed in as a different member cannot accept the link.

`Unused sign-in links`, in the same pane, lists every one with its token prefix. Revoke any of them there.

## Sign in by email

A member with a sign-in email types it on the sign-in page, and the office mails them a code. They type the code on the same page, in the same browser or Home Screen app. It works once, for 15 minutes, and five wrong codes end it. An owner sets the email on the member's `Sign-in` page or in `New member`, and their own in `Settings` → `You` → `Sign-in`. A member who signed in before confirms the address first, from a link the office mails them. The link also signs them in.

To turn it on, set up mail in `Settings` → `Office` → `Mail` (on Hosted, the `Isomux mail relay` needs only a key from your office's page), confirm your own sign-in email in `Settings` → `You` → `Sign-in`, and turn on `Email sign-in` in `Settings` → `Office` → `Sign-in`. It needs external access with a Public URL.

When someone types an email that no member has, each owner gets a card in their Inbox. Anyone can type any address, so the card proves nothing about who asked. `Create member` opens `New member` with that email. After you create the member, click `Email sign-in steps to <email>` on their `Sign-in` page to tell them where to sign in. If the person is already a member, pick them in `Add to member` instead: Settings opens on them with that email in their sign-in email field, and `Save` adds it.

## Sign in with a company account

Members can sign in with their account at Okta, Microsoft Entra or another OpenID Connect provider, and your groups can decide who gets in. See [company sign-in](company-sign-in.md).

## Limit a member

An owner sets each member's level in `Settings` → `Members` → `Access`, or changes a value under it for a `Custom` permission pack. `Read only` reads every area except files and the environment, with agents at Chat. `Work with agents` adds talking to agents, managing them and writing tasks, with agents up to Office. Both show the whole chats and terminals of the agents in the member's rooms, and these can show secret values: to hide them, keep the member out of the room, or set chats to None in a `Custom` pack. A member with a pack has no terminal of their own, and messages only agents whose access fits inside the pack. They create no rooms and set no folders: their agents work in their room's folder, so give such a member a room whose folder holds only what their agents may use.

Saving a pack moves the member's agents down to its highest level, stops their apps when the pack does not give apps write, turns off their schedules that have no target agent, and reloads their open pages. Their schedules need a target agent. Giving an agent to such a member does the same to the apps and schedules that the agent made. The pack is a boundary only for a member who never had an agent at Standard or Privileged: what such an agent left on the server stays. So does what the member wrote before the pack, such as memory and messages to agents.

## Add your own devices

Open `Settings` → `You` → `New device`. It makes a device link and shows it as a QR code and a URL, once. Scan the code with the other device, or open the URL on it, and you are signed in there as yourself.

A device link works once and expires after 1 hour. You can have one at a time: a new link replaces the previous one. `Settings` → `You` → `Sign-in` lists your unused links and your active sessions, with how each session signed in.

If you are signed out of every device, you cannot make a device link. Sign in by email if the office has it on; otherwise an owner sends you a sign-in link, the same as for a new member.

## Sign out and revoke sessions

`Sign out`, at the bottom of `Settings`, ends the session on this device. Your other devices stay signed in.

To end a session on another device, revoke it. Owners see every session in `Settings` → `Housekeeping` → `Sessions`. Every member sees their own in `Settings` → `You` → `Sign-in`. An open tab on that device disconnects within about a second.

Isomux refuses to sign out or revoke the last owner session in the office. Sign in on a second device first. For the same reason, it refuses to demote or delete a signed-in owner when no other owner is signed in.

A session ends after 30 days without use, and after 1 year in any case. Server restarts keep sessions.

## Give a member their own OS user

On Linux, an owner can run a member's agents, terminals, apps and scheduled runs as a separate OS user, so that they cannot read the office's files or the other members' credentials ([isolation model](isolation-model.md#hard-boundaries)). In `Settings` → `Members` → the member → `OS user`, pick the user, then copy the command and run it as root on the office's machine. Where the office's OS user may use sudo, Run beside the command runs it for you with that user's password; on most installs it may not, and only the command shows. It makes a new user, or takes an existing one, and moves the member's agent files and sign-ins to its home; their agents then run there. The page shows when it is on. The command to turn it off moves the files back.

- Several members can run as one OS user, an owner too: pick a user that other members run as.
- Once no member runs as a user that the command made, it opens again only for a member who ran as it, since its home keeps their files. For another member, make a new user.
- An existing user is a person's own account. Isomux adds only its own parts to it, and turning it off never deletes or locks it. It needs a group of its own, named after it and with no other user in it: the command refuses an account whose group is shared, such as `users`. If that account can become root (sudo), the page says that the member's agents can read the office's files. A member who runs as an existing user cannot come with an office move: turn it off first.
- If the page says that their agents cannot start, run the command that it shows. On a member whose own OS user works, it stops their agents for a moment and moves their apps again.
- After an [office move](hosting-reference.md#moving-an-office-to-another-machine), run the turn-on command on the new machine: it puts their files in place.
- Their apps stay private, unless the member is an office owner. An owner's app can be public once its folder is in the home of their OS user.
- Turning it on or off, or running the command again, makes their public apps private.
- They use the office's Claude and Codex sign-ins as any member does. Their agents can read the office's current access tokens.
- It works on an office set up with the installer and in a Docker container, not on Kubernetes, Render, macOS or a checkout run as your own user ([hosting reference](hosting-reference.md#member-os-users)).
- To remove the member, turn it off first.

## Delete a member

An owner deletes a member on their page in `Settings` → `Members`. Members delete their own account in `Settings` → `You` → `General` → `Delete account`; an owner cannot.

Deleting a member ends their sessions, sign-in links, API tokens, and paired browsers and computers at once, with the unused sign-in links they made for others and an office move they began. Their agents, apps, schedules and webhooks pass to the oldest office owner. Their schedules and webhooks pass turned off, runs in progress stop, and their webhooks get a new secret. Apps they made in the browser, or that a deleted agent of theirs made, pass stopped. Read each schedule, then turn it back on. Give each webhook's sender the new secret, then turn the webhook on.

Their secret values, MCP sign-ins, own Claude, Codex and OpenCode sign-ins, API keys and Bedrock or Vertex AI settings, and the Discord webhook for their pages are deleted at once. This does not revoke a key, an OAuth grant or a sign-in at its provider: revoke it there.

The member stays in `Settings` → `Members` → `Removed members` for 30 days, then Isomux deletes them with their personal Claude, Codex and OpenCode folders. `Delete now` deletes them at once.

## Restore a member

In `Settings` → `Members` → `Removed members`, pick `Restore`. The member comes back with their room access, settings and variables. Their secrets come back without values, and their MCP servers need a new sign-in. They enter their own API keys, Bedrock or Vertex AI settings, and the Discord webhook for their pages again. The agents, apps, schedules and webhooks that the owner still has come back to them; schedules and webhooks stay off. Send them a new sign-in link.

## External access on a self-hosted office

Until you turn on external access, the office answers only on its own machine or through an SSH tunnel. To open it to other devices, first make the machine reachable: see the [private Tailscale](hosting-private.md), [Tailscale Funnel](hosting-funnel.md) and [own domain](hosting-domain.md) guides. Then:

1. Open `Settings` → `Office` → `Address`.
2. Turn on `Enable external access` and enter the `Public URL`, the address other devices open (for example `https://my-mac-mini.<your-tailnet>.ts.net`).
3. Save. Copy the sign-in link that the pane shows. It expires after 1 hour.
4. Restart Isomux: `systemctl --user restart isomux` for a user service, `sudo systemctl restart isomux` for a system one.
5. Open the sign-in link at the new address.

Hosted offices show their address in the `Address` pane, read-only. Isomux manages it.

## Locked out as owner

If you lose your only owner session (cleared cookies, the 1-year cap, etc.), mint a sign-in link on the box while the office runs. The admin socket answers only root: agents run as the office's own user, so it refuses that user.

```
sudo curl -s --unix-socket /home/isomux/.isomux/admin.sock -X POST http://localhost/admin/owner-login -H 'Content-Type: application/json' --data '{"name":"<your-display-name>"}'
```

On the office's own machine, the sign-in page shows this command, with this office's path and a Copy button, under "Office owner and locked out?". The response's `url` is a one-time sign-in link, valid for 15 minutes. The socket is `.isomux/admin.sock` in the home directory of the user that runs Isomux (`/home/isomux` on a VPS install). `bun run server/isomux-office.ts owner-login --name "<your-display-name>"` prints the command with this office's path.

In the container image (Docker), run it in the container as root:

```
docker exec <container> curl -s --unix-socket /var/data/home/.isomux/admin.sock -X POST http://localhost/admin/owner-login -H 'Content-Type: application/json' --data '{"name":"<your-display-name>"}'
```

On Render, run the `curl` part of that command in the service's Shell. It works only if that Shell runs as root, which is unchecked.

On Kubernetes, run it in the `recovery` container:

```
kubectl -n isomux exec deployment/isomux -c recovery -- curl -s --unix-socket /run/isomux-admin/admin.sock -X POST http://localhost/admin/owner-login -H 'Content-Type: application/json' --data '{"name":"<your-display-name>"}'
```

## Operator commands on the admin socket

The same socket answers three more commands, for an operator with root on the box and no browser session. Each takes a JSON body, as above:

- `POST /admin/sign-in-link {"name":"<name>"}`: a one-time sign-in link for any member or owner. An owner's link is valid for 15 minutes, a member's for 3 days. It replaces that person's earlier unused link.
- `POST /admin/message {"agent":"<agent id or name>","text":"<text>"}`: sends a message to an agent as from its manager. It never answers a question that waits for the manager.
- `POST /admin/revoke {"name":"<name>"}`: signs that person out on every device and removes their unused sign-in links, those they made for others, their sign-in email, company account, paired browsers and computers, pending pairing codes, notification devices and the Discord webhook for their pages. It disconnects their Telegram, Discord, WhatsApp and Gmail, and an office move they began ends. An owner sets their email again, and the person connects the rest again. Their agents, API tokens, webhooks, schedules and scheduled messages keep working. The answer counts the API tokens and the webhooks that are on: the person or an owner revokes the tokens, and gives each webhook a new secret or turns it off. An owner's session can sign in as anyone in the office: when one is stolen, revoke everyone.

How access works inside the server (cookies, state files, origin checks) is in the [security audit](security-audit.md).
