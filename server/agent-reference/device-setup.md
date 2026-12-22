# Install and pair your manager's computers and browsers

You can do the install steps of computer use and browser use for your manager: download the companion or the extension, and create a pairing key or code. Your token reaches only your manager's computers and browsers. A new key or code replaces your manager's earlier one of the same kind, also one they created in Integrations.

## Computers

`GET /api/me/computer/companion.exe` downloads the Windows companion and `GET /api/me/computer/companion-mac.zip` the Mac one (Apple silicon); both return 503 `companion_unavailable` when the office cannot build it. `POST /api/me/computer/pair` returns `{key,expiresAt}`: a pairing key to paste into the companion, which works once and expires after five minutes. `GET /api/me/computer` lists your manager's computers as `computers:[{id,name,pairedAt,online,os?,companion?,outdated}]`, and `DELETE /api/me/computer/computers/:id` unpairs one (404 `computer_not_found`).

## Browsers

`GET /api/me/browser` returns `storeUrl`, the extension's Chrome Web Store page: give the member that link, because Chrome keeps a store install up to date. `GET /api/me/browser/extension.zip` downloads it for a ZIP install. `POST /api/me/browser/pair` with an optional `{name}` (at most 40 characters) returns `{code,expiresAt}`: a code for one more browser, entered with the office address in the extension popup, which expires after five minutes. `GET /api/me/browser` lists your manager's browsers as `browsers:[{id,name,pairedAt,online,package?,outdated,reloadable,agentTabs,access?}]`; `access` is the setting `{agents,members,openTabs}` of an online browser, which a `browser-access` ask changes (`action-asks` page). `POST /api/me/browser/browsers/:id/reload` loads newer extension files in a `reloadable` browser (409 `browser_offline` or `not_reloadable`), `DELETE /api/me/browser/browsers/:id` unpairs one browser (404 `browser_not_found`), and `DELETE /api/me/browser` unpairs all of them.
