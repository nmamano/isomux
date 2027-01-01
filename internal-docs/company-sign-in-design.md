# Company sign-in - design

Status: approved by Nil, 2026-12-25 (task ab6183d8), reviewed by Isomux Reviewer 1. The formal model comes first, then the code. Provider facts were read in the providers' documentation on 2026-12-25; the ones marked "to test" are not documented, and a real tenant tests them before the switch shows. The facts marked "tested" come from real test accounts: Okta on 2026-12-25 and 2026-12-26, Entra on 2026-12-28 and 2026-12-29.

## Goal

A company gives its people an office, and each person signs in with the company account they already have (Okta, Microsoft Entra, Keycloak; Google Workspace from part 5). IT decides in its own system who gets in. A person who leaves loses the office with no step in Isomux.

## The short version

- The office is an OpenID Connect client (authorization code flow, PKCE, a client secret). One integration covers all four providers. No SAML, no SCIM, no proxy.
- The browser talks to the provider and to the office. The office talks to the provider. The provider never calls the office, so it works on a VPN-only office.
- A person is matched on the provider's permanent id, never on the email.
- The office keeps one refresh token per linked member and uses it every 15 minutes. When the provider refuses it, or the groups no longer allow the person, the member is **paused**: every way in closes and their schedules, scheduled messages and webhooks wait. A new sign-in ends the pause.
- Only a signed-in owner changes the settings. The admin socket always gets an owner back in.

## What Nil chose

- **Every office gets it.** No license gates it.
- **New people.** The first sign-in makes the member, when the person is in an allowed group.
- **Groups** decide who enters and, if the owner wants, who is an owner. Every new member starts with the same rooms and access level, which an owner sets once. Rooms and access by group can come later (last section).

## Why not something else

