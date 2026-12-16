# Member sign-in by email - design

Status: Nil, 2026-11-28: "Email link, owners too", with two additions (email at member creation, so no sign-in link is needed; unknown emails notify the owner) and a question on how an office sends mail. Those are answered below; no code before he confirms. Reviewed by Isomux Reviewer 1.

## Goal

A member who is signed out on a device signs in there without a person sending them a link. The member types their email on the sign-in wall. The office mails a one-time code to that address. The member types the code on the device that asked and gets a session, the same as from an invite link.

Self-hosted offices keep this state themselves (users.json, invites.json, sessions.json). No central database. The only outside party is the mail server the owner configures (on Hosted, optionally the control plane's mail relay).

## What stays the same

- Owner-issued sign-in links (3 days), New device links (1 hour), the admin socket recovery, sessions (30 days rolling, 1 year cap), the accept page (GET /i/<token> previews, POST /auth/accept consumes).
- Email sign-in is a new way to sign in. It mints a sign-in row of its own kind (`email`) and goes through the same accept (acceptRow), the same seat gate, the same "a browser signed in as another member cannot accept" rule.
- Permission packs and member OS users: a session from an email code is the same session. Nothing changes there.

## Preconditions for the office switch

Settings -> Office -> Access -> "Email sign-in", off by default, stored in `~/.isomux/mail/sign-in.json` (in backups and office moves). An owner can turn it on only when all of these hold:

- External access is on and the Public URL is the configured origin (buildPublicOrigin's source is not the localhost fallback). Otherwise the mails would carry http://localhost:4000/i/... links.
- Mail is set up and the owner's own address is confirmed through it (see "Test mail").

The switch is live while it is on, mail is set up and the Public URL is configured, checked on every request and again in the queued job. When it is not live, the wall shows no email field, and POST /auth/email-link answers the same generic page and sends nothing; the stored switch does not change when mail or the Public URL goes away.

## The flow

1. A signed-out visitor opens the office. The wall (renderLoginPage) shows, below today's text, a field "Email" and a button "Email me a code".
2. POST /auth/email-link {email}. Origin-checked like /auth/accept, and outside every session check: a signed-in browser gets the same page. The handler validates the input (below), does the rate-limit bookkeeping, and sends the answer at once, the same for every input: a 303 to the code page with a new pending cookie (see "The email code"). Same status code, same body, same headers apart from the cookie value. The code page never shows the typed address.
3. After the answer, a job on one serialized in-process queue looks up the member with that CONFIRMED email, and only on a match mints an email row and sends the mail. The lookup, the mint (a disk write under the auth mutex) and the SMTP send all run after the response, so the response time does not depend on a match. At most 500 jobs wait; more are dropped. The server stop drops the pending jobs.
4. The mail has the code (in the subject and on the first line), the office name, the member name and one line: "If you did not ask for this, ignore this mail." No link. Member and office names are encoded for the Subject (RFC 2047) and escaped in the body.
5. The member types the code on the code page, in the browser that asked (POST /auth/email-code, below).

### Why the browser that asked

The code signs in only the browser that asked, which holds the pending cookie. A link would sign in the browser that opens it, which on an iPhone is Safari, never the Home Screen app. The magic-link phish (an attacker types a victim's email, the victim acts on a mail they did not expect, the attacker's browser signs in) needs the victim to give the attacker the code: see the phish line in "The email code". To sign in a device with no mail client, the member signs in on their phone and then uses New device.

### The email code (tasks f483767d, c87cb819)

An iPhone Home Screen app has its own cookies, and every link opens in Safari, so a link never signs the app in. So the mail carries a 10-digit code, in the subject and alone on the first line, that signs in the browser that asked. Nil, 2026-12-16: the mail carries only the code, no link (task c87cb819).

- POST /auth/email-link answers every input with a 303 to GET /auth/email-code (so a reload never mails again) and a new HttpOnly pending cookie (15 minutes, the session cookie's attributes, one name per office). The wall shows "I have a code" while the cookie is there.
- The wall row keeps a token, and the code is derived from it (HMAC-SHA256, 10 digits, `emailCodeOf`), so the Hosted relay renders the code from the token too (kind `email-code`, no link). The token never leaves the server except to the relay. No link-only fallback: the relay's `email-code` ships before the office release that sends it. The row's binding (sha256 of the pending cookie, sha256 of the code, the wrong tries) is in server memory only: a 10-digit hash on disk would give the code to anyone who can read the file. A restart ends every pending code.
- POST /auth/email-code accepts the row through acceptRow. Every refusal is one answer and writes nothing. 5 wrong tries end the code. A browser signed in as another member gets the conflict page, only after the code matched.
- GET /i/ and POST /auth/accept refuse a wall row's token as a token no row holds (peekInvite, acceptInvite), live, spent or expired.
- The phish of the section above returns in one form: a person who types your address on the wall and then asks you for the code. The mail says not to give the code to anyone.

### Expired or spent links

A wall row never offers the "ask the owner to re-enable" button that owner-issued links have (POST /auth/invite-renewal): anyone could use it to page owners, and /i/ refuses wall rows anyway. In a browser with no session, a spent or expired owner or device link shows the wall's email form while email sign-in is on, and on an iPhone first says to open the Home Screen app and sign in there with email.

## Input validation

The email field takes one plain address: at most 254 characters, no CR or LF, no spaces, one `@`, no display name or list. Normalize: trim, NFC, lower case. A domain with non-ASCII characters is stored and sent in punycode; a non-ASCII local part is refused. A refused input gets the same generic answer page.

## The email sign-in row, and a change to the "one link per member" rule

Today a member has at most one live sign-in link: mintInvite (server/auth.ts) removes every unused row of the member, of any origin. With email sign-in on the wall, that rule becomes a free denial of service: a stranger who types a member's email would kill that member's live New device link or owner-issued link.

So the design changes the invariant to "at most one live link per member PER KIND":

- StoredInvite gets `kind`: `owner` (owner-issued and admin-socket links), `self` (New device), `email` (from the wall), `confirm` (email confirmation, below). Rows on disk without `kind` load as `self` when their lifetime (expiresAt - createdAt) is SELF_INVITE_TTL_MS, else as `owner`. Today the lifetime is the only thing that tells the two apart; a wrong guess only means one extra live legacy link until it expires within 3 days.
- A mint replaces the member's unused rows of the same kind only. An owner-issued mint replaces `owner` rows only.
- revokeInvitesForUser (member deleted, admin revoke) still removes every kind.
- Settings -> You -> Sign-in links and the owner's Invites list show the kind of each row; revoke works per row as now.
- The `email` kind: 15 minutes, single use, server-fixed TTL, never creates a member, never changes a role.
- Sessions get a new field `source` (`invite`, `device`, `email`, `admin`, `claim`), set at accept and shown in the session lists, so a member sees "Email code" on a session they do not recognize. Sessions on disk without it show no source.

## Which emails count

- A member's email is stored in `~/.isomux/mail/member-emails.json` (0600), not on the member record: users.json and the user record reach agents. Each entry has the normalized address and when it was confirmed. Unique across members. Which emails the wall matches: see "What the confirmation link does".
- An owner sets and changes any member's email in Settings -> Members -> the member, and their own in Settings -> You -> General (task 3afe972e). The owner UI shows the address back before it sends. A member sees their own email read-only. Reason: a stolen member session must not be able to plant an address it controls and keep access after the session is revoked. An owner can already mint sign-in links for anyone, so this gives an owner no new power.
- For a member who has signed in before, setting or changing an email mails a confirmation link (kind `confirm`) to the NEW address. For a member who never signed in, the office mails nothing at that point (below).
- Every row that can confirm an address (`confirm`, and `email` rows, which confirm for a never-signed-in member) stores a hash of the address it was sent to. Accept signs in and confirms only when users.json still holds that exact address. Changing or removing a member's email revokes the member's unused `confirm` and `email` rows. Case this stops: the owner types a wrong address for a new member, the stranger who owns it asks for a link, the owner fixes the address; the stranger's link is dead.
- Changing a confirmed email mails a notice to the OLD address ("the sign-in email for <member> at <office> changed").
- Removing a member's email turns email sign-in off for that member and revokes their unused `email` and `confirm` rows.
- Deleting a member clears the email with the rest of the record; a restored member comes back with no email.

### What the confirmation link does

- Member who has signed in before (owners included): in a browser signed in as that member, the link only confirms. In a signed-out browser, it confirms and signs in as the member, in one click (task ad870d94: a restored member had no session and no sign-in link, so the first design, which confirmed only in a signed-in browser, left them locked out). A browser signed in as another member gets the conflict page and confirms nothing. The link is an owner act: only an owner saves the address (an agent only proposes it on an action card an owner applies), and any owner can already make a 3-day sign-in link for any member, owners included, with invites.mint. The confirm link is narrower than that link: 3 days, single use, replaced by the next one, sent only to the address the owner saved, and dead when that address changes. It signs in whether email sign-in is on or off. If the confirm cannot be saved, the member still signs in and the address stays unconfirmed. Confirm links that were live when this changed became sign-in links.
- Member who never signed in: the office mails nothing when the owner sets the email (Nil, 2026-11-28: "members don't even need a sign in link"). The owner gives the member the office URL. The member enters their email on the wall, and the wall matches it although it is not confirmed yet, because this member never signed in. The email code they get signs them in and confirms the address. The accept checks the address hash, confirms the address, and only then makes the session and clears the never-signed-in mark. If the confirm write fails, the member still signs in and the mark stays, so the wall still matches the address and the member can try again; until then the owner still sees "never signed in" for that member. A wrong address here has the same risk as an owner pasting a sign-in link into the wrong chat today, and less: the stranger who owns the wrong address must also find the office URL and type that address on the wall. The owner UI shows the address back before it saves. An owner can still make and send a sign-in link as today.
- So the wall matches: confirmed emails of every member, and unconfirmed emails of members who never signed in. An unconfirmed email of a member who signed in before never matches; that member confirms with the link (above).

## An email no member has

The visitor sees the same answer as for a member's email, and gets no mail. The owners get one Inbox card each, an office ask at P2 with no agent that rings nobody (no pager alarm, push or Ack; Nil, 2026-11-29: "no paging, just normal ask"): "Someone asked to sign in with an email no member has." The card says plainly that anyone can type any address on the wall and Isomux did not check that the person owns it. It shows the address as plain text, never as a link. Buttons, in one row: "Add to member", "Create member", then Dismiss (the card's own answer), with the same fill and border (Nil, 2026-11-29; Add to member, task d65799fb).

- Unknown means no member holds the address, confirmed or not. An address held by a member who signed in before but has not confirmed it makes no card (a quiet drop): the card would be false, and Create member would fail on uniqueness.
- The address is never in the ask. ask_history keeps prompts forever, and agents read asks. It lives in a side store, `~/.isomux/mail/unknown-email-cards.json` (card key -> address and when it was carded). The card's key and the page key are random, never derived from the address or its HMAC. No ask wire carries the address, for agents or for people: a person's browser reads it from `GET /api/unknown-email-cards/:askId` (`invite:manage`, an owner the card is for).
- "Create member" opens the New member form with only the email filled in; role, access level and pack keep the form's normal defaults, nothing comes from the card. Create makes the member and saves the email, and mails nothing (task 64653ac7): the member opens on Sign-in, where "Email sign-in steps to <email>" (shown for any never-signed-in member, enabled with a saved email) mails that address the sign-in steps (`POST /api/users/:username/email/sign-in-link`, mail kind `invite`, relay kind `invite-code`): the office address, where the person types this address and then the code the wall mails them (task c87cb819; before it, the mail carried a 3-day owner link bound to the address). No link and no row: the wall's code accept confirms the address. It needs email sign-in live (409 `email_sign_in_off`). If the send is refused or fails, the button shows the reason and stays; the card closed at the create (the member holds the address).
- "Add to member" (task d65799fb) is for a person who is already a member: a picker of the members, sorted by name, the owner too. A pick writes nothing. It opens Settings on that member with the address in their sign-in email field, unsaved (another member: Sign-in; the owner themself: General), through the one-shot member-email notice. The owner presses Save: the normal member-email save, so a member who signed in before gets a confirmation link first and the field says so before Save. The card closes at the save (the member holds the address). The picker goes back to its placeholder after a pick.
- One rule for rows that confirm: a row confirms because it carries an address hash, not because of its kind. The accept confirms when the row has an address hash and the member never signed in; it refuses a row whose address hash no longer matches the member's address. Setting or removing a member's email revokes the member's unused rows that carry an address hash, of any kind. An expired owner row whose address no longer matches gets no renewal button.
- Card lifetime, one rule applied by one reconcile: an open card closes when a member holds its address (any email change, from the card or not), when its side entry is older than 30 days, or when its owner dismisses it. Dismiss closes only that owner's card; the other owners keep theirs, with the same key. A side entry goes when no open card carries its key, so an open card always has its address. The reconcile runs on every member-email change, on every ask close and at boot.
- Limits, so strangers cannot flood the owners: at most one card per address in 30 days, and at most 5 addresses carded in 24 hours per office (one address with a card to each owner counts once). The per-address and per-IP wall limits count first, then the 30-day check (a repeat address uses no day slot), then the day cap. An address dropped for the day cap stores nothing, so it can make a card on a later day. None while the office switch is off.
- The card is made in the queued job after the wall's answer, like the mint, so the answer time does not change. The job checks that the server did not stop before it writes anything, then writes in this order: the seen hash and the day count, the side entry, the cards. If a card cannot be made, the reconcile removes the side entry. Every read-modify-write of the two files is synchronous, with temp + rename at 0600.
- What is kept, in the mail dir (a credential store for the safety hooks): the side store above, in backups; `unknown-emails.json`, the seen keyed hashes (HMAC with an office secret, not a plain sha256, which is a reversible lookup for common addresses) and the day count, deleted after 30 days and 24 hours, in backups; `unknown-email-key`, the HMAC key, out of backups and office moves (a new key only means one more card per address). docs/data-retention.md lists them (addresses of non-members, typed by strangers). An address that is close to a member's email (a typo) is not called out: that would tell the owner nothing they cannot see, and it is not shown to the visitor.
- A setting in Settings -> Office -> Access -> Email sign-in, "Tell owners about unknown emails", stored as `notifyUnknown` in `mail/sign-in.json` (absent = on). Off writes nothing to the seen file or the side store. Turning it off does not close the open cards.

## Who may set emails and mail settings: humans only

Setting a member's email and changing the mail settings need `invite:manage` (a signed-in person), exactly like minting a sign-in link. Agents, apps and API tokens cannot: an agent that could set an email to an address it reads, or point the office's mail server at a host it runs, could sign itself in as any member. An agent that needs an email set opens an action ask for a person: one new step kind, `member-email`. Mail settings have no action step. Because the wall matches a never-signed-in member's unconfirmed email, the action card shows the address in full before Apply. The step is `{kind: "member-email", username, email}` (null removes); only an office owner applies it. The create refuses `no_change` when the member already has that state, and does not check other members' addresses (that would let an agent test any address with no person involved); the route refuses `email_taken` at Apply. Known limit: an agent can check a guess of one member's address through `no_change`.

The member email is personal data: it shows in the UI to owners and to the member, and not on agent-facing wires (the members API leaves it out).

The human-only rule is route-level, as invite minting is today. An agent at Standard runs as the office's OS user and could write users.json or the mail settings file directly; the safety hooks are a soft guard, and per-member OS users are the hard one. That is the same as sessions.json today.

## Owners

Owners use email sign-in too (recommended). On a self-hosted office the owner is usually the only person, and email sign-in replaces the root recovery command for the common "cleared my cookies" case. The owner opts in by setting their own email. The trade-off: an owner account is then as strong as the owner's mailbox. The admin socket recovery stays for a lost mailbox. The alternative is members only, and owners keep root recovery.

## How the office sends mail

### Why this is not hard self-hosted

The office does not run a mail server. It signs in to a mail account the owner already has, over SMTP, the way Gitea, Nextcloud or Ghost send mail. Running a real mail server (port 25, DKIM, IP reputation) is hard, and the design avoids it. The easiest setup for one person: a Gmail account with an app password (about 5 minutes, needs 2-step verification, no domain, about 500 mails a day). Others: Fastmail or iCloud (app passwords), or a sending service such as Resend or Postmark when the owner has a domain. Outlook.com is not a preset: Microsoft ended password sign-in for SMTP on consumer accounts and requires OAuth. Settings -> Mail has presets that fill in host, port and TLS (each preset checked against the provider's current docs at implementation), and a test mail. The Gmail preset fills From with the SMTP user name, because Gmail rewrites or refuses another From unless it is a verified alias. An office with no mail set up keeps today's wall and links. New Hosted offices need no setup; older Hosted offices paste the relay key (below).

### Self-hosted: SMTP

An owner sets it in Settings -> Office -> Access -> Mail: host, port, TLS mode, user name, password, From address. SMTP covers every provider (Gmail with an app password, Fastmail, Resend, Postmark, SES). One integration, no per-provider code.

- TLS: implicit TLS on 465 or STARTTLS required on 587, with the certificate verified and no opt-out. Plaintext is allowed only to a loopback host (a local relay on the same machine).
- The password is stored in a server-only file under ~/.isomux, mode 0600, masked on every read, never in the env agents get, and on the safety hooks' sensitive list.
- Library: nodemailer, pinned (no transitive dependencies). Bun has no SMTP client, and STARTTLS and auth are easy to get wrong in an in-tree client.
- Send failures happen after the visitor's answer, so the visitor never sees them. Settings -> Mail shows the last send error and its time, and the owners get one page after 3 failed sends in a row.

### Test mail

"Send test mail" sends to the address the owner typed for themself, and the mail carries the owner's confirm link. One click, in the owner's signed-in browser, confirms the owner's address and proves the mail path. Then the office switch can be turned on.

### Hosted

Hosted offices can set their own SMTP like any office. The control plane can also relay, through its Resend key, with no SMTP setup:

- Credential: a new per-office mail relay key. The control plane makes it and gives it to a new box at provisioning. The office keeps it where it keeps the SMTP password (server-only file, mode 0600, masked, on the safety hooks' sensitive list), never in the office env, which agent processes inherit. An existing box cannot get it pushed (nobody touches a customer box after setup): its owner copies the key from their cloud.isomux.com account page and pastes it in Settings -> Mail, as the Enterprise Contract secret is pasted today. Without a key, the box uses its own SMTP or has no email sign-in.
- The key is per office and revocable from the control plane (an operator command, and a new key on the account page).
- The relay builds each mail itself from a fixed template. The office sends only {to, kind (email-code, confirm, notice, test or invite-code; email and invite from older offices), member name, office name, token}. The relay builds the link, or the office address of an `invite-code`, from the office's own Hosted origin, which the control plane already knows, and accepts no other host. So the key can do no more than mail this office's address, code or confirm link to an address: no free content, no other links, nothing that turns Isomux's sender into a phishing source or harms the domain that cloud.isomux.com's own sign-in mail uses.
- The relay cannot know which addresses an owner set on a member, so beyond the template its bound is the per-office cap (20 mails a day) and the key itself. It logs the recipient's domain only, as cloud sign-in does.
- From: a fixed sender on Isomux's Resend domain (for example signin@mail.isomux.com, the exact domain set at implementation), with the office name in the display name.
- As built (part 6a): the key is `imr_` and 32 random bytes, only its sha256 stored, one active key per office; the account owner makes one on the office's page (not the account page), which revokes the one before; `mail-relay-revoke` is the operator command. The body may also carry `language` (a closed enum), so a relay mail follows the member's language. Names keep only letters, marks, digits, space and `- ' & _ , ( )`; a name with nothing left reads as a neutral word. The cap is counted per office per UTC day in Postgres; old day rows stay, because nothing in the control plane deletes. The sender uses its own Resend key and From (`MAIL_RELAY_RESEND_KEY`, `MAIL_RELAY_FROM`).
- Caps (task b55a47de): 20 mails per office and 50 for all offices together per UTC day, both constants. The Resend free plan sends 100 a day for the whole account, shared with cloud sign-in and welcome mail, so one office cannot use it up. The relay-wide refusal is logged once a day.
- As built (part 6b): `run_installer`'s first phase issues the key in the same transaction as the certificate credential, audited as `run-installer`, and stages it root-only at `/etc/isomux/renewal/mail-relay.key`. install.sh's `seed_mail_relay` step (right after `wait_for_server`) writes `{mode: relay, key}` to the office's `mail/settings.json` as the service user. It replaces a relay-mode file but never an smtp or mode-less one (the owner's own account), and it always deletes the staged file. The key goes to the service user on stdin, never on an argv.
- Version skew: the control plane uploads install.sh from its own tree, but install.sh installs the latest release tag. A box set up after the control plane deploys, on a release without part 6a, reads the relay file as no mail (v2026.11.26, the live release on 2026-11-29, has no mail code; parts 2-5 need an smtp file). Its first update to a release with part 6a turns the relay on with no action. So the skew gives no mail for a while, never wrong mail.

## Rate limits

Every request goes through the same bookkeeping, matched or not. A limit hit returns the same generic page; the mail is silently not sent. What stops enumeration is the identical answer and doing the lookup and the mint after the response; counting unknown addresses too keeps the limits themselves from leaking which addresses are members.

- Per address (normalized): 1 mail a minute, 3 an hour, 10 a day.
- Per office: a day cap of 10 x matchable members + 20 mails (members whose email the wall can match: confirmed, plus unconfirmed of never-signed-in members), so a flood against every member still leaves room inside the cap for normal use. When the cap is hit, the owners get one page that day.
- Per office: 300 requests an hour across all clients, always, also when the per-IP limit is skipped. Over it, the same answer, nothing queued and nothing new stored.
- Memory bounds: at most 10 000 addresses are tracked; at that cap a new address counts as over its limit.
- Per client IP: 10 requests an hour, every request (a refused input counts here only). The client IP is the proxy-trust client address when a trusted proxy is set, else the peer. When the peer is loopback, the request carries a forwarding header and no trusted proxy is set (a same-host tunnel such as tailscale serve or cloudflared that the owner did not declare), every visitor looks the same, so the per-IP limit is skipped and the per-address and per-office limits carry the load.
- State in memory: a restart resets it. That is acceptable: a restart is rare, the limits stop a flood rather than a slow attacker, and the link goes only to the member's own mailbox.

Because mail goes only to addresses an owner set on a member, the office cannot be used to mail strangers. The worst abuse is a few unwanted mails to a member, or using up the day cap.

## Threats and answers

| Threat | Answer |
| --- | --- |
| Find which emails are members | Same answer page; lookup and mint run after the response; limits count unknown addresses too |
| Mailbox flooding | Per-address, per-IP and per-office limits; mail only to addresses an owner set on a member |
| Using up the office's day cap to turn off email sign-in | Cap scales with matchable members above the per-address day limit; owners paged; invite links and admin socket still work |
| Use up one member's per-address day limit (about 10 requests) | Accepted: the cost of a mailbox-flood limit. That member gets no email code that day; New device, owner-issued links and the admin socket still work |
| A Hosted box uses the relay key to send other mail | The relay builds the mail from a fixed template and the office's own origin; the office sends only the fields |
| Strangers flood the owner with unknown-email cards | One card per address in 30 days, 5 addresses a day per office, wall limits first; the visitor's answer does not change |
| A stranger's address reaches agents through the Inbox | The address is only in a side store; no ask wire or ask history carries it; only an owner's browser reads it |
| Wrong address set for a never-signed-in member | The stranger must find the office URL and type the address; owner UI shows it back; same as a link pasted in the wrong chat today |
| A stranger types a look-alike address to be invited | The card warns that nothing was checked; normal member defaults |
| Owner fixes a wrong address after the stranger got a link | Rows that carry an address hash (email, confirm, an owner link mailed by an older release) are bound to it; a change revokes them |
| Kill a member's live New device or owner link from the wall | One live link per kind, not per member |
| Code leaked (forwarded mail, archive, scanner) | Works only in the browser that asked, 15 minutes, single use, a newer request replaces it |
| Host header poisoning of a mailed address | The confirm link and the office address in the owner's invite mail are built from the configured Public URL only, never from Host or X-Forwarded-Host; email sign-in and the invite mail need a configured Public URL |
| Header injection through the address or names | One plain address, no CR/LF, length cap; names encoded |
| Owner types a wrong email | Address shown back before Save. Accepted: for a member who signed in before (an owner too), the mailbox holder gets a session from the confirm link, the same reach as an owner sign-in link pasted into the wrong chat |
| Old confirm link confirms a newer address | Confirm row bound to the address hash; change or removal revokes it |
| Stolen member session plants a backdoor email | Only owners set emails; old address gets a notice on change |
| Agent or prompt injection redirects sign-in | Email and mail settings need a signed-in person (`invite:manage`); action card shows the address |
| Agent writes the state files directly | Not stopped by this design (route-level rule, as for sessions.json today); per-member OS users are the hard boundary |
| Mail settings point to an attacker's server | Human only; TLS with a verified certificate; password never reaches agents |
| Attacker's browser signs in with the victim's code | The code works only in the browser that asked; the attacker needs the victim to read the code out (the mail says not to give it to anyone) |
| Login CSRF (victim opens an attacker's link) | Already true of invite links: the accept page names the member, the click is required, a signed-in browser cannot accept another member's link |
| Owner mailbox compromised | Owner account is as strong as the mailbox (owners opt in); session lists show "Email code" |

## Passwords and passkeys

- Passwords: not recommended. They add a hash store, a brute-force surface on the wall, reuse from other sites, and a reset flow that needs email anyway.
- Passkeys: the strongest second step, and they need no mail. But WebAuthn needs a secure context, so an office on plain http (a tailnet name or an IP, common for self-hosters) cannot use passkeys at all, and the relying party ID ties them to the Public URL host, so a changed Public URL drops them. Email works on every office; passkeys only on https ones. A good follow-up task; not part of this one.

## Docs to update when built

docs/access-and-invites.md (email sign-in, mail setup), docs/security-audit.md (threats, state files, link kinds and lifetimes), docs/data-retention.md (member emails, the unknown-email side store, seen hashes and key, the Hosted relay; part 5), docs/hosting/hosted.md, server/agent-reference/members.md and sign-in-asks.md (the `member-email` step), the copy catalogs for the wall, the mails and Settings.

## Out of scope

Passkeys, passwords, sign-in notifications for every new session, emailing owner-issued links for members who already signed in, a central account across offices.
