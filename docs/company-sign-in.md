---
description: Let members sign in to an Isomux office with their company account over OpenID Connect - Okta, Microsoft Entra, Keycloak and others - and let your groups decide who gets in and who owns the office.
navTitle: Company sign-in
---

# Company sign-in

Members sign in with their account at your company's provider, over OpenID Connect. Your groups decide who gets in and, if you want, who is an owner. A person who leaves the company loses the office with no step in Isomux.

Isomux has no SAML or SCIM.

## Set it up

You need to be an office owner, and the office needs [external access](access-and-invites.md#external-access-on-a-self-hosted-office) with an https Public URL.

1. Open `Settings` → `Office` → `Sign-in` → `Company sign-in`, click `Set up` and copy the `Redirect address`.
2. At your provider, register a web app with that address ([below](#at-your-provider)). Enter its address, client ID and client secret in Isomux.
3. Click `Save and test sign-in`. You sign in at the provider and come back. The result shows the name, email and groups that the provider sent. Click a group to let it in.
4. Under `Who can sign in`, pick everyone or some groups, and save. Set there what new members get: their access level and their rooms.
5. Turn on `Enable company sign-in`.

If you change the provider's values later, the old ones stay in use until you test the new ones and click `Use the new values`.

## How each person gets their account

- **New people** become members at their first sign-in. Turn that off to let them in one by one.
- **Members you have already** are found by their sign-in email, when the provider confirms that email. Or they connect the account in `Settings` → `You` → `Sign-in`.
- **Owners** always connect it there themselves.
- **Someone who looks like a member**, with the same name or email, or whose account belonged to a removed member, waits for an owner. Owners get a card in their Inbox, and the list is also on the `Company sign-in` card.

From then on, a member with a company account signs in only with it. Sign-in links, email codes and device links stop working for them.

## Groups

With `Only people in these groups`, a person must be in at least one of them.

With an `Owners group`, the people in it are owners and everyone else with a company account is a member. They must be in an allowed group too. Whoever manages that group decides who owns the office. Isomux keeps the last owner who can sign in, also out of the group.

## When someone leaves

Isomux asks the provider about each member every 15 minutes. When the provider refuses them, or they are in no allowed group, Isomux pauses them at that check:

- They are signed out everywhere, and their unused sign-in links are deleted.
- Their API tokens, paired browsers, paired computers and chat bridges stop working.
- Their schedules and webhooks are off: a run or a call in that time is lost. Their scheduled messages wait, for 24 hours at most.
- Their agents and apps stay for the other members. A turn or an app that runs goes on.
- They keep their seat until an owner removes them.

Owners see the paused members on a card in their Inbox and in `Settings`, with `Remove member`. A person who gets their access back signs in again, and their tokens, devices, schedules and webhooks work again.

## When the provider does not answer

Members stay signed in for 24 hours after their last good check. After that they are paused until the provider answers again. Owners get a page after about an hour.

A wrong or expired client secret has the same effect, and the page comes at the next check. Under `More`, enter the day on which the secret expires: Isomux reminds the owners 30 days and 7 days before.

## Only company accounts

Company sign-in alone leaves links and email codes on for members with no company account. `Only company accounts` turns them off. You can turn it on when each member has a company account or your permission to sign in without one.

A guest or a contractor outside your provider can still come in: allow them without a company account, on their `Sign-in` page. Isomux never checks such a member with the provider, so remove them yourself when they leave.

Allow one owner without a company account, for the day when your provider does not answer.

Isomux has no MFA of its own. Your provider's MFA protects the members who sign in there. It does not protect sign-in links and email codes, so turn on `Only company accounts` if you require MFA.

## At your provider

### Okta

1. Create an app integration: OIDC, Web Application. Turn on the `Refresh Token` grant. Add the redirect address as the sign-in redirect URI, and assign the app to your groups.
2. For groups, add a claim named `isomux_groups` to the app with an expression for the groups you want, and enter that name in Isomux under `More` → `Groups claim`. Okta reserves the name `groups` for new claims.
3. In Isomux, `Okta address` is `https://<your-org>.okta.com`.

Okta ends each sign-in after 90 days. From day 60, members see a notice with `Sign in again`.

### Microsoft Entra

1. Register an app with the platform `Web` and the redirect address. Under `Certificates & secrets`, make a client secret.
2. Under `API permissions`, click `Grant admin consent`. Without it, nobody can sign in.
3. Under `Token configuration`, add the optional claim `xms_edov` to the ID token. With it, Isomux finds the members you have already by their email.
4. In the enterprise app, set `Assignment required` to Yes and assign your people or groups. Without it, your whole tenant can sign in, guests too.
5. For groups, make app roles such as `isomux-member` and `isomux-owner`, assign your groups to them, and enter `roles` as the `Groups claim`. Or add a groups claim with `Groups assigned to the application`: Entra then sends object IDs, not names. Both count direct members only, and need Entra ID P1. Entra takes about 20 minutes to apply a change here: in that time Isomux can pause a member, who then signs in again.
6. In Isomux, enter the `Directory (tenant) ID`.

When you require MFA later, Isomux pauses your members at the next check, until they sign in again.

When a guest leaves their own company, remove them from your tenant too.

### Keycloak and others

1. In your realm, create an OpenID Connect client with client authentication on and the standard flow, and add the redirect address. Keep the `offline_access` scope on.
2. For groups, add a `Group Membership` mapper named `groups` that adds to the ID token and to userinfo. With `Full group path` on, the names start with a slash, such as `/staff`.
3. In Isomux, pick `Other` and enter `https://<host>/realms/<realm>`.

An admin who signs out all sessions of a person at Keycloak also ends their access to the office, until they sign in again.

Any other provider works if it has a discovery document, sends refresh tokens, and gives a new ID token or userinfo with the groups at each refresh. The test tells you. Google Workspace does not work yet.

**A private certificate authority.** If your provider's certificate is from your company's own authority, set `NODE_EXTRA_CA_CERTS` to that authority's PEM file in the environment of the Isomux service, and restart it. Until then the test says that the provider does not answer.

## Get back in

An owner with root on the machine makes a sign-in link with the [admin socket](access-and-invites.md#locked-out-as-owner). It works while company sign-in is on, also for a paused person. Whoever uses it then signs in without a company account, until they connect one.

After you restore a backup or lock the office down, Isomux no longer has the client secret, and nobody can sign in with a company account. Come in with such a link, enter the client secret, test it, and click `Use the new values`. Then each member signs in again.

If the office cannot read its sign-in records, every member is paused and only that link lets an owner in. The page names the files to restore from a backup, or lets you start with empty records.

To turn company sign-in off, clear `Enable company sign-in`. Members use links and email codes again, and a person whom your provider removes later keeps their access. People whom the provider refused stay paused.