- **SAML.** Okta, Entra, Google Workspace and Keycloak all offer OpenID Connect for an own app. SAML gives no refresh token, so the office could not check a person again without a browser. A company with only SAML can put Keycloak or Entra in between.
- **SCIM.** The provider would push each change to the office, so it must reach the office: a VPN-only office needs the provider's extra agent. Entra pushes about every 20 to 40 minutes ([Microsoft](https://learn.microsoft.com/en-us/entra/identity/users/users-revoke-access)), so a 15-minute check is no slower. What SCIM adds is members made before their first sign-in. IT teams ask for SCIM mostly for removal, which the check covers. It can come later on the same links.
- **A sign-in proxy** (oauth2-proxy, a load balancer's sign-in). The office would trust an identity header. The server trusts no such header today (`proxy-trust-design.md`), agents run on the same machine and could send one, and Hosted offices have no such proxy.

## Settings

`Settings` -> `Office` -> `Sign-in` -> `Company sign-in`. The right is `invite:manage`, as for the mail account: a signed-in owner in a browser, never an agent, an app or an API token. An agent that could change the provider could sign in as anyone. The audit log records each settings change (without the secret), and for each person: account connected or disconnected, member made, pause with its cause, end of the pause, and a role changed by a group. Until values are saved, the card shows one line and a **Set up** button, which opens the form.

IT copies one value out of Isomux and three in:

| Value | From -> to | Notes |
| --- | --- | --- |
| Redirect address | Isomux -> provider | `<Public URL>/auth/company/callback`, with a Copy button. Built from the configured Public URL only, never from a request header. |
| Issuer address | provider -> Isomux | Okta `https://<org>.okta.com`; Entra `https://login.microsoftonline.com/<tenant id>/v2.0`; Google `https://accounts.google.com`; Keycloak `https://<host>/realms/<realm>`. |
| Client ID, client secret | provider -> Isomux | The secret is masked on every read. |
| Allowed groups | provider -> Isomux | One or more, or "Everyone the provider lets in", which the owner must pick explicitly. |
| Owners group | optional | Empty: owners are managed in Isomux. |
| Company domain | Google only, required | Google has one issuer for all accounts, so the office checks the `hd` claim. |

Under "More": the claim that holds the groups (default `groups`), and the day on which the client secret expires. With a day, the owners get a quiet card 30 days before and again 7 days before, and the settings page says it: an expired secret stops every check, and nobody thinks of it. The day is only a reminder, so a change of it needs no new test, and a damaged one reads as none. A new secret starts without a day. Google has no such field, because its secrets do not expire.

The office sends the client secret in the request body when the provider's document lists `client_secret_post`, else in the header: `openid-client` percent-encodes `-` and `_` for the header, and Okta then refuses a correct secret (tested).

The office asks for the scopes `openid profile email`. It adds `offline_access` (the refresh token) and `groups` only when the issuer's own document lists them in `scopes_supported`: the office cannot always tell the provider from the address, and a scope that a server does not know fails the whole sign-in. Google, known by its fixed issuer, gets `access_type=offline` instead, and the group scope from part 5. A provider whose document lists no `offline_access` is decided by the refresh test. On Keycloak a refresh token without `offline_access` ends with the person's Keycloak session, and one with it outlives their sign-out there, so the guide says to keep that scope on. An admin who ends the sessions of a person at Keycloak also ends the token of the office: the next check refuses them, and they come back with a new sign-in.

At Google the app's user type must be Internal: an External app in "Testing" gets tokens that end after 7 days ([docs](https://developers.google.com/identity/protocols/oauth2)).

The office refuses an Entra issuer without a tenant (`common`, `organizations`, `consumers`): any Microsoft account could sign in. The issuer must be https. A private address is allowed, because a company's Keycloak often has one.

### Preconditions

External access is on with a configured https Public URL. Google also refuses a raw IP and a host outside the public suffix list ([rules](https://developers.google.com/identity/protocols/oauth2/web-server)), so an office at an internal-only name cannot use Google; the page says so.

### The test before the switch

The values are saved as a draft. **Test sign-in** runs the whole flow in the owner's browser with the draft, then one refresh, and changes nobody. The result page shows: the name, the email, each group the provider sent (a click adds it to the allowed groups, which spares IT the Entra object ids), whether this person would get in and as what, and whether the refresh worked and named the same person with the same groups. The switch turns on only for exactly the values that passed. A later change of issuer, client or secret is again a draft with its own test, and the live values work until the owner takes the tested ones. The owner can also discard the draft.

The result page has a button **Connect this account to me**. It is not automatic: IT people often test with a separate admin account. The time of the test, not of the click, is the last good answer. An owner who connects it before the values go live has a notice that they wait: their token is of a client that no check asks yet.

A refresh token belongs to its client. So each stored token carries the issuer and client ID it came from (not the secret or the groups), and a token of an earlier client counts as "cannot tell" (below), never as a refusal: everyone signs in once more within 24 hours. The page says so before the change goes live, and each member has a notice in the office with the time. A new issuer (Okta to Entra) also makes every account id unknown, those of removed people too, so the page says to remove first the people who left. Then a member whose account is from the earlier issuer counts as one without an account for the email rule below, and for nothing else: links and codes stay off for them. The members' notice then leads to Connect: the page of the account offers it beside the earlier one. Owners connect the new account while they are signed in; an owner who missed it gets the mark "Signs in without a company account" from another owner, or uses the admin socket.

What IT sees when it fails is one line for each cause, with the value to compare:

| Cause | How the office knows |
| --- | --- |
| The issuer cannot be reached, or its certificate is not trusted | network or TLS error on the discovery document |
| The issuer's own document names another issuer | discovery check |
| The redirect address is not registered | the provider shows its own error and nobody comes back; the test page says this while it waits |
| Client ID or secret is wrong or expired | `invalid_client`; a 401 with `unauthorized_client` (Keycloak; with a 400 that code speaks of the grant); or a 401 with a challenge header, which the library reports as an error of its own |
| This person is not assigned to the app | `access_denied` |
| No refresh token | none in the answer; the page names the switch per provider |
| No groups, or too many | the claim is absent, or `_claim_names` has `groups` |

The provider's error text is shown to the owner only, as plain text. The public wall says only that the sign-in did not work.

## The flow

1. The wall shows **Sign in with your company account** above the email field. It is a link, `GET /auth/company?next=<path>`, not a form: a form post that redirects to another host is what a strict `form-action` policy blocks.
2. The office redirects to the provider and sets a pending cookie: `state`, the nonce, the PKCE verifier, the settings version, the return path and an end time 10 minutes away, sealed with a key that lives in memory. The cookie has the attributes of the email code cookie (HttpOnly, SameSite=Lax, `__Host-` on https), and the app proxy removes it. The server stores nothing, so there is no list to fill and no limit on starts: a whole company sits behind one address on Monday morning. A restart ends the pending sign-ins; the person clicks again.
3. `GET /auth/company/callback` needs the cookie and the same `state`, and clears the cookie. A callback without them calls nobody and signs in nobody. At most 20 exchanges run at once, and 300 a minute per client address. The office exchanges the code and checks the ID token: signature, issuer, audience, nonce, times. `openid-client` checks the signature only after `enableNonRepudiationChecks`, so the office calls it. The library is `openid-client` (certified, MIT, needs only `jose` and `oauth4webapi`), pinned.
4. The office finds the member (below) and makes a session with `source: "company"`. It goes through the same code that makes a session for a link or a code: `acceptRow` is split, so the session, first-sign-in and hook steps are one function that both callers use. No invite row is written.
5. The browser goes to `next`. The office parses it against the Public URL and keeps it only when the origin is the same, it has no control character or backslash, and it is at most 2,048 characters long; else `/`.

A browser signed in as another member gets the conflict page of today, also when the account that comes back has no member yet: the wall's address is a GET link, which a foreign page can open.

**Three purposes, one callback.** The cookie also seals the purpose: sign in, Connect or Test. For the last two it seals the session that started it, and the callback goes on only when that session is still the live one in this browser. Connect and Test start with a POST with the Origin check, which answers the address to open, never with a GET link: else a foreign page could start Connect in a browser that is signed in to the attacker's company account, and tie that account to the member. When the groups no longer allow the member who holds the account, a sign-in refuses the member, as a check does.

The office decides twice: before the exchange and after it. The exchange waits for the provider, and meanwhile the session can end, the provider settings can change, or the member can be paused or removed. So the second decision reads everything again.

One limit: an attacker who signs the victim's browser in at the provider as themselves makes the office sign the victim in as the attacker. That defence is the provider's.

### Where the sign-in ends

- **App hostnames.** The wall already shows at `/auth/app?app=...&r=...` when a signed-out person opens an app. With `next` set to that path the handshake goes on, and the person lands in the app. The email wall loses this path today; the same field fixes it there.
- **iPhone Home Screen app.** The app keeps its cookies when it comes back from another site, by a tap and by a redirect (tested on one iPhone, first with a stand-in for the provider, then on 2026-12-28 with the finished office and a real Okta: the person signs in, and is still signed in after closing and opening the app). A callback without the cookie signs in nobody and says to try again in the app. A code to carry over by hand, as for email, is left out: the person gets no mail that says "if you did not ask for this", one click on a link would show the code, and it goes around the device rules at the provider. This is the device code phish that IT teams block.
- **Our phone app.** The person is at the provider in the phone's sign-in sheet, which has no cookie of the office. The callback sends the answer on to the app, and the app's web view, which has the cookie, asks the office again ([mobile-apps.md](mobile-apps.md), section 2).
- **Browser extension and companion.** They pair with a code from a signed-in office, not with a sign-in of their own. Nothing changes, except that a pause disconnects them.
- **WhatsApp, Discord and Telegram bridges, API tokens.** Made in the office, as today. A pause stops them.

## Who the person is

The key is the issuer plus the person's id: `sub`, and for Entra `tid` + `oid`. The Entra `sub` is different for each app registration, so IT would lock everyone out if it made the registration again; Microsoft documents `oid` for this use. A member has at most one company account, and an account belongs to at most one member.

At a sign-in with an account no member holds:

1. **A member's email matches.** The office links the account when all of these hold: the provider says the address is verified (`email_verified`, or `xms_edov` on Entra), the wall would accept the address for the member (`emailLinkUsable`: confirmed, or the member never signed in), the member has no company account, the member has no refused pause, and the member is not an owner at that moment. So an owner's typing mistake does not give a member to a colleague. When the address is of a member whom this rule may not link (an owner, a member with an account or the mark, a refused member), the office makes nobody, because an address names one member, and the person waits for an owner, as in point 3. A refused member is one of them: if IT gave their address to a new person, that person would get the agents and tokens of the one who left. An unverified address links nothing: Microsoft warns that `email` alone allows an account takeover.
2. **The account was a removed member's**, when they were removed or before that. The office makes nobody, for as long as the account is on the list of removed accounts, and the person waits for an owner. **Restore** is there while the 30 days last; it also connects an account that the member had before, and the member is paused as before the removal, or on hold, until they sign in at the provider. After the 30 days, when an owner added the person again by hand, **Connect** gives the account to the member of now with that address or name. Without this, a person whom an owner removed, but IT did not, is back at the next click. Delete writes nothing new for this: the account's record stays in `links.json` under the member's id, with its pause, without the refresh token, and with the accounts that an owner disconnected earlier (a revoke before a removal is the usual order in an incident), and a record whose member is gone reads as a removed account. So a stop between two files of a delete or a restore loses neither the account nor a refused pause. When `Removed members` drops the person after 30 days, a hash of each account takes the record's place, except of one that another member holds by now, and their email goes with the record. A person who tries to sign in after that is on the list of the people who wait, with name and email, for 30 days. The office does this after each delete for good and at each start, and never while one of the files cannot be read or `users.json` lists no owner: everybody would read as removed.
3. **Another member has the same name**, or a removed one, who keeps the name for the 30 days. The office makes nobody, to avoid a second Anna who is the same Anna. The person waits for an owner, and the page also says to connect the account from a device where they are signed in. **Connect to Anna** is not there for an owner, for a member who has an account and is not refused (disconnect it first), or for a removed member (restore them first). A refused pause stays until the person signs in, so an owner who sees a mistake takes the account back and has opened nothing.
4. **Nobody matches.** With automatic members on, the office makes the member. Else, and for a person whose name and email give no name that a member can have, the person waits for an owner.

**The people who wait** are a list on one quiet card of the owners, and in `Settings` -> `Office` -> `Sign-in`. Each line has the person's name, email, groups and last try, why they wait, and the buttons that fit: Connect, Restore, **Create as a new member** (with a name that the owner can change), Dismiss.

- **Who is on it.** Only a person whom the provider and the groups let in, and who cannot come in without an owner. The office asks that at each read, by the settings and members of now. Nobody is on it while company sign-in is off, and nobody of an earlier provider.
- **No click opens anything.** The member is on hold until the person signs in. Connect says before the click that the member, their schedules and API tokens wait for that. Create takes a seat first. Each click brings back what the line showed, and changes nothing when that is no longer so.
- **How long.** An entry goes when a member gets the account, when a later try finds the person outside the groups, or 30 days after the last try. When the provider itself refuses a person, its answer names nobody, so only the 30 days take the entry away.
- **Bounds.** At most 200 people. When it is full, a new one takes the place of the oldest dismissed one, or is not written; then the page does not say that the owners know. Long names and long lists of groups are cut.
- **The card** names nobody, and at most one comes in 15 minutes. One Dismiss of a person ends the cards about them, not their place: when they try again, they are back on the list.
- **When the files fail.** Damaged entries read as none, because the list decides nothing by itself. A Restore whose account cannot be saved brings the member back without it, and the list then offers Connect.

**Connect company account** in `Settings` -> `You` -> `Sign-in` runs the flow in a signed-in browser and links by proof of both sides. It comes back to a page that names the account (name and email) and the member of this session, and connects only on a click there (a POST with the Origin check): on a shared computer the provider can bring back another person without asking, and that person would then sign in as the member; and in a browser that an attacker signed in with their own link, the person's account would open the attacker's member. This is the only way for an owner: an address must never be enough to become an owner. An owner can also disconnect an account. `/admin/revoke` disconnects it too, as it removes the sign-in email: a stolen session could have connected the thief's account. Neither ends a pause that the provider caused: else a revoke of a person who left would start their API tokens and schedules again.

## First sign-in and seats

With automatic members, the office makes the member at the first sign-in, never before: a group of 500 people takes seats only for those who come. It goes through `takeSeat`. When the license is full, or the seat service refuses the office, nobody is made, the page says which of the two it is, and the owners get a quiet card, at most one a day. The card names nobody. It closes when a new person gets a seat, when a later answer of the service has a free seat, or when the Enterprise setting goes off. Nothing raises the bill by itself. Where the Enterprise setting exists and is off (never on Hosted), the settings page says at the checkbox of the automatic members that commercial use in a company of more than 10 people needs a contract, with a link. It locks nothing.

The seat call waits for the network, so the office reads everything again when it makes the member: two first sign-ins of one person at once make one member, and a person whom the owners' settings no longer let in is not made. A seat for nobody goes back. A person who waits for a seat takes no place of a code exchange, so a slow seat service keeps no member out. Without a refresh token no seat is asked for: at Google the consent page comes first.

The order of the writes is member, refresh token, account, email, role, session. When the token or the account cannot be saved, the member goes again and does not reach `Removed members`. When only the role or the session cannot be saved, the member stays, and the next sign-in finds them. An email that the provider says is verified becomes the member's confirmed sign-in email, unless another member has it: it finds the member again after a change of provider.

The name comes from the `name` claim. A character that a member name does not allow becomes a space, and the name is cut at 64. When that leaves no letter or digit, or when the script needs combining marks (Hindi, for example), which a member name does not allow, the part of the email before the @ gives the name. The comparison with the names of the other members uses the same name.

An owner sets once what a new member gets: rooms, and an access level. The default is no rooms and **Work with agents**, not the full access of the New member form. That level reads the whole chats of the agents in the rooms. A member with full access has a shell on the server, and here no owner looked at the person. The page asks for the rooms when the switch goes on, because a member with no rooms sees an empty office. A new person of the owners group gets no rooms and hears of every room, like an owner whom an owner made.

## Groups

The office reads the groups at each sign-in and at each check.

The allowed groups and the owners group belong to an issuer and its groups claim, not to the office: Okta sends names and Entra ids, so the groups of one would refuse everybody at the other. A draft of another issuer or claim starts with no choice, and the switch waits for it (`groups_needed`). A new client or secret keeps the groups. The values judge the test of a draft and the Connect that follows it, never the live ones. What a new member gets is of the office, and applies at once.

**A change that costs somebody the office is a question first.** One wrong letter in an allowed group would refuse everybody within 15 minutes, owners too. So the office keeps in memory the last groups that the provider named for each connected account, and before a save of live groups it counts who loses access, who stops being an owner, who becomes one, and whose groups it does not know although the change can cost them something. The page shows the numbers, and the click sends them back: a worse result by then is asked again. The switch asks the same, without the unknown ones. Groups that a check did not read never count as none.

- **Allowed groups.** In at least one: may enter. The owners group alone does not let a person in; the test page says so.
- **Owners group** (optional). In it: owner. Out of it: a member, with exactly what a change by hand from owner to member does today. The page warns that whoever manages this group manages the office.

**A role by the group.** A good check and a sign-in write the role in the same step as the account, through the code of a change by hand; Connect writes none, and says so to an owner who will lose the role. A role that cannot be saved costs no check, and the next one decides again; at a sign-in nobody comes in. By hand nobody changes the role of a member whose account the checks read now (409 `role_by_group`, also for an agent's ask). A refused member's role can be changed: no check decides about them.

**The last owner.** The office demotes an owner only while another one can come in: one who is not paused, and is signed in, or has the mark, or has an account of the live provider. An owner who only waits for a sign-in link does not count. An owner who stays for this reason is on the settings page, and the owners get a quiet card, which closes when another owner can come in. After a restart the card stays as it is until the office reads that owner's groups.

| Provider | What it sends | What IT does |
| --- | --- | --- |
| Okta | Names, in `groups`. More than 100 matches can fail the whole sign-in ([docs](https://developer.okta.com/docs/api/openapi/okta-oauth/guides/overview)). | Add a claim named `isomux_groups` (Okta reserves `groups` for a new claim) with an expression for the groups that start with `isomux-`, turn on the refresh token grant, assign the groups to the app. |
| Entra | Object ids, not names. Above 200 groups it sends none, only a marker ([docs](https://learn.microsoft.com/en-us/security/zero-trust/develop/configure-tokens-group-claims-app-roles)). | Best: app roles `isomux-member` and `isomux-owner`, with groups assigned to them, and `roles` as the claim. Else "Groups assigned to the application". Both work, and both count direct members only: a person who is only in a group inside the assigned one does not get in (tested). Assigning a group needs a P1 license ([docs](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/what-is-access-management)). A person taken out of the assigned group is refused at the next check (tested). "Assignment required" must be on for "Everyone the provider lets in", else the whole tenant with its guests gets in. |
| Google | Nothing in the token. The office asks the Cloud Identity API with the person's own token ([docs](https://docs.cloud.google.com/identity/docs/reference/rest/v1/groups.memberships/searchDirectGroups)). Direct groups only, and a group whose member list the person may not see is left out silently, so they stay out. | Turn on the API, allow the scope, let members see the group's member list. Until then a Google office has only "Everyone the provider lets in", with its domain. |
| Keycloak | Names or paths, with a mapper. | Add the group mapper. |

The Entra marker is an error of its own ("too many groups"), never "no groups". At a check it counts as "cannot tell" (below).

When an answer has no ID token, or one without groups or (at a sign-in) without `email_verified`, the office reads the userinfo endpoint once, and the `sub` must be the same. Okta's ID token has neither, and its userinfo has the second (tested). No groups there either means that the person is in no group.

## The check, and a removed person

The office holds one refresh token per linked member, the newest. Every 15 minutes, and first at each start, it refreshes each one, spread over the interval, one at a time per member, and reads the groups from the answer. For 1,000 members that is about 70 calls a minute. A result counts only when the stored token is still the one that was sent: else a refusal of an old token could pause a person who signed in a moment ago.

**A stop of the office.** A refresh token works once, so the office must not end between a call and the write of the new token. From the stop signal on, no check sends a token, and the stop waits for the answers of the ones that are sent. After a move, the old office checks nobody while it is locked. One rest: an owner who cancels the move after the new office began its checks opens an office with spent tokens. Its members sign in again.

| Answer | What the office does |
| --- | --- |
| New tokens | Stores the new refresh token at once, before it looks at the groups: the old one is spent, and an answer that is lost after this costs nothing. |
| Groups allow | Ends a hold. |
| Groups do not allow (or none came) | Refused: pauses the member now. |
| `invalid_grant`, `interaction_required` or `access_denied` | Refused: deletes the refresh token and pauses the member now. Okta answers `access_denied` for a person who is not assigned to the app any more (tested). Entra's number 7000112 counts too: IT switched the app off for everyone. It comes as `unauthorized_client` (tested), which elsewhere is a wrong setup. |
| `invalid_client`, any other error, or an answer with another `sub` | Cannot tell. For `invalid_client` the owners get a card at once (below). |
| No answer, 5xx, 429, the Entra "too many groups" marker, a token of an earlier client | Cannot tell. |

There are two kinds of pause:

- **Refused.** The provider said no, or the groups do. Sessions and links end, as in the table below. A sign-in with the connected account ends it, or an owner: the mark "Signs in without a company account", or a removal.
- **On hold.** The office could not tell for 24 hours after the last good answer, or cannot read its records. The same ways in are closed, but nothing is ended or deleted: a session is refused, and works again after the next good answer or a sign-in. A refusal turns the hold into "refused". A member whose account has no stored refresh token is on hold too, whatever the time: no check could ever answer for them (a restored member, a restored backup).

The hold is computed at each use from the time of the last good answer, not set by the timer: an office that was off for two days lets nobody in before their check.

**Work in flight.** A request can be allowed, wait, and act after the pause. So whatever makes a credential (a link, a token, a pairing) asks again in the same step that writes it. A schedule, a webhook and a scheduled message ask their owner at each use, so one that a running agent of a paused member writes does nothing until the pause ends. A link that an owner made before their pause and that someone already used is not found: that session belongs to another member.

**A failed write.** The office closes in memory first and writes after, and a failed write opens nothing again; the next check writes again. One limit: when the groups refuse a person, the write fails and the office restarts before the next try, the person is in until the first check after the start. Ended sessions and links that could not be saved are written again too. The person's own sign-in, and the use of an admin socket link, first end them again and work only when that is saved: they end the refusal, and what is left would open with it. When the provider refuses the refresh token itself, the office deletes the token before it writes the refusal, so one of the two writes is enough: a member without a token is on hold.

So a provider outage does not empty the office, and a blocked network does not keep a removed person in for longer than a day. An office that was off for longer than that starts with everyone on hold. At a start these members are checked first and without the spread, so the hold ends in about a minute. The page shows the last good check.

An answer counts with the settings of the moment it arrives: when the switch is off or the client is another one by then, it changes nothing.

`invalid_grant` pauses at once although it does not say why: it cannot tell a removal from a harmless cause, and waiting would keep removed people in. Some causes hit everyone at once (IT edits the Okta app, or revokes all sessions). So the owners get **one** card for all paused members, never one each, and at most one new card in 15 minutes.

What the providers do:

- **Okta** ends the token when the user is suspended or deactivated, or an admin revokes it: `invalid_grant` at the next refresh, and the old token stays dead after an unsuspend. A person who leaves the group that assigns the app gets `access_denied`; back in the group, the same token works again. A person who leaves an allowed group but keeps the app gets a good answer without the group. A renamed app, an admin who clears the person's sessions, and a password that the person changes or an admin resets or sets, end nothing (all tested; after the password changes the token still renewed for a minute). A deleted person gets `invalid_grant` at the first check, and the same address made again is a new account: it waits for an owner (tested). Okta's page says that other changes of the app end the token ([docs](https://developer.okta.com/docs/api/openapi/okta-oauth/guides/overview)). Each refresh gives a new token, and a spent token that is sent again ends the newest one too (tested): so one refresh at a time for a member, also across a quick restart. The token of the org server lives "strictly 90 days", and a refreshed token keeps the end date of the first one ([Okta](https://support.okta.com/help/s/article/refresh-token-expiration-behavior)). So without a new sign-in each Okta member would be paused once in 90 days. The office cannot renew it in the background: without a session at Okta, `prompt=none` ends on an Okta error page and never comes back (tested). So from day 60 after the sign-in the member sees a notice with a **Sign in again** button, an ordinary sign-in, for most people one click. Who ignores it until day 90 is on hold until they sign in, not refused: the office stores the end with the token and reads the token as none one hour before it, so it never asks Okta with a token that is dead. The notice shows only for the org server, which the office knows by the token endpoint in the provider's document: `<issuer>/oauth2/v1/token`, where a custom authorization server has `/oauth2/<id>/v1/token` (tested). The guide names a custom server, where IT sets the lifetime.
- **Entra** checks its policies again at each refresh ([docs](https://learn.microsoft.com/en-us/entra/identity/users/users-revoke-access)). A disabled or deleted account, a revoked session and a removed assignment get `invalid_grant` at the first check, 2 to 14 seconds after the change (tested, with a check every 15 seconds). A changed app role comes with the next check (tested). A password that the person changes or an admin resets ends nothing (tested, for 20 minutes). When IT takes a disabled account or a removed assignment back, the old token would work again (tested), but the office deleted it at the refusal, so the person signs in once. The same address made again is another account and waits for an owner (tested). With "Assignment required" nobody comes in until an admin grants consent for the app (tested). Three changes of IT refuse people who stay in the company, everybody at one check, and a new sign-in brings them back (tested): MFA required after a sign-in without it, the consent taken away, and the app switched off. After that switch is on again, some checks still get "off" for a few minutes. Entra says nothing about the address until IT adds the optional claim `xms_edov` to the ID token: then it is true for a domain of the tenant and false for another one (tested). A sign-in frequency rule does not fail the check: for a server app Microsoft defers it to the next sign-in ([docs](https://learn.microsoft.com/en-us/entra/identity/conditional-access/concept-session-lifetime)). Entra spreads a change of the app over its regions one by one: for about 18 minutes after the groups claim was added, some checks still came back without it (tested). The office reads that as no group and pauses the member, who then signs in again. It happens only when IT changes the app, so the guide names the delay and the office does nothing about it. Whether a location rule judges the office's own address is not tested: such a rule needs the security defaults of the tenant off. The guide says nothing about it.
- **Google** documents neither a suspended nor a deleted user: to test. Google gives a refresh token only at the first consent, so the office asks again with `prompt=consent` when it holds none, once per sign-in.

The sign-in needs a refresh token. A provider that gives none fails the test: without it the office could only end sessions on a timer.

### What a pause does

A pause is one flag on the member, read where each action is authorized. Nothing the person made is deleted or moved. A wrong pause costs one sign-in, and the runs and webhook calls of that time are lost.

| Thing | During the pause ("ended" and "deleted": refused only; on hold they are closed and come back) |
| --- | --- |
| Sessions, app sessions, open terminal panels | Ended |
| Their unused sign-in and device links, pending email codes and pairing codes | Deleted, except a link of the admin socket (also at the moment an account is connected, but then the link that confirms a new address stays) |
| Links that a paused owner made for others, and their open office move (its code, or the new office that paired with it) | Deleted: a link they kept would let them in as someone else |
| API tokens, paired browsers and computers | Refused and disconnected, not deleted. A device is not told to forget its pairing, and connects again after the pause. |
| Chat bridges | Stopped. The link, the bot and the routes stay, and the bridge connects again after the pause. |
| Push, pages to Discord, mail to the member | Nothing is sent. A page of the pause that is still owed goes to Discord after it. |
| Their schedules and webhooks, also those their agents made | Off. A due run is skipped. The first one of a pause is logged, the later ones are not: a pause can last for months. Run now, or a webhook of another member, still starts the schedule. A webhook call gets the answer of a turned-off webhook. |
| Scheduled messages of their agents | Wait. One that gets more than 24 hours late in the pause is dropped, and its agent is told. |
| Their agents | Stay, and other members can use them. A running turn ends normally. |
| Their apps | Keep running for the others |
| Their seat | Still taken |

What people wrote to a bridge in the pause: Telegram gives the bot what it kept (a day at most), and on Discord the catch-up reads up to a day back, as after a stopped server. Both reach the agent then. On WhatsApp, what the phone sends again when the bridge connects arrives. Lines that waited for a delivery when the pause began go as context with the next message.

A paused member who writes in a bridge of another member counts as an outsider: a bridge knows a phone number or a Discord name, never a member. The bridge's owner chose the agent and its limits, and the owner's standing decides. A stranger in that chat can do the same (known limit).

Schedules and webhooks are off, and scheduled messages wait, because each is a way in: a person who knows a webhook secret, or owns a page that a scheduled run reads, can still steer an agent with a shell. Deleting a member turns them off for the same reason.

The owners' card lists each paused member: who, since when, the provider's error, and what is off or waits. It goes to owners who are not paused, rings nobody and has one Dismiss; the list also stands on the settings page. The names are not in the ask, so the card reads the list when it shows; for an owner the ask says which lines have a button (`companyLines`), so the card holds their place. **Remove member** is on the lines of refused members only: a hold is an outage, and a button there would invite an owner to delete people who still work there. Removing is the normal delete: it passes the agents on, deletes the secrets and frees the seat. The office never does it by itself, because it cannot be undone completely. A refusal opens the card once, however often the refused person comes back to the wall. A hold opens it only when a check of that member could not tell, so nothing opens at a start after two days off, or when the switch goes on.

A second card says that the office cannot check its members. It rings, because after 24 hours the office is closed for everybody who is connected.

| What fails | The card |
| --- | --- |
| The provider does not accept the client or its secret. Or no check can run: the switch is on, and the secret or the Public URL is gone, also when the refresh tokens went with it (a restored backup, a lockdown). | At once |
| No answer, 5xx, 429, any other error | When a member's last good answer is more than an hour old, and it is not their first failed answer since the start. One lost packet rings nobody. |
| An answer about another account, too many groups | None: it concerns one member. The settings page counts them, and the first card lists them when they are on hold. |
| A token of an earlier client | None: the owner changed the client. The same as the line above. |

It closes when nothing of the first two lines fails and a check was good since the start, or when nobody is left to check. A restart in an outage opens a dismissed card once more.

The card about a client secret that expires soon names the day. The second one, 7 days before, comes also when the first was dismissed. It closes with a new secret or another day. After the day no new one comes: when the checks then fail, the card above rings.

A sign-in with the company account ends the pause at once, and the schedules go on from their next time.

A paused owner does not count as an owner where the office picks or protects one: the heir of a removed member's agents (`heirOwnerFor`), the last-owner rule (`wouldDeleteLeaveNoOwner`), the rule about the last signed-in owner (`wouldRemovingOwnerStrandOffice`), and the cards above. When no owner is open, the oldest one is the heir all the same: a member can delete themselves then, and their agents need an owner. An owner who re-enables an expired sign-in link becomes its maker, since a link for somebody else works only while its maker is an owner who is not paused.

The audit log has one line for each pause, with its cause, and one for its end. A hold that a start finds has no first line: an office that was off for two days would write one for everybody.

Known limit, for the security audit: an app, a running agent or a process that the person started from a shell keeps working, and can hold a copy of what the person could read. A removal in Isomux has the same limit today. An answer of the office that has begun, such as a file or an export, goes to its end.

## The other ways to sign in

- **A member with a company account signs in only with it.** Sign-in links, email codes and New device links are off for them, from the moment of the link. Else a removed person could ask for an email code, and a device link would go around the provider's device rules. A new device needs none of these: the wall is enough. The link that confirms a new address still confirms it, only in a browser where the member is signed in; it signs nobody in.
- **Only company accounts** (a second switch, off at first) also turns them off for members without one. Before it goes on, the page lists those members. It can go on when each of them is connected or has the mark "Signs in without a company account". A refused member does not count: nothing opens for them in any case. A member who has neither while it is on (added by hand, or disconnected) signs in with a company account, by the rules above, or an owner gives them the mark; the page lists them. It goes off with the first switch: else a member who was added in between would find both ways closed when that goes on again.
- **Guests** outside the company are members marked "Signs in without a company account". They keep links, codes and devices, are never checked, and the list of them is on the page. A guest account in the company's Entra tenant works as a company account. Whether Entra ends a guest's token when the guest leaves their own company is not tested ([docs](https://learn.microsoft.com/en-us/entra/identity-platform/refresh-tokens)), so the guide tells IT to remove the guest here too. A guest who signs in with an email passcode must sign in each day.
- An owner can put that mark on any member, also one with an account; the account is then disconnected. An owner can take it away too. A refusal that the mark ended is back then, with the end of the sessions: else an owner who marked the wrong member, and corrects it, would let a person in who left.

### Turning it off

Off stops the checks and the wall button. Members with an account can use links and codes again, so the page warns that a person removed at the provider from now on stays in. **A refused pause stays**: only an owner ends it, with the mark or by removing the member. A hold ends, because no check would ever end it, and the page says how many people that lets in. Turning it on again takes up the same links. After more than a day off all of them are on hold at first: the office checks them at once, which takes about a minute, and who has no refresh token of this client signs in again. The page says so first, and whether the owner is one of them.

## Never locked out

- The switch needs a passed test.
- `POST /admin/owner-login` and `/admin/sign-in-link` always work. They need root, or the recovery container on Kubernetes. They open for a refused member too. When such a link is **used** (not when it is made), the person gets the mark "Signs in without a company account" and a pause ends. The page shows the mark, and connecting an account again removes it. On Hosted, the customer runs it with their administrator key.
- A pause can take the last signed-in owner's session. This is the one place where the "last owner session" rule does not hold: the rule would keep a removed owner in. The page advises one owner without a company account, for emergencies.
- When the provider or the secret fails, sessions last 24 hours more, and the owners have a card within about an hour, or at once when the client or its secret is wrong or gone.

## What is stored

In `~/.isomux/company-sign-in/`, mode 0600, on the safety hooks' sensitive list:

| File | Holds | Backup and move |
| --- | --- | --- |
| `settings.json` | Issuer, client ID, groups, switches, draft, new member defaults | Both |
| `client-secret` | The client secret | Move only |
| `links.json` | Member id, issuer, account id, accounts of before, email, last good check, pause and its cause, the marks, hashes of removed accounts, the people who wait for an owner (account, name, email, groups) | Both |
| `refresh-tokens.json` | One refresh token per linked member, with its account, its client and the end of the sign-in when the provider has one | Move only |
| `links.json.damaged`, `settings.json.damaged` | A file that an owner replaced with empty records, for 30 days | Both |

A refresh token cannot be a hash, because the office must send it. It is worth little alone: it needs the client secret, and it reads only the person's name, email and groups. No agent-facing wire has any of these, nor the account id or email. An agent at Standard runs as the office's OS user and can read the files, as `sessions.json` today; member OS users are the hard boundary.

After the restore of a backup or a lockdown the client secret and the refresh tokens are gone, and all sign-ins have ended, so nobody can sign in with a company account at first. The way back: an owner comes in through the admin socket, enters the client secret and runs the test; then the members sign in. `docs/hosting-reference.md` says so. A lockdown moves both files to quarantine with the other credentials (`QUARANTINED_FILES`).

**Damaged files fail closed.** When `links.json` or `settings.json` cannot be read, or `links.json` is missing although the office had it, every member is on hold, and only the admin socket lets an owner in. Every page before a sign-in says that the office cannot read its sign-in records and offers no other way in. No link is spent, and all of it works again when the file is back. The owner's session works although the mark cannot be saved, and a notice leads to the settings page. It offers two ways out:

- Put the file back from a backup. No restart is needed.
- **Start with empty records.** The page names what is lost. Without `links.json` the office forgets who has which account, who was refused and which accounts belong to removed members, so the owner first removes the people who left, and the page says that a removed person can become a member again; every owner counts for the last-owner rule then, because nobody knows who is paused. Without `settings.json` company sign-in goes off, and the accounts and the refused pauses stay. The office takes only the damage that the page named, so a file that was put back meanwhile is not lost. The order is `links.json`, the refresh tokens, `settings.json`, the client secret: a stop between two of them opens nothing that the owner did not agree to. A copy of the damaged file stays for 30 days, as long as a removed member does: without a backup nothing else says who was refused.

Read as empty without asking, the file would make each refused person a member without an account.

**An older version** of the office ignores the folder: after a downgrade, paused people's sessions stay ended, but their API tokens, schedules, email codes and links work again, and nobody is checked. The release note tells owners to remove paused members before a downgrade.

## Threats

| Threat | Answer |
| --- | --- |
| An agent points the office at its own provider | `invite:manage`, a person in a browser only |
| Any Microsoft or Google account signs in | Entra needs a tenant issuer; Google needs the domain, checked in `hd` |
| A person sets their email to an owner's | Email never links an owner, and links a member only when verified and set by an owner |
| A stolen callback address | It works only in the browser with the pending cookie; PKCE; the code is spent |
| Someone sends you their sign-in link, or their callback | Without your browser's own cookie it signs in nobody |
| A stolen session connects the thief's account | Only for a member without one; the audit log and the member's sign-in page show it; `/admin/revoke` disconnects it |
| A foreign page starts Connect in a member's browser | Connect starts with an Origin-checked POST; the purpose and the session are sealed in the cookie |
| Mix-up with another issuer | One issuer at a time; `iss` is checked |
| The provider's keys change | Keys are fetched again on an unknown key id, at most once a minute |
| The office is used to reach internal addresses | Only an owner sets the issuer. Every other endpoint comes from its document and must be https. No answer body is shown. |
| A stop between the token and the record of a sign-in | A token names its account, and one of another account counts as none |
| A stop between a refusal and the end of its sessions | At each start, and at the first good read of records that were damaged, the sessions of refused members end again |
| Two refreshes spend one token | One refresh at a time per member; the new token is saved before anything else |
| A crash loses the new token | The member is paused at the next check and signs in again |
| A removed person comes back by email code or link | Off for a member with an account; a refused pause survives the switch going off and a disconnect |
| A person removed only in Isomux comes back by themselves | The list of removed accounts |
| IT gives the address of a person who left to a new one | The email rule never matches a refused member |
| A late refusal pauses a person who just signed in | A result counts only for the stored token |
| IT's admin makes themselves an owner | By design when an owners group is set; else no claim makes an owner |

## Hosting

- **Kubernetes.** The network policy allows outgoing traffic. A cluster that also blocks its private ranges must allow a provider with a private address. No setup through the manifest in this version.
- **Hosted.** The same page. Isomux never sees the client secret.
- **A company certificate authority or outgoing proxy.** `NODE_EXTRA_CA_CERTS` and `HTTPS_PROXY`, as for the office's other calls. The first is tested against Keycloak, the second by hand with a local proxy.
- Signing in to `cloud.isomux.com` with a company account is not in this design.

## Tests

- **CI.** A small provider in the test support folder (discovery, keys, authorize, token, userinfo) that can be told to misbehave: wrong issuer, audience, nonce or key, an expired token, no ID token at a refresh, a group removed, each token error, no answer, a lost refresh, a late refusal. All rules above are tested against it through the routes.
- **Keycloak** in a container (`.github/workflows/keycloak.yml`): each week on the newest release, and on a fixed version for each push to main that touches company sign-in. It runs full sign-ins, group names and paths, checks in a row with refresh tokens that work once, a removed group, a disabled user, an admin's sign-out, a wrong secret and a company's own certificate authority. It proves the client against code we did not write.
- **Real tenants**, by hand, with a script that repeats the checks: Okta (free Integrator plan, 10 users), Entra (a free tenant with a P1 trial for groups), Google (Cloud Identity Free on a domain of ours). Each: sign in, wrong group, remove from the group, suspend, delete, bad secret; the time until the pause; and every "to test" above. The removal tests (remove, suspend or disable, delete) run at Okta and Entra before the switch shows, and at Google before the form offers it.
- **A real iPhone** for the Home Screen app.
- **Formal model** (`formal/company-sign-in`), before the code. The decisions are pure functions in `server/company-sign-in/rules.ts`; the model and the server call the same ones. Each write, provider answer and restart is a step of its own. A complete search of its small configurations runs in CI. `sign-in` and `members` are brought in step with the code they copy.

## Size and parts

About the size of email sign-in, which was 14,000 lines with tests in 8 merges over 2 days. The switch stays hidden until parts 1 and 2 are both in: a release between them would let people in and never out. A company can use it after part 3. No public copy names it before part 4.

1. **Sign in.** Settings, draft and test; the wall button; the flow with the return path; Connect; links by email. Added members only. First of all, two tests with a small prototype, because their answers can change the design: a real iPhone, and a real Okta tenant (done).
2. **The check and the pause.** The timer, the **Sign in again** notice, the pause at each way in, the owners' card, paused owners, switching off, damaged files.
3. **Groups and automatic members.** Allowed groups, the owners group, new member defaults, seats, the people who wait for an owner.
4. **Only company accounts, and the release.** The second switch, guests, the recovery mark, the real tenant checks, the setup guide per provider, `docs/security-audit.md`, the enterprise page.
5. **Google.** Its choice in the form, its part of the guide and its name in the texts, after a test at a real tenant; and groups, with the Cloud Identity call. Until then the server code for Google stays, no form offers it, and its address under "Other" is refused in words.

Needed from Nil: an Okta, an Entra and a Google tenant for tests, signed up with the company address. An agent does the sign-ups and asks only for the codes.

## Docs to update when built

`docs/access-and-invites.md`, a new setup guide per provider, `docs/security-audit.md` (section 1.2, 1.5, the row of `formal/company-sign-in` in 1.7, the credential table, the threat list; "There is no SSO" goes), `docs/data-retention.md`, `docs/hosting-reference.md` (the recovery mark, the way back after a restore or a lockdown), `docs/features.md`, `README.md` with `site/index.html`, `site/enterprise.html`, `server/agent-reference/members.md`.

## Later: groups that also set rooms and access

Not in this version. One more part: the page gets a table of group, rooms and access level. It applies at each sign-in and each check.

- The table offers Read only, Work with agents and full access, so "the widest level" is always defined. A person in several groups gets all their rooms and the widest level.
- Rooms from groups are kept apart from rooms that an owner gave by hand. The person has both. Leaving a group takes away only the rooms of that group, and the member's page shows which rooms come from a group.
- The level cannot be changed by hand while a row applies. A member who was never in a row keeps their level; only leaving their last row moves them to the new member defaults. Owners are outside the table: an owner has no pack.
- A narrower level does what saving a pack does today: it moves the member's agents down and stops what the pack does not allow.
- A deleted room leaves the table.

## Out of scope

SAML, SCIM, MFA (the provider does it), more than one provider per office, setup from a manifest, sign-out at the provider when a person signs out of the office, device-bound sessions (task 801ed74d), and company sign-in for Isomux Cloud accounts.
