# Office sign-in asks

Part of the `action-asks` page: open these steps as an action ask. They change how members sign in to the office. Only an office owner can apply them: the create refuses 403 `member_not_allowed` for any other member. You cannot read these settings. The create refuses 409 `step_done` when the value is already there.

Sign-in by email code: `step` is `{"kind": "email-sign-in", "enabled": true}`, or `false`. Turning it on refuses 409 `mail_not_set_up`, `public_url_needed`, or `own_email_unconfirmed` when the owner you ask did not confirm their own sign-in email.

The office's mail account: `{"kind": "mail-settings", "set": {"port": 465, "tls": "implicit", "from": "office@example.com"}}`, with one or more of these keys. `tls` is `implicit`, `starttls` or `none`. It refuses 409 `mail_not_set_up`, 409 `mail_relay` when the office sends through the Isomux mail relay, and 409 `mail_server_local` for `port` or `tls` when the mail server is on the office's machine. To turn mail off and delete the saved password: `{"kind": "mail-remove"}`.

Company sign-in that is set up: `{"kind": "company-sign-in", "enabled": true}`, or `false`. **Only company accounts**: `{"kind": "company-accounts-only", "on": true}`, or `false`; it refuses 409 `not_on` while company sign-in is off, and 409 `members_without_account`.

Who can sign in with a company account: `{"kind": "company-access", "set": {...}}`. Only the keys you send change:

- `addGroups` and `removeGroups`, lists of group names as the provider sends them (Microsoft Entra: object IDs). To replace the whole list, send `allowedGroups` instead, or `null` for everyone the provider lets in. You cannot see the groups that a whole list drops, so prefer an add or a remove.
- `ownersGroup`: people in this group become owners. `null` for none.
- `autoMembers`: whether new people become members at their first sign-in.
- `newMembers`: what they get, `{"addRooms": ["<room id>"], "removeRooms": [...], "pack": <pack>}`, or `rooms` for the whole list. `pack` is as in a `member-pack` step; `null` is full access.

It refuses 422 `groups_needed` when no group would be left, 409 `everyone_allowed` for a `removeGroups` while everyone can sign in, and 422 `unknown_room` for a room you cannot reach.

Turning company sign-in on refuses 409 `public_url_needed` or `provider_needed` for what is missing; `company-access` refuses 409 `company_not_set_up`. Both refuse 409 `new_values_wait` while new provider values wait for an owner on the settings page.

One member's company account disconnected: `{"kind": "company-account-remove", "username": "<member>"}`. To let a member sign in without a company account: `{"kind": "company-account-mark", "username": "<member>", "on": true}`, or `false` to end that. The mark disconnects their account.

Every company step refuses 409 `records_unreadable` when the office cannot read its company sign-in files.

There is no step for the mail server, account or password, or for the company provider and its test: only an owner changes them, in Settings → Office. Send the owner a link to that page (page `ask-links`).
