# Chrome extension bridge

## Scope and status

Desktop Chrome is the interactive browser. Server screenshot previews remain separate and accept public HTTP(S) sites and office-host pages.

## Member flow and state

The normal route table declares these self-scoped routes. All six require
`cap("device:manage", authenticated)`: a member, or an agent for its manager's
browsers (task 1901f7af). API tokens, runs and apps cannot use them. Owning
another member's office does not select that member's browser.

| Method | Path | Operation |
| --- | --- | --- |
| GET | `/api/me/browser` | Read paired/online state, each paired browser, member label and package version |
| PUT | `/api/me/browser/browsers/:id/access` | Set a browser's Agents setting; a member's browser session only |
| GET | `/api/me/browser/extension.zip` | Download the built extension with attachment/no-store headers |
| POST | `/api/me/browser/pair` | Create a pairing code for one more browser; optional `name` |
| DELETE | `/api/me/browser` | Revoke every browser and end control |
| DELETE | `/api/me/browser/browsers/:id` | Revoke one browser and end its control |
| POST | `/api/me/browser/browsers/:id/reload` | Ask one browser to load its newer extension files |

The server creates a 32-byte random base64url code, valid for five minutes and
one redemption. A new code replaces the member's pending code. Code hashes live
only in memory. The authenticated response contains the code and expiry.
Creating a code leaves live browsers alone. Redemption validates
protocol version, code, current member existence and exact extension Origin,
consumes the code, atomically adds a browser with the new credential hash and
Origin (or renews the one that proves itself, see "Re-pairing the same Chrome"),
then sends the new credential. Other browsers stay connected. A failed send does not restore
the code. The member pairs again after a lost paired response.

`browser-connections.json` holds a version-2 list of browsers per member (see "Several paired browsers"). Version-1 envelopes and legacy flat maps also load. Old headless choices become extension records; valid paired credentials remain usable. Missing or invalid state requires fresh pairing. Redemption preserves unreadable/corrupt source data under a unique `.unavailable-` filename before an atomic replacement, and restores it if the write fails. No raw credentials are saved server-side.

The removed PATCH `/api/me/browser` returns the `/api` JSON 404 (`not_found`), as any unknown `/api` route does. Status no longer reports a backend or selectionRequired. Legacy experimental panel settings are ignored on load and update. The old panel WebSocket commands are ignored; no frames or input callbacks exist. Saved server profile files remain untouched and are never loaded or imported. Pairing never grants a tab automatically.

## Socket and recovery

The extension opens `/browser-extension/ws` on the office host. App host diversion
runs first. The socket has its own dispatch discriminator and cannot enter the
office event stream. The upgrade requires the canonical office Host and exact
`chrome-extension://[a-p]{32}` Origin. Remote configuration requires WSS and an
HTTPS office origin. Loopback HTTP/WS is accepted for isolated local fixtures.
URL credentials, query strings and fragments are refused.

The first frame, within five seconds and at most 4 KiB, is
`{kind: "hello", version: 4, code}` or the same shape with `credential`.
A hello with a code also carries `previous`, the credential the Chrome held for
this office, when it has one (0.11.3 and later; an older office ignores it).
Since 0.7.2 the hello also carries `maxVersion`, the newest protocol the
extension speaks, and the extension takes `paired` and `ready` in any version
from `EXTENSION_MIN_PROTOCOL` to `BROWSER_EXTENSION_PROTOCOL`. The store pushes
the newest extension to every office back to v2026.9.22, which speaks only 4:
the minimum stays 4, and an office that bumps the protocol still takes a
hello with version 4 and answers in the highest version both speak.
The hello also carries `package`, the extension's manifest version (0.4.5 and
later). A `package` that is not one to four dot-separated integers is a bad
hello and is refused before a code is redeemed.
Pairing returns `{kind: "paired", version: 4, credential}` before
`{kind: "ready", version: 4, generation}`. `ready` carries the office's
`package`. Authentication binds the credential
hash to the saved extension Origin. Each credential has at most one live
connection: a new hello replaces it, since a reconnect after a network change
can reach the office before it sees the old socket close.

A fault in one tab never ends the connection or another tab (task f63edd81).
A later message over 8 MiB is parsed and fails only what it belongs to: a
command answer fails that command (the agent gets `action_failed` at once and
the client retires, so Playwright stops retrying). An event goes on without a
request body (`postData`, `postDataEntries`) and with each string cut to 64 KiB
when the cut keeps the string's origin; one still over 8 MiB ends its grant
(task a42c729b).
Page events are most of the traffic, and one TCP connection from a member's
home to a far office can carry as little as 100 KB/s: an answer waits behind
the events sent before it. So the extension's socket, and no other office
socket, takes the permessage-deflate that Chrome offers, and the bridge sets
`maxPostDataSize: 1` on Network.enable, so that no event carries a request body
(Chrome reads 0 as its default) (task 42b421d9).
Since 0.11.2 the extension also filters (`browser-extension/page-events.ts`):
of the Network events it sends only the request, response and end of a request
that loads a page or a frame, and a response with the office marker header, by
which the office learns another office's address. The initiator goes without its
call stack, and the extra info events stay in the browser. Console and log
events stay too, and the extension releases the objects they hold. So the
office's client gets no `console` event and sees no other request; Playwright's
`page.setContent`, which waits for a console event, hangs. There is no limit on
the socket's queue: `bufferedAmount` reads 0 while the system still holds more
than 1 MB, so a real limit needs acknowledgements from the office.
Bun closes the whole socket for a frame over its payload limit (16 MB, counted
after decompression) before
the service sees it, so the extension (0.4.6) sends no frame over 8 MiB (task
694e958e). It cuts an event in the same way, from a copy, and ends that grant
with detach cause `too_large` when it still does not fit. For an answer over
8 MiB it sends `{kind: "result", id, error, tooLarge: <bytes>}`, which the
bridge fails as too large; a `tooLarge` that is not a safe integer over 8 MiB
is a plain failure. The office trim stays for older extensions.
A message that does not parse, or names no grant, ends the connection with a
non-terminal code (1008 or 1000), so the extension reconnects and resends its
offers. `refused` and 4003, which make the extension stop until the member
pairs again, are only for a hello that fails a check, the credential, membership
and unpair. A fault of the office during a good hello logs `hello_error` and
closes with 1008. A refused hello logs `hello_refused` with the failed `check`
(`hello` for a first frame that is not a hello or is too large, `version`,
`origin`, `package`, `code`, `credential` or `member`), one line per check and
minute, with no text from the client. An
event of a grant that fails a check (an invalid popup or child target) ends that
grant; a client that throws on an event retires; a command the socket did not
take fails alone. Each command has a 30-second deadline. The server sends a
ping every 15 seconds and closes control after 45 seconds with no message of
any kind from the extension. The extension has a matching watchdog.
Transient loss reconnects with 1/2/4/8/16/30-second backoff plus small jitter.
A Chrome alarm wakes a suspended extension worker to retry; startup also reads
its saved connection. Chrome may delay alarms; this is recovery, not a timing
guarantee. See the [Chrome alarms API](https://developer.chrome.com/docs/extensions/reference/api/alarms).
Authentication or revocation refusal persists a blocked configuration until the
member pairs again. Deliberate disconnect is a separate persisted disabled flag;
Reconnect cannot clear blocked or unknown-revocation state. No command queue survives disconnection or either restart.
A new connection gets a fresh generation, Playwright object and task assignment.
The server releases every tab offer of the old connection; the extension offers
the ON tabs again (see "Offer resume after a connection loss").

## Out-of-date extensions

Chrome loads the unpacked extension from a folder on disk, and Reload in
`chrome://extensions` reloads those same files. An update therefore means new
files in that folder, then Reload. The service keeps, per credential and in
memory only, the `package` of the last hello, or null for a hello without one
(an extension before 0.4.5). A browser is out of date when that value is null
or older than the office's package, compared part by part as numbers. A browser
not seen since the office started is not out of date.

- `GET /api/me/browser` gives each browser `package` and `outdated`; the
  Browser Use pane names the out-of-date browsers with the download and the
  update steps. A store install gets no notice, here or in the popup (see
  "Store installs").
- The popup compares its own manifest version with `ready.package` and shows
  the same notice, with a link to the office's ZIP. An extension before 0.4.5
  has no such notice.
- The popup reads `manifest.json` from disk with fetch: Chrome serves an
  unpacked extension's files from disk at each read, but runs the manifest it
  loaded. When the file on disk has a newer version, the popup shows Reload
  (`chrome.runtime.reload()`) instead of the download. The popup page itself
  comes from disk, so this works while an older background runs. A failed
  read counts as no newer files.
- The office's `ready` carries `reload: true`. While the office's package is
  newer, the background reads the disk at `ready` and at each ping, and sends
  `{kind: "files", generation, package}` once per newer version and
  connection. The connection keeps the last report, so it ends with the
  connection; a `files` with an invalid package ends the connection.
  `GET /api/me/browser` gives each browser `reloadable`: online, with a
  report newer than its hello package. `POST
  /api/me/browser/browsers/:id/reload` answers 404 `browser_not_found` (also
  for another member's browser), 409 `browser_offline`, 409 `not_reloadable`,
  or 204 after it sends `{kind: "reload", generation}`. The extension reads
  the disk again and reloads only when the files are still newer. A reload is
  only ever the member's click: it ends agent control of every tab.
- The agent `tabs` answer adds `outdatedBrowsers`. The no-offer
  `browser_control_ended` answers add a sentence that names them, and
  `browser_offline` replaces its promise that offers come back with that
  sentence.

## Chrome Web Store

The extension is an Unlisted item of the Isomux LLC publisher (llc@isomux.com):
only the office and the docs link to it. `.github/workflows/extension-release.yml`
runs on `release: published`, once a day, and on a manual dispatch, in the
`chrome-web-store` environment, one run at a time. It builds the extension of
the latest release (never a prerelease) and runs
`scripts/extension-store-release.ts` from the default branch, which reads the
item status through the Chrome Web Store API v2:

- a taken-down item, a staged submission (one a member staged in the
  dashboard), and a rejected or cancelled submission of the same version fail
  the run. A rejected version is not submitted again by itself, because repeated
  policy rejections count against the publisher; a newer version, or a manual
  dispatch with `retry_rejected`, submits;
- a submission in review skips, so the daily run submits a newer version after
  the review ends and the store lags the office by at most one review;
- a version that is not newer than the published one skips;
- otherwise it uploads `dist.zip` and submits it (`DEFAULT_PUBLISH`,
  `blockOnWarnings`).

Isomux Main reads the runs at each tick and tells Isomux PM about a failed one.
The job skips while `vars.CWS_ITEM_ID` is empty. Auth is GitHub OIDC through
Workload Identity Federation (`vars.CWS_WIF_PROVIDER`,
`vars.CWS_SERVICE_ACCOUNT`); there is no key secret.

Permission guard: an update that adds a permission with a new warning turns the
extension off for every member until each one accepts it. The script compares
`permissions`, `host_permissions` and `content_scripts[].matches` of the built
manifest with the manifest at the newest release tag that has the published
version, and fails on any new entry. Optional permissions do not count. A
worker who adds a permission opens a design ask for Nil before the change
merges; after his go, the first upload of that version is a dashboard step.

Never put the store `key` in `browser-extension/manifest.json`: an unpacked
build would then have the store build's id, and the two could not be
installed side by side.

Rollback: roll back to the previous version in the dashboard or with the API's
`rollback` (no review; it discards pending submissions). A forward fix waits
for review again.

The first listing is done once in the dashboard: texts, screenshots, the
privacy tab and the reviewer notes. Single purpose: let the member's own Isomux
office agents act in Chrome tabs that the member offers, or that agents open
when the member turns on Open their own tabs, and send them pages the member
shares. Per permission: `debugger` runs Chrome DevTools Protocol
commands on those tabs only, attached at the member's offer or when an agent
opens a tab the member allows, and detached at Off, expiry or the end of
control; `webNavigation` takes popup ownership from `sourceTabId` only and
collects no history; `activeTab`
lets the popup offer or share the current tab; `scripting` reads the selected
text of the page the member shares (no install warning); `storage`; `alarms` wakes the worker to
reconnect. Remote code: the office's CDP runs in the page
(`Runtime.evaluate`), never in the extension context. Data use: website
content, sent only to the member's own office; Isomux LLC receives nothing.
Privacy policy: `site/browser-extension-privacy.html`. Microsoft's Playwright
MCP Bridge has the same shape.

### Store installs (task 328ef745)

A store build updates through Chrome, so the ZIP and Reload steps are wrong
for it. The background reads `chrome.management.getSelf().installType` once
per worker start, before the first socket, and the hello adds
`install: "store"` for any value other than `"development"` (an unpacked or
ZIP install). The check needs no store id. The service keeps the flag per
credential for this server run, as it keeps `package`; any other `install` value is ignored, not refused.
`GET /api/me/browser` gives each browser `store`, and `outdatedBrowsers`
tells the session which are store installs. The store lags each office release
by one review, so a store browser can be out of date for days, and the member
can do nothing about it: the Browser Use pane and the popup show no notice
(task 40e8b78a). Only a refused step says that the store updates it: the agent
errors and the Apply refusal of a `browser-access` ask.

`CHROME_WEB_STORE_URL` in `shared/browser-extension-protocol.ts` is the
listing. While it is not null, status and `ready` carry `storeUrl`. The
pane's setup then shows the store install, and a closed fold under it holds
the ZIP steps and the move from a ZIP install: install from the store, pair
it, remove the old copy and unpair it. Without a listing the ZIP steps are the
only ones and show open.
Pairing is bound to the Origin, so a store install is a new browser. The
popup of an unpacked install links the listing; before a `ready`, it has
only the built-in constant. `validStoreUrl` checks the constant and the
office's value (https, host `chromewebstore.google.com`, path `/detail/`);
the extension ignores an invalid one.

## Public Playwright seam and ownership

A popup can close while an action completes. A closed-target click error is
recoverable only after the bridge received its mouse release and the page closed;
a close on mouse-down still fails. The session checks the grant again and reads
metadata from the selected parent, without replaying input. A page that closes
during the metadata read triggers the same bounded selection check. Text, snapshot
and screenshot payloads use that selected page. Other action or read errors remain
failures.

Pinned Playwright 1.66.1 runs inside the Bun office process. The public
`chromium.connectOverCDP(transport, { noDefaults: true })` overload connects
directly to an authorized assignment through `browser-extension-transport.ts`.
There is no agent CDP HTTP/WS endpoint, private Playwright patch or Node child.
The public seam avoids the bundled WebSocket client's rejection of Bun's HTTP
101 upgrade observed on 2026-09-19. The real extension uses outbound WebSocket.

Each action reads the current manager id from the agent record. Assignments,
commands, results and events require that the paired member is that exact
manager, still exists, and can access the agent's current room. An All agents
offer instead requires that the credential still belongs to the member who
offered it, that this member still exists, and that this member can access the
agent's current room. Mutation hooks actively revalidate;
heartbeat is a backstop. The latest chat speaker never supplies browser identity.

Each individual agent has at most one exclusive offer; Only my agents offers share access among currently eligible agents of the paired owner, and All agents offers among every agent in a room the owner can access. Root discovery exposes only that assignment's
main tab and related popups. Profile-level cookie, storage, context and arbitrary
root CDP commands fail. Synthetic browser sessions retain the same restricted
view. `noDefaults` preserves the desktop profile's settings. Page commands use
an explicit allowlist; iframe child sessions must come from an owned debugger
attachment. Same-origin frames use their page session; cross-origin frames use
flattened child sessions.

Popup ownership comes only from
`webNavigation.onCreatedNavigationTarget.sourceTabId -> tabId`. The extension
rejects unrelated source tabs before retaining or transmitting event data. Only
the current leaf of an owned chain can acquire the next popup. The extension
stores explicit parent links and rechecks ownership after each async attach step.
On 2026-09-19, the local Chrome fixture showed `tabs.onCreated.openerTabId`
pointing to the active setup tab even though CDP identified the assigned main
page as the true opener. Parent-scoped CDP page auto-attach emitted no target.
PM approved `webNavigation` for the exact source/target event. Chrome documents
its permission warning as `Read your browsing history`. The extension does not
request `history`, collect history, or correlate tabs by focus, time or URL.
See [the event API](https://developer.chrome.com/docs/extensions/reference/api/webNavigation)
and [Chrome permissions](https://developer.chrome.com/docs/extensions/reference/permissions-list).
 Siblings and
foreign openers cannot acquire control. The chain has a sanity ceiling of eight
popups. Each popup has a separate debugger attachment and synthetic CDP session;
the server checks its opener again before exposing it to Playwright. Actions use
the leaf popup, then return to its retained opener when it closes. Main pages stay
open for OAuth return. Ending one assignment detaches its whole chain without
closing any page or releasing an unrelated grant.

## Action contract and errors

`POST /api/agents/:id/browser` keeps its existing actions and screenshot-card
shape. `preview-url` is unchanged. The extension uses the actual desktop viewport;
it does not apply the headless viewport or download policy. One exception (task
d376e203): a tab the agent opened, and the pages its site opens, is measured
before every action but `goto` until it is emulated. When `innerWidth` is under
200 or `innerHeight` under 100 (`VIEWPORT_FLOOR`), the session calls
`page.setViewportSize` with 1280x720 (`EMULATED_VIEWPORT`; one
`Emulation.setDeviceMetricsOverride`, no `Browser.*` command) and logs
`viewport_emulated` with the measured size and `visibilityState`. Measuring
before reads too keeps a snapshot and the click after it on one layout. The
measure is best effort, bounded as a read's title (`PAGE_ANSWER_MS`): a read on
a page that does not answer fails there with `page_unanswered`; any other
stall or error (a navigation that replaces the document) logs
`viewport_unmeasured` and the action runs without emulation. The
incident was Windows Chrome with the Agents window probably minimized: clicks
"outside the viewport", viewport screenshots failing while full-page ones
worked. Linux keeps a strip window at least 143 px high (inner 57 px) and a
minimized window at its old size, so the 0 px case is unchecked; the log line
is the evidence for the next one. The override lasts until the grant ends,
since the debugger stays attached across clients: the page renders at device
scale 1, its `screen` size changes mid-session (a bot-detection signal), and
it keeps the 1280x720 layout after the member restores the window. An offered
tab is the member's own and is never emulated. Desktop localhost
means the member's computer. Upload uses the byte-payload workflow below.
`close` means detach and leave the page open. Extension control
uses the fixed per-offer expiry selected in the popup, defaulting to Never.
Expiry detaches control and leaves the real page open; actions do not extend it.

Chrome on Windows draws a background tab about once a second, so an agent's
work on a tab that is not the active tab of the Agents window would crawl
(task 9db104c5). Chrome can also leave a screenshot of a hidden tab
unanswered while no other tab draws, for example with the office
Integrations page in front (Chrome 151 under Xvfb, task c04479de). A
screencast makes Chrome draw the tab, so the bridge
(`server/browser-extension-connection.ts`) keeps a 16 px screencast on a page
(the tab or a popup) from just before each client command on it or its
frames until 1 s after Chrome settles the last one (its answer, a drop or
the client's retirement). A page session has one screencast, so the
commands share a draw lease per page; a debugger reattach ends it, and the
next command starts it again. No tab or window moves. Only extensions from
0.7.2 accept the screencast commands, so the bridge sends none to an older
one; a refused one is logged as `draw_kick_failed` and changes nothing. A
page that animates on its own between agent commands still draws slowly
until the next command. The bridge never sends a capture of its own:
Chrome saves and restores the tab's emulation around each capture with a
clip, so two in flight leave the tab frozen at the capture's scroll
position, then empty, in the member's window until the debugger detaches
(task f6dc01e6). Only the office sends the two screencast commands: a
client cannot, the extension forces the start's size and refuses them on a
frame session, and the bridge relays no screencast event. A capture still
unanswered after 300 ms is logged as `capture_slow`.

Stable extension errors are `browser_not_paired`, `browser_offline`,
`browser_control_ended`, `action_timeout`, and `action_failed`. Control loss, an action timeout or revocation
can leave a side effect with an unknown outcome. The server never retries it.
Invalid requests return `invalid_request`; missing offers return `browser_control_ended`.

## Evidence and checks

Slice 1 proved real Chrome attachment and form/text/snapshot/click/screenshot
through the public seam, assigned-only discovery, no replay after connection
loss, and detach leaving pages open. The slice-2 opt-in real-extension test uses
the actual office routes and isolated member/profile state, two task agents
on shared popup offers (each action names its tab), frames, popup return, screenshot action, revocation, and a short injected action
deadline. The fixture asserts the unchanged 30-second production default. Unit and route tests
cover code expiry/reuse/hash persistence, restart, Origin and app-host exclusion,
credential separation, active access loss, popup ownership and stale generations.
Gate logs identify the committed hash and results; no Windows or real-site
acceptance is inferred from Linux fixtures. No account mutation is a test step.

Build: `bun run build:extension`; output: `browser-extension/dist/` and
`browser-extension/dist.zip` (ignored). `scripts/build.sh` invokes the builder,
so normal install/update builds produce the package. The builder removes its
staging directory, bundles the background and popup scripts, writes a fixed
allowlist, writes a deterministic stored-entry ZIP and atomically replaces the
archive. No customer-side archive tool or new dependency is needed. The route
fails closed when the archive is missing. It uses existing self authentication,
app-host diversion and the ordinary safe-GET/no-CORS boundary.

The bundles carry only the `browser.*` catalog keys, so other copy changes do
not change the build; `browser-extension/i18n.ts` types the extension's keys
to match. The bundles have no whitespace, and the builder writes the copied
files as prettier formats them, so the prettier pass at the merge does not
change the build (Bun keeps some source layout in its output). A prettier
upgrade in `bun.lock` can change the copied files, like a Bun upgrade can
change the bundles, and then needs a new version. A different build needs a new manifest version, because the popup
and the office compare only the version. `browser-extension/dist-fingerprint.json`
records the version and the sha256 of `dist.zip`, and
`scripts/build-browser-extension.test.ts` fails when a fresh build differs from
it. After a change, raise the version and run `bun run build:extension --record`,
which refuses a version lower than the branch's record, and a new build under
a version that is not higher than the record on `main`. So a second review
round can re-record the branch's new version. A reviewer refuses a diff that
changes the recorded hash but not the version, with one exception: a Bun or
prettier upgrade that changes only how the bundles are printed (number
literals, parentheses), not what they do, keeps the version, so users are not
asked to update for nothing. Then write the new sha256 into the record by hand.

`connection.html` is both the options page and actual toolbar action popup.
Only that exact extension URL and runtime id can call the background UI API.
The UI API never returns raw credentials/codes. It accepts an HTTPS office
origin (loopback HTTP for isolated fixtures), derives the socket path and rejects
credentials, paths, query and fragment. The popup adds a missing scheme before
it sends the address (`officeAddress`): `http://` on a loopback host, else
`https://`. For an address that is still not valid, it sends nothing and shows
an example under the field. State polls only while the popup or
settings pane is open. The Agent control switch applies to the current tab and selected scope;
Off names its current assignment and generation. Off cancels local ownership, detaches and sends the existing
`detached` event; the server revalidates ownership before release. No audio or
media command is sent. The badge shows ON only on owned tabs. Other tabs have no badge; connection state appears in the popup.

Generation-bound `metadata` frames contain the current member id/name and
eligible and assigned agent ids/names, never page URLs/titles. Server display sanitization is
centralized in `browser-extension-display.ts`. Record mutation/heartbeat refreshes
metadata; assignment/connection end clears the extension display. Names render
as text. The authenticated generation-bound `unpair` frame revokes only the
current socket member's credential hash and Origin, acknowledges with `unpaired`,
then closes. Lost acknowledgements show an unknown result; the office's
Integrations → Browser Use tab is authoritative. Offline revocation is done there.
Run the opt-in office check with:

```
systemd-run --user --scope -p MemoryMax=2G timeout 300s xvfb-run -a env ISOMUX_TEST_BROWSER_EXTENSION=1 bun test server/browser-extension-office.live.test.ts
```

## Slice 3 review artifacts

The handoff copy inventory records all new/replaced English catalog strings,
rare errors, manifest/badge labels, documentation and browser system-prompt text
verbatim for Nil. The live fixture loads the downloaded ZIP rather than a source
directory and preserves settings/action-popup screenshots with sanitized
functional evidence. It uses the existing isolated production office fixture,
not a second server implementation. Packaged bytes, route boundaries, member
eligibility, exact extension sender, generation checks, deliberate disconnect,
terminal refusal and unknown unpair outcomes have focused tests. Runtime gates
are recorded on the committed handoff hash; no full CI is run between slices.

Chrome's `Read your browsing history` warning is documented in the installation
flow. Unpacked extension updates need download/extract/Reload in Chrome; office
updates produce the package automatically. Windows lag and site/account behavior
are not established by local Linux tests.

## Prior art

The BrowserModel, ExtensionProtocolV2 and CDPRelayServer of Playwright 1.65
informed the restricted adapter. References:
[Playwright relay](https://github.com/microsoft/playwright/blob/v1.65.1/packages/playwright-core/src/tools/mcp/cdpRelay.ts),
[Chrome debugger API](https://developer.chrome.com/docs/extensions/reference/api/debugger),
[CDP extension loader](https://chromedevtools.github.io/devtools-protocol/tot/Extensions/).


### Background interaction correction (2026-09-19)

A raw Chrome reproduction showed that a hidden task tab could navigate and
fill, but a normal Playwright locator click waited indefinitely for animation
frames during its stability check. The previous launch-based fixture supplied
Playwright focus emulation and masked this difference. With `noDefaults: true`,
Playwright before 1.66 omits that default override.

The extension now enables `Emulation.setFocusEmulationEnabled` on the exact
owned root/popup attachment and rechecks ownership after the await. Release
explicitly disables it before debugger detach. Since 1.66, Playwright also
enables it when a client attaches. The extension keeps its own call: after a
debugger recovery it attaches again under the same client, which is not
expected to send the command again. `browser-extension/background.test.ts`
covers the extension's call; the live test passes without it. The real active
tab and window stay unchanged; released pages remain open. Native CDP input itself can leave
`document.hasFocus()` true on a hidden tab, so release does not promise that
property becomes false. The regression checks hidden visibility, debugger
detachment, retained pages and unchanged active tab/window instead.

Approved focus fix: `5f3d20a767e9f29e9f33e304e3ec409e8feaeeee`.
`server/browser-extension-background.live.test.ts` is the opt-in raw-Chrome
regression. Final evidence: `/tmp/isomux-background-proof-5bOWKQ/evidence.json`;
one live pass with 42 assertions. This proves background locator clicks on the
fixture, not YouTube audio playback. The separate legacy-panel fix at
`28e85f81` derives panel availability from the manager's current backend and
blocks headless watch/input for Desktop Chrome, including stale deliveries.


## Explicit tab offers (2026-09-19)

Protocol 4 and extension 0.4.0 require an explicit scope and per-offer expiry choice. Older protocol
versions fail before pairing or control. Update and reload the unpacked extension;
all tab offers must then be made again.

The popup captures the active tab in its current window using `activeTab`.
On Allow, the popup checks that anchor again. The worker fetches the exact tab id
and requires an active HTTP(S) tab in that window. It reserves
the tab and, for an individual offer, the agent locally, then sends a generation-bound `offer` with a random
assignment id and explicit scope. The server checks the current paired owner and individual agent access,
reserves the assignment, and sends `attach` for that id. The worker attaches only the
locally reserved tab and returns its target. The server validates the target and
access again before returning `offered`. No unrelated URL or title is sent.

Pending offers reserve the same identities as active offers. Off makes the local
assignment unusable before waiting for debugger cleanup and sends `detached` to
reject server work. Late attach results cannot restore the offer. Cleanup includes
focus emulation and the exact popup chain. The popup shows offering/revoking states.
The server publishes sanitized current eligible agent names over the same socket.
There is no new HTTP route. The Playwright transport consumes an existing offered
target; Target.createTarget is refused and the session never calls newPage.


## Server-file attachments

The browser action `{action: "upload", selector: "input#attachment", path: "/absolute/server/file.png"}` selects one regular server file, up to 100 MiB (`MAX_BROWSER_UPLOAD_BYTES`), in one matching file input. `openBrowserUpload` (`server/browser-upload.ts`) checks the requested and resolved paths with the shared sensitive-file policy, opens the resolved file once, checks the descriptor type and size, and reads it in order in chunks of 3 MiB. A file that yields more or fewer bytes than its size at the open fails the action. The page gets a sanitized basename, the MIME type and the bytes, never the server path. Unknown MIME types use `application/octet-stream`.

One Playwright command carries its arguments as base64 in one Runtime command, and one extension frame holds at most 8 MiB (`EXTENSION_MAX_BYTES`); an office frame over it closes the extension's socket and ends every grant. So the session sends the file in chunks, each in its own Runtime command, in the page's main world: it resolves the file input (a label's control too) into a page-side list, adds each chunk to that list, then builds the `File`, sets `input.files` and fires `input` and `change`, as Playwright's `setInputFiles` does. The input's files change only after all bytes arrived: a transfer cut by a timeout, a release or a size mismatch leaves `input.files` as it was and fires no event. A page script that patches the page's own builtins can see the chunks, which the page receives anyway at the end. No desktop-path `DOM.setFileInputFiles` command, extension change or new permission is needed.

The file opens after the ownership checks, so a missing, offline or unoffered tab fails before it is touched; the action checks its grant again before each chunk. The element check keeps the normal action deadline; the transfer adds 600 ms per started MiB (`browserUploadExtraMs`), 60 s at the cap, so the largest upload answers before the front door's 120 s idle cut. A slower link than about 1.7 MiB/s times a large upload out. Release and disconnect keep the existing unknown-outcome and no-replay behavior.

Success adds `uploaded: {name, mimeType, size}` to url/title. Invalid paths, non-regular/unreadable/oversized/sensitive files return `invalid_request`; selector/input failures use the existing action error behavior. The action replaces one input’s selection and does not press a submit button. The site can start an upload on its input/change event. Directory and multiple-file selection are not supported by this action.


## Page-file downloads (extension 0.10.6, task 2d5e9bc6)

The browser action `{action: "download", path, url?}` saves a file the page fetches to the server path the agent names, never to a name from the page. `prepareBrowserDownload` (`server/browser-download.ts`) runs before the page fetches anything: the write policy on the path and on the real folder plus the name, the folder exists, and nothing (a dangling link too) is at the path. A refusal is `invalid_request`.

The page runs `fetch` in its main world with its own cookies: `url` resolved against the page, or the page's own URL from the cache (`force-cache`), so a tab that shows a PDF gives the bytes it shows. The page keeps the bytes and stops past the 100 MiB cap; the session pulls them in 3 MiB chunks, one Runtime command each. The server is the authority on size: a reported size over the cap is refused before the first pull, each chunk must have exactly the length asked for, and the total must match. The office holds one chunk at a time: `DownloadFile` (`server/download-file.ts`) writes each chunk to `.isomux-download-<random>` in the real folder and at the end links it at the path, which never replaces an entry; the temp file is always removed. On a runner host the runner's `file-write` entry does the same as the agent user, with the bytes as its body. A failed fetch, a size mismatch or a taken path at the link is `action_failed`, with no file. The deadline adds the transfer time of a file at the cap (60 s), because the size is known only after the fetch. Success adds `downloaded: {path, size, mimeType}`; the type is the response's `type/subtype` when it is a plain token, else `application/octet-stream`.

Chrome detaches the debugger with `target_closed` each time a tab loads a PDF: the viewer swaps the renderer and keeps the page target. An owned root or adopted popup goes through the debugger recovery, so the action in flight reports the unknown outcome and the next one works. A popup that loads a PDF while the extension sets it up (a link that opens a PDF in a popup) used to fail its setup and be dropped. Now `debuggerDetached` marks such a popup (no `targetId` yet, reason `target_closed`) as swapped, and its setup runs again when Chrome still has the tab, within `BROWSER_REATTACH_MS`. The decision waits for the tab lookup, because the failed command can come before the detach event. Any other reason, or a closed tab, drops the popup as before; the root grant stays.

A popup's debugger recovery is the popup's (task cab1be8b). Its `recovering` event names the popup (`params.sessionId`; `{}` for the root). A recovery that fails (the attach, or `BROWSER_REATTACH_MS`), or a popup that leaves while it recovers (its opener closed), drops the popup and the pages under it with `popupDetached` and then ends the recovery at the office with `recovered`; the root grant stays. The office still puts the whole grant in recovering, but bounds a popup's recovery at `2 * BROWSER_REATTACH_MS`, after the extension's own timer. `popup` and `popupDetached` events count during a recovery, so the office and the extension agree on the leaf.

## Script contexts for a later client

Chrome reports a page's existing script contexts only at the first `Runtime.enable` on a debugger session. A later client of the same grant (a retire, or another agent on an All grant) gets no report, and Playwright's main-world evaluation then waits for a context that never comes. The bridge keeps, per CDP session (the tab's, a child frame's or a popup's), the live default contexts from Chrome's own `Runtime.executionContextCreated` events, with or without a client, and drops them on `executionContextDestroyed`, `executionContextsCleared`, the session's detach and a debugger recovery. When Chrome answers a client's `Runtime.enable`, the bridge sends that client, right after the result, each stored context of that session that the client did not already get, exactly as Chrome sent it. Chrome sends no Runtime event before the first enable on a debugger session, so the first client, also after a recovery, gets Chrome's own reports only. A failed enable gets none. Context ids and world names stay out of every log.

## Per-offer expiry

The popup offers Never, 15 minutes, 1 hour and 4 hours. Each new offer defaults to Never. The picker stays disabled while an offer is pending, ON or revoking; it resets only after ownership is gone. Established grants show Never or the authoritative deadline formatted in Chrome’s local time.

Protocol 4 requires `durationMinutes` to be exactly 0, 15, 60 or 240. The server starts the deadline after attachment succeeds, installs one identity-bound assignment timer, then sends `offered` with `durationMinutes` and `expiresAt`. Never uses null and no timer; timed grants use an absolute epoch-millisecond deadline. Metadata and popup state carry that same pair. Missing or inconsistent pairs fail closed. Metadata lists established targets only, so a pending offer is never cancelled by an earlier empty list.

The bridge releases expired ownership through the normal detach path, including before the first browser action and while work is pending. Ownership checks also enforce the deadline if timer delivery is delayed. Release cancels the timer; a late callback cannot revoke a replacement grant. Actions never reset the deadline. There is no hidden idle timer. Off, close, access loss, disconnect and reload still release grants and never replay work. A resumed offer keeps its first deadline.

Protocol 3 and older extensions are refused before offer handling. Update/reload the extension and offer tabs again after deployment; an old extension that stored terminal refusal may require pairing again. A resume after a connection loss keeps the deadline of the first offer, Never included.


## Offer resume after a connection loss

An office restart or a lost socket drops every bridge object; the server keeps no grants. The extension keeps them instead (task 2c1c81ff). `ready` carries `offerResume:true`, and `offered` then carries `offerOrigin`, the origin pinned at the offer.

The extension writes each offer to its resume list when the offer turns ON, with its office, id, tab, scope, agent, duration, `expiresAt` and `offerOrigin`, in `chrome.storage.session`, which survives a worker restart and is cleared by an extension reload or a Chrome restart. Thus a worker that Chrome stops without a close (a crash, a forced kill) leaves its ON offers to the next worker (extension 0.4.7, task 416df5d8). At a close that the member did not ask for (no disconnect, pairing, unpair or refusal), the extension detaches each tab and keeps the list; a terminal close deletes its ON offers. At the next `ready` with `offerResume`, it puts each one in its tabs as offering, before a popup offer or metadata can take the tab, and sends the same `offer` with `expiresAt` and `offerOrigin` added. The office's accepting `offered` answer keeps the entry with the answered deadline; a refusal, the member's Off or any other end of the offer deletes it; a second loss during the resume keeps it. A stopped worker's debugger sessions stay attached, and Chrome refuses a new attach to those tabs, so a new worker first detaches every tab (a detach of a tab the extension did not attach fails and changes nothing) and clears its badge. The popup lists the waiting offers as offering while the office is away, and Off removes one. A `ready` without `offerResume` clears the list. Disconnect, pairing, unpairing and a refusal clear it too.

The server accepts a resume only with both fields, an `offerOrigin` that is its own http(s) origin, and a deadline with `0 <=> null` and `now < expiresAt <= now + duration`. It judges expiry by its own clock. A refused resume gets `offered` with an error and the socket stays open; a close would start the same resume again. A resumed offer keeps the deadline and the pin, so a tab that moved onto an office page during the outage starts behind the gate. The target handle stays the same (see "All grants and explicit targets"). Popups and in-flight commands do not resume.

## Action timeout and command settlement

Desktop Chrome action timeouts preserve the offered assignment, its deadline and ON badge. Playwright receives the operation deadline; a separate watchdog runs one second later so normal TimeoutError cancellation can settle first. Both return action_timeout with unknown-outcome guidance. A timeout never proves that an already-dispatched Chrome command stopped.

The per-grant caller queue checks the grant's action fence before dispatch. The fence is part of the grant's state (`GrantState` in `browser-extension-grant.ts`) and exists only while a client is attached: a client close, a retire, a debugger recovery or a release ends it with its ceiling. A timed-out operation and its pending CDP commands must settle before a different action runs, until the fence ceiling (`FENCE_CEILING_MS`, 30 s). A one-second cleanup wait bounds the response; if work remains, subsequent calls return action_timeout with a still-settling message and dispatch nothing. Chrome does not answer a command that was in flight on a frame session that detached, so a frame or popup session that ends takes the frames nested in it and their pending commands with it (log `session_detached`; task bb64ddbd). If the work has not settled at the ceiling, the office retires the grant's CDP client: the bridge rejects and drops the grant's pending commands, closes the client and keeps the grant. The next action attaches a new client. A dropped command can still reach Chrome while that action runs. A Playwright wait without its own timeout (a title read, a `Locator.count`) is bounded by the action deadline. A timeout of such a wait, or a watchdog timeout, also retires the client once the work settles, because the client then waits for a frame context that it will not see again. A read (`text`, `snapshot`, `screenshot`) or a `goto` that loaded waits at most `PAGE_ANSWER_MS` (5 s) for its title read when no command is in flight at that point: Playwright reads the title in its own isolated world and ignores a failed `Page.createIsolatedWorld`, so that wait would never end (task 6950c897). The logged-in facebook.com and LinkedIn stalls were a tab activated from a prerender (below). The action returns `action_failed` with a reason and retires the client at once (cause `page_unanswered`), with no fence, since nothing is in flight. A selector probe (see Click) with no answer and no command in flight retires the client the same way. A wait with a command in flight, and the title read after an input, keep the deadline. Every `client_retired` line carries `isolatedWorld` (`none`, `ok` or `error`: the result of `Page.createIsolatedWorld` for the main frame), `utilityContext` and `mainContext` (whether the client got that world's context and the default one for the main frame; for a later client, `mainContext` comes from the bridge, see "Script contexts for a later client"), and `mainFrameMoved` (the main frame id is not the tab's target id). A generic `action_failed` logs `{reason: "action_failed", action, errorName, errorClass}`, never the message. A `goto` net error returns its `net::ERR_*` code only, after Chrome commits its error page (at most `ERROR_PAGE_COMMIT_MS`, 1 s; none for `net::ERR_ABORTED`): that commit interrupted a goto sent at once (task 6bc36bc6). A leave from an office page waits for it the same way. A `goto` that a navigation the page started interrupts (Playwright: "interrupted by another navigation", for example a late client redirect or the load of an earlier click) loads once more in the time left of the same action, and logs `goto_retried`; a second interrupt, or a first one with no time left, returns `action_failed` with its own message and logs `errorClass: navigation_interrupted` with `retried` (task 05f10c78). Beyond that goto, there is no command retry or replay. Off, expiry and actual connection loss still release the grant; after a connection loss the extension can resume the offer, never its commands. Individual access loss releases an individual grant; on All it rejects that caller while preserving other eligible callers.

For goto only, the bridge sends Page.stopLoading to the assignment’s owned root or active popup, then drains the original navigation command. Fill uses Runtime checks and Input.insertText; click uses Runtime/DOM checks and Input.dispatchMouseEvent; press uses Input.dispatchKeyEvent; payload upload uses Runtime.callFunctionOn. These commands have no generic cancellation claim: they remain fenced until their actual result, ownership loss or the ceiling. A command whose response deadline expires remains a tombstone; its late response resolves the barrier and is not delivered twice to Playwright. At `FENCE_CEILING_MS` after its own timeout, an unanswered command retires the client as above. A retained client disconnect does not revoke the user offer, and replacement clients cannot attach over pending commands.

Page.stopLoading, introduced in extension 0.3.1, remains on the owned-page allowlist in protocol 4. Update the extension with the server for navigation cleanup. Logs contain action kind, deadline winner, elapsed time, assignment/generation, pending count, settlement/release state, the CDP method and session (main, popup or child frame) of a timed-out or dropped command, and the check that refused a not-sent action, never selectors, text, URLs, file contents or CDP payloads. `connection_opened` names the generation, `auth` (`code` or `credential`) and the extension package; `connection_ended` names its cause (`socket_closed` with the close code, `pong_overdue` with `msSinceLastMessage`, `bad_message`, `receive_error`, `too_large`, `refused`, `unpaired`, `revoked`, `member_removed`, `send_failed`). `too_large` lines and the causes carry the message size and its kind, id and CDP method only; an event's `too_large` line adds `action` (`trimmed` or `ended`), and one for an answer the extension reported adds `source: "extension"`. `grant_started` names the assignment, its `controlSession` and `resumed`. `command_timed_out` and `grant_released` have `receivedBytes`, the uncompressed bytes of the grant's events and answers so far; bytes that arrive after the release are not counted. `grant_released` splits them in `receivedBy`: the 8 largest CDP methods, with all answers as `answers`, each as `[messages, bytes]`. A name that is not a CDP method, and each new name after the first 200, counts as `other`. Every `grant_released` names its `cause`: `extension_detached` adds `extensionCause`, the extension's detach cause (`off`, `office`, `offer_refused`, `metadata`, `recovery_failed`, `debugger_detached`, `too_large`), and `offer_failed` adds `stage` (`attach`, `target`, `start`) and `attachReason`, the extension's attach failure (`already_attached`, `tab_unavailable`, `unanswered`, `ended`, `attach_failed`). Either detail is logged only when it is a value from its list.

The extension popup masks pairing codes by default. Show/Hide explicitly reveals or masks the field; opening the pairing form, submitting it or closing the popup masks it again. The same behavior applies to initial and replacement pairing.

The popup keeps what the member types into the pairing form (office and code) in `chrome.storage.session`, in memory only, and fills it back in when the popup opens again; `browser-extension/pairing-draft.ts` holds it. The popup is its only writer. Submitting does not clear it or the code field. On the office's `paired` acknowledgement the worker records the confirmed code under its own session key; a draft or field holding that code then reads as empty, and a code typed since stays. A browser restart drops both.

## All grants and explicit targets (protocol 4 / extension 0.4.0)

Offers carry `scope:{kind:"all"}` or `scope:{kind:"agent",agentId}`. Popup default is All, with Office connection and Agent control sections. Metadata and acknowledgement validate the exact scope and expiry. Older peers fail closed. Reload requires re-offer; pairing data is preserved.

### All agents offers (extension 0.4.8, task d4224f2f)

The popup labels `{kind:"all"}` **Only my agents** (the default; the agents the member manages, as before) and offers `{kind:"office"}` as **All agents**: every agent in a room the member can access, whoever manages it (`mayReachExtension` in `server/isomux-office.ts`; `mayUseExtension` adds that the member manages the agent). `ready` carries `officeScope: true`, and the popup shows All agents only on a connection whose `ready` had it, so a newer extension on an older office keeps today's choices. Individual offers stay for the agents the member manages; `metadata.agents` is unchanged.

An agent sees the office offers of every live connection whose member reaches it, next to its manager's offers; `tabs` entries add `member`, the offering member's name. An agent with no manager sees office offers only. Reach is live: when the offering member loses the agent's room, the agent loses the tab while the offer stays for the others, as an Only my agents offer does when its member loses a room. `close` by any agent ends the offer for every agent. A command that the bridge refuses before its first await answers a microtask later: it runs inside the Playwright client's own send, which records its callback only when that send returns.

`tabs` returns accessible established grants with an opaque target handle, scope and cached title/URL hints from owned target admission. It sends no page commands, so a busy grant does not block discovery or another grant. Handles never reuse Chrome IDs. A handle is derived from the browser credential and the extension's assignment id, so a new offer gets a new handle and a resumed offer keeps its own. Explicit target selection rechecks current access at queue entry and dispatch. Unqualified routing prefers an individual offer, then a sole All offer; multiple All grants return `browser_target_required` with no page metadata or dispatch.

Queues and timeout recovery belong to the generation/assignment, not an agent. A Playwright peer has one immutable actor. At an actor change, the prior operation and pending commands must settle (or reach the ceiling) before its retained client closes and a new client attaches to the same grant. A close that waits on Chrome gets one second; then the client's transport closes. Delayed retired peer commands/results/close cannot affect the replacement. Access loss rejects that caller without revoking an All grant for other eligible callers. Off, expiry, close and connection loss release the grant and its popup chain once for everyone. No automatic replay or transfer API exists; a resume after a connection loss is a new grant on the same tab, without its popups.

Navigation status events refresh badges only for locally tracked roots and admitted popups. Every badge write rechecks current ON ownership after earlier awaits; Off and cleanup cannot leave a stale ON badge. Untracked tab updates are ignored without reading URL/title.

## Frame reads and clicks (extension 0.4.1)

The isolated 2026-09-21 probe showed two independent defects: main-body text/ARIA omits child documents, and denying `DOM.getFrameOwner` makes Playwright frame clicks time out during hit testing. Allowing that one command fixed same-origin and cross-origin clicks. The matching AWS production cause remains an inference until member acceptance. Existing frame fills did not exercise click hit testing.

`DOM.getFrameOwner` uses the existing exact grant/session authorization and Chrome page-session frame scope. It cannot select another target. No protocol, permission or arbitrary target-discovery expansion. Package 0.4.1 must accompany the server fix.

`browser-frames.ts` reads public `Frame` objects, root first and depth-first children, with labeled numeric `framePath` sections, one existing character budget, 64 documents and eight child levels. A child read that fails prints a content-free marker that names the class only: no answer in time (each child gets at most 1.5 s; read the frame alone with `framePath`, which gets the whole budget), the frame closed or navigated, or another failure. Optional `framePath` on element actions resolves current `childFrames()` indices, then a strict public `Frame.locator`; missing paths fail before mutation. Paths are transient hints. No frame registry or internal selector contract. All calls retain the grant-level queue, actor access and recovery fence.

### Cross-site frames across agent clients (2026-10-25)

Seen 2026-10-25 on the Contabo panel: the page and its iframe were blank for the member and every read. Chrome keeps auto-attach with `waitForDebuggerOnStart` on for the whole debugger attachment, after the agent's Playwright client has left (session end, timeout, actor change). A cross-site frame that starts then waits for a resume no client sends. Chrome also announces an auto-attached frame once per debugger session, and the root `Page.getFrameTree` omits remote frames, so a later client never learned an earlier cross-site frame.

The bridge fixes both with no extension change. It resumes a waiting frame (`Runtime.runIfWaitingForDebugger`, outside the action fence, as the draw lease's screencast) that attaches with no client connected, and at a retained client's close each frame that client left waiting. It keeps Chrome's attach `targetInfo` per frame and, as Chrome does, gives a client a frame attach only after that client's `Target.setAutoAttach` on the parent session returned: an earlier or held frame is announced in the same step as that result, once per client. Playwright places the frame by `parentFrameId`. The opt-in live case "a cross-site frame stays readable and rendered across agent client sessions" in `server/browser-extension-reads.live.test.ts` covers both.

### Dedicated workers (task 53425c48, 2026-12-09)

Chrome (seen on 151 and 158) pauses a dedicated worker at its start when auto-attach has `waitForDebuggerOnStart`, also when the filter excludes workers, and then sends no attach for it, so the worker never runs (a page that waits on it hangs, for example an image editor). The extension's auto-attach filter therefore takes workers, and the extension resumes each worker (`Runtime.runIfWaitingForDebugger`), then detaches it; the office never sees them.

### A tab activated from a prerender (task 69602671, 2026-10-27)

Chrome prerenders a page it expects the member to open, for example a site they often type in the omnibox, or a link with a speculation rule. When the tab shows that page, its main frame id is no longer its target id. Playwright up to 1.65 finds the main frame by the page's target id, so it never sets the page up: `url()` is empty and every read waits (microsoft/playwright#41397, closed as not planned). 1.66.1 finds it by the frame tree: on a plain CDP connection to real Chrome it reads, clicks and navigates such a tab. The bridge keeps the main frame id all the same: the office gate, the script-context tracking and the opener of a popup need it. An attached debugger turns prerendering off, so the id moves only before the offer and stays fixed while the extension holds the tab.

The bridge shows the client the tab under its main frame id. When a client's browser-level `Target.setAutoAttach` arrives, the bridge reads the tab's `Page.getFrameTree` (its own command, outside the office gate), then announces the tab, then its popups, then answers. A popup that opens meanwhile goes out once, after the tab. The tab's main-frame `Page.frameNavigated` also gives the id; a failed frame tree keeps the id known so far. `Target.getTargets`, `Target.getTargetInfo` and the opener of a popup the tab opened use that id. The office gate's main-document check and the script-context diagnostics compare frame ids with it. Checks of Chrome's own target ids keep Chrome's ids.

The office gate (`server/browser-office-gate.ts`) closes on a refused main-document request, response or commit. Each close sends `Page.stopLoading` inside the action fence, also on a page already closed, and counts it. A stopped redirect commits nothing, so when the stop answers, the bridge reads the page the tab shows from `Page.getNavigationHistory` (the `currentIndex` entry, not the cached URL). It reopens the gate only if that page is not refused and no close came after that stop. A main-document request to `/auth/app` of a known office (exact pathname) does not close the gate: an app host sends its sign-in through it, and the app gets only its own cookie. The response and commit checks still apply, so the office login that `/auth/app` shows when signed out is refused, and a `goto` straight to `/auth/app` is refused before it is sent. A client that attaches while the tab behind a popup is refused gets its setup there refused (`Page.enable`, `Page.createIsolatedWorld`) and never sets that page up; once the page is the leaf and open, the next action retires that client (cause `leaf_unset`) and attaches a new one (task d5623ac5). A `goto` away from a refused leaf retires the client on it the same way (cause `leaving_office`).

### Scoped reads and composer text (2026-09-22)

`text` and `snapshot` accept `selector` and/or `framePath`. Either field selects
one strict locator in one frame (defaults: `body`, main frame); neither field
keeps aggregate reads. Scoped reads do not traverse children. The existing
20,000-character budget also covers the snapshot's editable-text supplement.
`browser-frames.ts` selects visible, accessibility-present textboxes and reads
rendered text only from contenteditables. It omits empty values and values
already in the ARIA snapshot. It never changes the page to expose the text.

`browser-selector-errors.ts` maps known Playwright parser diagnostics to fixed
`invalid_request` guidance. A strictness failure (a selector that matches
several elements) is also `invalid_request`, with the match count only. It
returns no exception fragment. Timeouts, missing frames and unknown failures
keep their existing codes. Semantic selector example: `role=dialog >> role=button[name=/^Post$/]`;
`[exact=true]` is not a supported role attribute. CSS `[role="button"]` checks
an explicit HTML attribute rather than the computed accessibility role.

The real office/extension Chrome reading scenario in
`server/browser-extension-office.live.test.ts` reproduces a labeled
contenteditable textbox with nested spans, hidden controls, a long feed,
nested frame scopes and selector syntax errors. All page content is fake.
The pre-fix HTTP snapshot omitted the nested draft while `text` returned it.

### Password fields a page shows (task 5a6b5acb)

A page's "Show password" button turns a field to type=text, and Chrome gives a
saved password to the page only at the first click, so a value read before
that click can be empty. `server/browser-passwords.ts` keeps one memory per
paired browser (member and credential hash, across reconnects, dropped 10
minutes after the browser's last connection closed, in RAM only): up to 64
values and up to 16 field identities, oldest out. The password-field list is
`input[type=password]`, the autocomplete tokens `current-password` and
`new-password`, and `input[id=...]` / `input[name=...]` for each field seen as
type=password. One `Runtime.callFunctionOn` per frame (`readPasswordFacts`, in
the page's main world, open shadow roots included) reads the values, the
identities and the document's `performance.timeOrigin`; an answer that comes
late still goes into the memory. A scan reads every frame, in parallel: before
and after each `click`, `fill`, `select`, `check`, `press` and `upload` (best
effort, at most 1 s each, within the deadline), and before a screenshot.
Snapshot reads use the same read. Every result of `run()` is masked with the
values of the browsers that can reach the agent, also in url-encoded and form
forms: url, title, text, snapshot, dialogs, tabs, screenshot name and error. A
screenshot boxes over the list in every frame. A `press` with Control or Meta,
or Shift+Insert or Shift+Delete, is refused while a field of the list that is
not type=password holds a value, and when its scan fails; a screenshot whose
scan fails is refused. A text field with a password autocomplete token counts
as shown while it holds a value, so a page with a visible new-password field
refuses Control chords (Control+Enter too) until that field is empty.

**The read in the same step as the input (task 9a36ee35).** The scan before an
action can end with no answer, and a password field can render while Playwright
waits for its target. So the transport holds the action's first `Input.*`
command (`beforeInput`), and those after it, for one more read
(`readBeforeInput`). `selectOption`, the upload's `setSinkFile` and a `fill`
that sets the value at once call it directly, because the page can take them
with no `Input.*` command. The main frame and the action's own frame get 5 s,
the other frames 1 s, and it ends 500 ms before Playwright's own timeout; a
child frame whose earlier read has no answer gets no second one. The input then
goes out in each case. When the action ended in the meantime, the held commands
are dropped with an error answer. A timed-out action settles only after the
hold, so that no held input goes out during the next action.

**Unchecked documents.** A document that got an input before that read answered
is unchecked until another document replaces it: a scan after the input sees a
shown password as an ordinary text field, so it proves nothing. In an unchecked
document each text input counts as a password field. Snapshot and `text` mask
every value and say so in a note, the action's own result is masked with them, a
screenshot boxes them, and a copy or paste press is refused with its own reason.
Later results mask these values only in the query and fragment of an address (a
second list of 64, `addressValues`): in the value memory, a username would stay
masked everywhere. A goto to another page and back loads a new document, also on
a page whose address has a fragment.

The state is in the browser's password memory, because a client retire often
follows a page that does not answer. The key of a document is the tab's Chrome
target id, main or child frame, and `timeOrigin`. While the key is not known,
the input leaves a loss for the tab, with the documents that did answer that
input as exempt; each other document of the same kind that a read meets becomes
unchecked. A loss ends when its own read answers (that document is unchecked) or
fails because its frame was detached, when a goto loads a new document in the
tab's only page, and when a scan reads every frame of the tab's only page. Every
other failed read keeps the loss: Playwright words each failed command as a
navigation, also one that the office gave up on. So a silent page that is then
replaced can leave the next document masked until a goto. The log line
`password_unchecked` marks an input that left one.

Still open: a field the office never saw as type=password and with no token (a
member clicked Show before any action, or the page replaces a field that has no
id and no name); a page that changes in the one trip between the read's answer
and the input; a first click that submits a GET form with a saved password
Chrome held back (the scan after it reads the new document); a value of an
unchecked document in the title or text of a later one; an unchecked document
that no read ever reached before it navigated with the value in its address; a
page that a goto left with a loss and that Back restores from Chrome's
back/forward cache (not tested); and a page that copies the value itself.

## Several paired browsers (task e9f8d0b8, 2026-10-02)

A member pairs Chrome on several computers (or several Chrome profiles). Each
pairing is a separate **browser** with its own credential. All of them stay
paired, and agents use tabs offered from any of them.

**Stored shape.** `browser-connections.json` becomes version 2:
`{version: 2, members: {<memberId>: {browsers: [{id, name, hash, origin, pairedAt}]}}}`.
`id` is a random, non-secret handle; `pairedAt` is epoch ms or null. Load still
reads version 1 and the legacy flat map. A version-1 record with a valid
hash/Origin (from version 1 or the legacy flat map) becomes one browser named
`Browser 1` with `pairedAt: null`; a record without a valid credential becomes
no browser. The file is rewritten as
version 2 at the next pair or revoke, with the existing unavailable-file
preservation. A rollback restores the pre-update state snapshot, so no
downgrade reader is needed.

**Naming.** The member types an optional name next to Create pairing code
(sanitized like other display labels, at most 40 characters). An empty name
gets `Browser N`, the smallest unused N for that member. Duplicate names are
allowed. The code carries the name; the browser exists only after redemption.
There is no rename; Unpair and pair again.

**Pairing and replace.** `POST /api/me/browser/pair` takes `{name?}`. Its code
adds a browser, or renews the one that redeems it. `browser_already_paired` (409) is gone. `replace` is retired:
a boolean `replace` is still accepted and ignored. This changes its meaning: an
old client that sends `replace: true` adds a browser, and the former browser's
credential stays valid until the member unpairs it. One pending code per member
remains; a new code voids the previous code.

**Re-pairing the same Chrome.** The extension keeps its old credential when it
is refused, disconnected or unsure of an unpair, and sends it as `previous`
with the new code. When that is a browser of the same member and Origin, the
office renews the row in one write: same id and place, new credential hash and
`pairedAt`, and the new name if the code has one. The old credential's open
socket ends with cause `replaced` and a non-terminal code. Any other `previous`
is ignored and the pairing adds a browser. With no proof (the extension was
removed and added again, or a ZIP install moved to the store) the old row shows
Offline until the member unpairs it: every store install has the same Origin and
the names are defaults such as "Chrome on Windows", so a match on them could
revoke another computer. A lost `paired` answer also leaves a row.

**Integrations → Browser Use** (Settings until task f2d5cf9f). `GET /api/me/browser` keeps `paired` (any browser) and `online`
(any connected) and adds `browsers: [{id, name, pairedAt, online}]`. The
Connection card lists one row per browser: name, Connected/Offline, paired
date, and Unpair. The new route `DELETE /api/me/browser/browsers/:id` uses
`cap("device:manage", authenticated)` like its siblings. It looks the id up only
among the caller's browsers; a missing id and another member's id both return
the same 404 `browser_not_found`. It revokes that browser, sends terminal
refusal to its socket only, and leaves a pending code alone. `DELETE
/api/me/browser` still revokes all browsers and clears the pending code. The
popup's Unpair revokes only its own browser.

**Connections.** The bridge keys live connections by credential hash, so each
browser has at most one live socket and pairing one browser never disconnects
another. Generations, queues (`generation:assignment`) and timeout recovery are
already per connection and stay unchanged.

**Agent tab selection.** The bridge resolves an agent's offers across all live
connections of its manager as one set, plus the All agents offers of other
members' connections (see "All agents offers"):
- An agent has at most one individual offer across all browsers. The check
  covers offers still being created on every connection and runs before the
  async attach, so two browsers cannot race. An individual offer from a second
  browser is refused. That popup only knows its own tabs, so it shows the
  generic refusal, not the "This agent already has a tab" conflict; a specific
  message would need an extension change.
- Unqualified actions use the individual offer, otherwise a sole Only my agents
  or All agents offer from the manager's browsers, otherwise a sole All agents
  offer of another member. Several offers in the tier that applies, on one
  browser or several, return `browser_target_required`; a lower tier never
  breaks the tie.
- `tabs` lists offers from every connected browser and adds `browser` (its
  name) to each entry. Target handles are random and unique across browsers.
- An action resolves its connection and grant together when it is queued. Before
  it runs, the session checks that exact pair again and returns
  `browser_control_ended` if it changed. A queued action never moves to another
  browser because an offer disappeared or a new one took precedence. Recovery
  and close stay scoped to that pair.
- `browser_not_paired`: no browser is paired. `browser_offline`: no paired
  browser is connected; its message becomes "No paired Chrome browser is
  online". An offline browser contributes no tabs.
- A connection loss (not an office restart) leaves the bridge a record, in
  memory, of each offer it took: target, browser, member, scope and deadline
  (task 79c264b7). While the offer can come back (the browser is offline, its
  new connection is attaching the resume, or that connection is younger than
  `RESUME_GRACE_MS`), a target of it, or an agent's own tab without a target,
  answers `browser_offline` naming that browser, whoever manages the agent.
  Without a target, while the agent has such a tab, no other tab takes the
  action: a live own tab makes it `browser_target_required`.
  Any other end of the offer, its deadline, or an unpair drops the record. A
  target never answers `browser_not_paired`: with no record and no paired
  manager browser it is `browser_control_ended`. Untargeted `shared`,
  `office` and `all` offers are left out: their routing needs the live
  connection's access.

**Prompt copy (server/system-prompt.ts).** The pairing sentence stays. "Use
{"action":"tabs"} to list accessible offered tabs as {target,scope,title,url};
... An individual offer takes precedence, otherwise a sole All offer is used."
becomes "...as {target,scope,browser,title,url}; ... Offers from all paired
browsers count together: an individual offer takes precedence, otherwise a sole
All offer is used."

**Not included.** Rename, a per-member browser cap, showing the browser name in
the extension popup.

## Clicks, select and dialogs (task 19b61d94, 2026-10-08)

Seen 2026-10-05 on the Namecheap Advanced DNS page: clicks on
`javascript:void(0)` links and on custom dropdown options returned
`action_timeout` after they took effect, there was no select action, and the
first click on Remove "did nothing". The opt-in regression is
`server/browser-extension-interactions.live.test.ts` (raw Chrome, packaged
extension, fixture bridge, the real session code; fake page that copies the
Namecheap patterns):

```
systemd-run --user --scope -p MemoryMax=2G timeout 300s xvfb-run -a env ISOMUX_TEST_BROWSER_EXTENSION=1 bun test server/browser-extension-interactions.live.test.ts
```

**Findings.** A listbox that picks its option in a window-capture pointerdown
listener reproduces the dropdown timeout: the page applies the value before
Playwright's hit-target listener runs, that listener then sees the page change
under the pointer, blocks the rest of the click and retries until the deadline.
The production journal for 2026-10-05 has the same shape: Playwright-internal
30 s waits with at most two of our commands pending. A plain
`javascript:void(0)` link and twelve navigation variants (hash, pushState, 204,
cancelled, download, hidden-frame form, and others) did not reproduce; an open
custom listbox already showed in snapshots. A native `confirm()` was
auto-dismissed without a trace. If that auto-dismiss failed (another CDP
client answered first), Playwright's server-side `dialog._close()` rejection
was unhandled and Bun ended the office process.

Playwright 1.62's `click({trial: true})` is not input-free: it dispatches the
mouse events and only blocks them in its own window listener, so earlier page
listeners still see them. The design does not use trial runs.

**Click.** One Playwright click with `noWaitAfter: true`: actionability, the
pre-dispatch hit-target check, then one dispatch, with no retry after the
dispatch and no navigation barrier. Ok means that Chrome dispatched the click
at the target's position after the target passed actionability; it does not
prove that the page applied it. The transport counts every `Input.*` command
it sends. A click that times out with no `Input` command sent during that
action dispatched no input: it returns `action_failed` with a fixed reason
(`browser-input.ts` picks it from the call log, which never leaves the module)
and no settling fence. Scrolling or page scripts can still have changed the
page. A timeout after an `Input` command keeps the unknown outcome and the
fence. Since Playwright 1.65, actionability also waits for the element to be
not inert (no `inert` attribute on it or an ancestor); 1.64 reported such an
element as covered. Playwright colors its call log when the process allows color, so the
reason parser strips ANSI escapes first. The log is the same for a selector
that matches nothing and for a page that never answered the search, so
`probeSelector` then counts the selector once, for at most 1 s and inside the
action's deadline. Only a count of 0 gives "no element matches the selector";
otherwise the reason is that the page did not answer. `fill`, `press`, `select`,
`check` and scoped reads use the same rule.

**Settle.** Listeners on the main frame and the action's frame start before
the dispatch. After a 300 ms window, the settle waits until each navigation
request ended or its frame committed after that request started, and for each
committed frame's load. It then waits one more 300 ms window and repeats if a
load handler started another navigation. All of this ends 500 ms before the
action deadline. A settle that runs out adds `loading: true` to an
ok result; it never turns a dispatched input into a failure.

**Checks for humans.** Before the title read of each ok result,
`findOpenChallenge` (server/browser-challenge.ts) classifies the URL of each
child frame of the selected page: `challenges.cloudflare.com` (Turnstile and
the managed challenge page), an hCaptcha checkbox or challenge frame, a
reCAPTCHA anchor that is not `size=invisible`. Only a match costs a CDP call:
one evaluate of `probeChallengeFrame` on the frame's owner element. The probe
calls a widget under 10 px a side (invisible Turnstile draws a 1x1 frame) or
with `checkVisibility()` false hidden, and finds
its response in the nearest ancestor that holds a response field of that
provider, crossing shadow roots (Turnstile draws its frame in a closed one).
With no field, it asks the provider's script (`turnstile`, `hcaptcha`,
`grecaptcha` or `grecaptcha.enterprise` `getResponse()`). A Cloudflare check
gets up to 4 s (capped at the deadline minus the input reserve) to pass, polled
every 250 ms; a frame that stays open after at least one poll goes in the
session's `challengeFrames` and is not settled again. A checkbox gets one probe. A probe
that fails or runs out counts as not passed; a frame that went away counts as
no check. With less than one poll (250 ms) of budget left, as after a slow
`loading: true` action, there is no check: the next action makes it. A visible unpassed check adds `challenge: <provider>`. The check runs
before the title read so that a managed challenge that passes and leaves its
page gives the next page's url and title.

**Select.** `{action:"select", selector, value}` or `label`. Read-only checks
run first: the element (first match on the main frame, strict in a frame),
`isEnabled` (includes disabled fieldsets), then the option that `selectOption`
picks, which is the first match in document order. Public utility-world reads
find it: a candidate locator that holds every match in document order, then
`getAttribute` and `textContent` per candidate, matched as Playwright 1.66
matches (value equal to `option.value`; label equal to `option.label` or equal
after `normalizeWhiteSpace`; Chrome's `option.text` strips and collapses ASCII
whitespace, and a `label=""` attribute gives an empty label). `isEnabled` on
that option decides; `selectOption` would wait on a disabled first match.
Chrome's `option.text` leaves out script descendants, which `textContent`
keeps. When the first candidate that needs its text has a script descendant,
the check is inconclusive and `selectOption` decides; a timeout there keeps the
unknown outcome and the fence (Isomux PM ruling, 2026-10-08). A failed check returns `action_failed` and changes nothing. The disabled check is one round trip
before the change, not atomic. `selectOption` then runs with `force: true`, so
a native select hidden under a styled control works, and the result adds
`selected`.

**Dialogs.** Each session page and popup has a `dialog` listener, so
Playwright's uncaught auto-close never runs. During an action the listener
answers at once: dismiss, or accept for the first non-`beforeunload` dialog of an action that
sent `dialog: "accept"`; `beforeunload` is always accepted. A failed answer is
caught. The action's result lists `dialogs: [{type, message, accepted}]`, and a
failure carries the same list as `error.dialogs` (the route passes it as error
detail);
`accepted` is true only after Chrome confirmed the accept. The policy is
cleared on every exit.

A dialog that opens while no action runs is left open: the member may have
opened it on the offered tab (task 2088b38d). An open dialog blocks every
command on its page, so a client's connect or command would wait to the
deadline. The bridge tracks open dialogs per grant from
`Page.javascriptDialogOpening`, and drops one on
`Page.javascriptDialogClosed` or on a successful `Page.handleJavaScriptDialog`
for its session (the result and the event come on separate channels), and
with its popup or frame session. While one is listed on any page or frame of
the grant, every action but `tabs` and `close` returns `action_failed` with
the list in `error.dialogs`, after the office-page refusals and the fence
checks, and sends nothing. Playwright 1.62 kept a dialog it did not answer
and refused to evaluate on that page after it closed. 1.64 and later drop it
on `Page.javascriptDialogClosed` and evaluate again (checked 2026-11-11 against
real Chrome; 1.66.1 keeps the same handler). The next action still retires a client that left one open
(cause `held_dialog`) and attaches a fresh one, as a guard: it costs one
attach, and keeps the tab working if a later Playwright keeps the dialog
again. Agents cannot answer such a dialog; the member does. Not tracked: a
dialog already open before the offer, or still open when the debugger
reattached (a new debugger session gets "No dialog is showing");
there the action waits to its deadline.

Such a dialog also blocks the extension's own attach, so no agent client ever
meets it (task 1bac4dfd). Each attach command of an offer, a resumed offer or
a site-opened popup waits at most `ATTACH_ANSWER_MS` (5 s). Then the extension
detaches the debugger, which rejects the command still waiting, and skips the
focus reset, which would not answer either. The office releases the offer and
the connection stays. The popup tells the member to close the dialog and turn
on Agent control again; a resumed offer ends; a site-opened popup is dropped
and the next one can attach. The release reset in `detach()` has the same
bound.

**Out of scope.** A click on a custom-protocol link (`x-proto://`) ends control
(the grant is released); reported to Isomux PM separately.

## Agent tabs (extension 0.5.0, task 73a9fb57)

A member turns on "Agents may open tabs" in the popup, per browser, for Only my agents or All agents. An agent then opens its own tabs with `{action:"open", url, browser?}`; there is no per-open approval and no cap on tabs per agent. No protocol bump: capability flags, as `officeScope` did.

**Setting.** `ready` carries `agentTabs: true`. The extension keeps the setting in `chrome.storage.local` (`agentTabs: {scope}`, absent when off), so a Chrome restart, a worker restart and an extension update keep it. Unpair, pairing and a terminal refusal clear it. After a `ready` with the flag, and before its resumes, the extension sends `{kind:"agentTabs", generation, scope: "all"|"office"|null}`, and again at each change. The connection keeps it (`ExtensionConnection.agentTabs`); `GET /api/me/browser` shows it per browser, and the Browser Use pane shows it read only. An older office never gets the message. `storage.onChanged` reconnects only for the `connection` key.

**Scope.** An opened tab has `scope:{kind:"opened", agentId, via}`. `via` is `"all"` when the browser's member manages the agent, else `"office"` (the member only reaches it, and the setting is All agents). The grant is authorized while the setting covers `via` (`"office"` covers both) and the agent stays in reach (`mayUse` for `"all"`, `mayReach` for `"office"`). A setting change or a revalidation releases every opened grant it no longer covers, so turning the switch off, narrowing it, deleting the agent or losing the room ends the grant; the tab stays open (End, below). Only the opening agent sees, resolves or uses the tab, also on an All agents browser.

**Open.** Without `browser`, `open` uses the manager's browsers whose setting covers the agent: one is used; several return `browser_target_required` with `{id, browser, member}` of each; none returns `agent_tabs_off` (409) when the manager has a connected browser, else `browser_offline`. With `browser` (an id or a name, since names are not unique), any covering browser can open it, also another member's; no match is `invalid_request`. The bridge creates the grant and sends `command {method:"open", params:{agentId, agentName, scope, managerName?}}`. The extension checks its switch and scope again (a refusal answers reason `agent_tabs_off`), makes an `about:blank` tab in the Agents window with `autoDiscardable:false`, attaches it as an offered tab, and answers `{targetInfo}`. The office then sends `offered`. The session refuses an office URL before the open, then runs a normal `goto` on the new target; a `goto` that fails closes the tab.

**Pin.** An opened tab has no `offerOrigin`, so every office page is gated. Its attach accepts http(s) or exactly `about:blank` (bridge and extension); any other page ends the grant.

**Routing.** One rule (`routingTier` in the bridge) for the bridge and each connection: the agent's own tabs (its individual offer and its opened tabs) first, then the manager's shared offers, then other members' shared offers. Two own tabs need a `target`. An individual offer and an opened tab can exist together.

**Agents window.** One per browser, made at the first open with `focused:false`; its id is in `chrome.storage.session`. Opens wait for each other, so two at once make one window. When the member closes it, the next open makes a new one. The window is not minimized. It takes the bounds of the member's last focused normal or maximized window, else a default size, and the member's window gets focus back when it had focus (task d62f521f). When Chrome refuses the position (bounds mostly off screen), the window takes the size alone; only when Chrome refuses that too is it made without bounds, which on Windows can be a strip (task 8aa9503e).

**End.** Extension 0.6.1, task 9361ce1b (Nil, 2026-10-31): an opened tab, and the pages its sites opened, close only at the popup's Close tab (action `close`), the agent's `close`, or an open that never finished. The bridge's detach command carries `params: {close}`, true only for release cause `revoked` (the session's `close` action, also after a failed `goto`); the extension closes the tab unless `close` is `false`, so an older office, whose detach has no params, closes it as before. A close request is a flag on the tab, so it also closes a tab that an Off still ends. Every other end (Off, a narrower setting, another office release, a refused resume, Disconnect, a refusal, an extension reload or update) ends the grant and leaves the tab open as the member's plain tab, with `autoDiscardable` back to true. A non-terminal connection loss keeps it and resumes it as an offer with `expiresAt: null` and no `offerOrigin`; the office refuses an opened resume that has an origin or a deadline, that the setting does not cover, or a fresh opened offer. The extension sends no opened resume to an office whose `ready` lacks `agentTabs`, and keeps those tabs open. The server keeps nothing for a tab of an offline browser. Known limits: a tab kept after an extension reload keeps `autoDiscardable: false`, since the new worker does not know it; kept tabs stay in the Agents window, and the next open adds its tab there.

**Extension update and Chrome restart.** Neither closes a tab. Before task 9361ce1b the extension kept each opened tab in `chrome.storage.local` (`openedTabs`) to close it at an update; each worker start now removes that key. Chrome's "continue where you left off" can reopen the old Agents window as plain tabs with no control.

## One Agents setting (extension 0.6.0, task 7355640c)

The popup has one **Agents** picker for both switches, **Use this tab** and **Open their own tabs**: My agents, My agents and members I pick, or All agents. It replaced the per-offer picker (with one-agent offers and an expiry) and the separate agent tabs picker. Capability flag, no protocol bump: `ready` carries `access: true`.

**Setting.** `BrowserAccess = {agents: "mine"|"members"|"office", members, openTabs}` per browser, in `chrome.storage.local` under `access:<office origin>` (one per office since 0.10.0, see "Several offices"); `members` stays stored under the other values, so a switch back keeps the picks. On load the extension migrates an earlier `agentTabs: {scope}` (`"all"` to mine, `"office"` to office, `openTabs: true`) and removes that key; an invalid stored value is mine with tabs off. The extension sends `{kind:"access", generation, access}` after `ready` and at each change of the setting in force; to an office without `access` it sends the old `agentTabs` message (members becomes the narrower `"all"`). Unpair, pairing and a terminal refusal clear it.

**A save that fails (extension 0.11.7, task 566543a5).** What a change narrows is in force at once, before the save (`setAccess`, `applyAccess`): the office gets it and the opened tabs that it no longer allows end. What it widens is in force only after the save, so the office never hears of a wider setting that Chrome did not save. A change that a later one overtook applies nothing after its save. Until the save works, `chrome.storage.session` keeps the setting in force under the same key, and a worker start takes what both allow (`narrowerAccess`). A Chrome restart, an extension reload and an extension update clear that copy, and the last saved setting comes back. The popup's `access` command answers with the setting in force and `accessUnsaved`, and the popup says that Chrome did not save the change. Model: `formal/browser-grants/AccessSetting.tla`.

**Set from an ask (extension 0.11.0, task 09e2ea81).** The Apply of a `browser-access` action ask (asks-design.md) runs `PUT /api/me/browser/browsers/:id/access` with `{from, access}`: user:self in user scope, so a member's browser session only; no page calls it. The office sends `{kind:"setAccess", generation, id, from, access}`, and the extension sets `access` only while its setting in force equals `from` (`sameBrowserAccess`: members in any order), with no await between the compare and the change. It sends `access` as after a popup change, and then `{kind:"setAccessResult", generation, id, ok, error?:"changed"}`; `changed` also when a later change overtook it, and no result when Chrome could not save it. The route answers 204; 404 `browser_not_found`, also for another member's browser; 409 `browser_offline`, `extension_outdated` or `access_changed`; 422 `invalid_request`; or 504 `set_access_timeout` when no result came within `SET_ACCESS_ANSWER_MS` or the connection ended first, as the outcome is unknown then. An older extension closes the connection on a frame it does not know, so the office sends `setAccess` only from `EXTENSION_SET_ACCESS_PACKAGE` on. For a store install, the `extension_outdated` message, here and at the ask's create, says that the Chrome Web Store updates the extension and that the member can use the popup until then. `GET /api/me/browser` gives `access` once the browser told it on this connection.

**Audience.** `ExtensionConnection.admits(agent)`: the member manages the agent (`mayUse`), or reaches it (`mayReach`) and the setting is office, or members with the agent's manager picked. A popup offer is `{kind:"shared"}`, duration 0, and its audience is the browser's current access, so a change applies at once to every shared offer. An opened tab needs `openTabs` and `admits`; `via` only says whether the browser's member manages the agent (the popup then shows the manager's name). A setting change or a revalidation ends the opened tabs it no longer admits and retires the live client of any grant whose current agent it no longer admits, also on a legacy `office` offer; the grant stays for the others. On an office without `access`, the extension offers `all` (or `office` for All agents) and keeps the members setting stored.

**Members.** `metadata.members` lists the members who manage an agent the browser's member reaches, and every picked member. `GET /api/me/browser` shows `agentTabs: "members"` with the picked `members`.

## Agent tab sound (extension 0.8.0, task ded3ae49)

An agent reads a page; it never needs the sound (Nil, 2026-11-02, after an agent's YouTube tab played on his desktop). An opened tab is muted with `chrome.tabs.update({autoDiscardable:false, muted:true})` before its attach. The grant keeps a `muted` flag: true from the open for an opened tab, else set by the agent's mute. A page a site opens is muted when it attaches while the flag is true.

**Action.** `{action:"mute", muted?}` (default true) sends `command {method:"mute", params:{muted}}`; the extension updates the root and every popup of the grant and answers `{muted}`. The session refuses it with `action_failed` and sends no command when the browser's hello package is older than `EXTENSION_MUTE_PACKAGE` (0.8.0, a fixed constant, not the office's manifest version): an older extension answers an unknown method with an error.

**End.** An opened tab stays muted when it is kept. An offered tab is the member's: at the agent's first mute the extension notes whether the tab was muted already, and when the grant ends (Off, revoke, the office's detach, Disconnect, expiry; not a connection loss that resumes) it unmutes the root and its popups only when the root had sound before and its `mutedInfo` still says reason `extension` with this extension's id, so a mute or unmute of the member's since then wins. The resume entry keeps both flags (`muted`, `restoreSound`), so an office restart and a worker restart keep them; an entry from before 0.8.0 has none, and an opened one counts as muted. An offer that ends while it waits to resume (Off or Disconnect during an outage) gives the root its sound back by the same rule. Popups from before a connection loss are not tracked after it, so they keep the mute.

**Unmute.** Chrome's tab menu has only Mute site / Unmute site, a site content setting that does not undo an extension's tab mute. The popup, opened on a tab whose `mutedInfo` is this extension's mute, shows **Unmute tab** in every state, paired or not, and calls `chrome.tabs.update({muted:false})` itself. `mutedInfo` needs no `tabs` permission.

## Send this page to an agent (extension 0.9.0, task 68da3968; renamed 0.10.7, task f0b732e4)

The popup's **Send this page to an agent** sends the page of its tab to one agent as
the member's message. The agent gets no grant of the tab. `ready` carries
`share: true` (capability flag, no protocol bump), and `metadata.shareAgents`
lists every agent the member reaches (`mayReach`) as `{id, name, room}`, in the
member's room order, then by agent name; a reorder sends `metadata` again. The
popup groups them by room and keeps the last pick in `chrome.storage.local` (`shareAgent`, with the office origin).

The popup reads the tab's URL and title (`activeTab`) and its main frame's
selection with `chrome.scripting.executeScript`; a page that takes no script
shares without a selection, and a page that is not http(s) cannot be shared.
The background sends `{kind:"share", generation, id, agentId, url, title,
selection?}` only to an office whose `ready` had `share`, with the title and
the selection cut one code point over the office's cut, so a select-all on a
long page never makes a frame over the socket cap. It answers the popup
with the office's `{kind:"shareResult", generation, id, error?}`, or with
`unanswered` after 10 seconds or at once when the connection ends (the message
may have arrived).

The bridge answers every share with an id and never ends the connection for
one: `invalid_share` (not an http(s) URL, a user name or password in it, over
4096 characters once parsed, or a field of the wrong type), `agent_unavailable`
(an agent the member does not reach), or the delivery's refusal code. It
delivers the parsed URL through `formatSharedPage` (`shared/browser-share.ts`,
for the later phone share target too): the URL, the title on one line (cut at
300 characters) and each selected line quoted with `> ` (cut at 4000
characters), with every page line that could pass for a sender label defused.
The office sends it as the member's message with device `Browser share` and
`refusePromptAnswer`, so a share never answers a pending prompt or menu
(`awaits_member_answer`). Audit operation `browserExtension.share`, target the
agent, no page fields.

## Several offices (extension 0.10.0, task 811ed3de)

One extension holds a pairing per office at once, for a member who works in
several offices. Each office still sees the extension as one more paired
browser of that member ("Several paired browsers"): no server or protocol
change, and no office learns of another.

**Storage.** `chrome.storage.local` keeps one record per office,
`connection:<office origin>` (`{url, credential|code, previous?, disabled?,
blocked?, unknown?}`; `previous` only next to a code), and its setting under `access:<office origin>`. One key per office,
so two offices that write at once (a paired credential, a refusal) do not race
over one object. The worker start moves the 0.9.x keys once: `connection` to
`connection:<origin>`, and `access` (or an older `agentTabs`) to that office's
`access:<origin>`; a setting with no connection is dropped. Everything that
reads storage waits for the move. Unpair removes the office's two keys; pairing
an origin that is paired replaces only its record and setting. No cap on the
number of offices.

**Connections.** The background keeps one connection per office, each with its
own configure serial, reconnect backoff, alarm (`reconnect:<origin>`) and saved
credential. A change to one office's record reopens only that office.
Disconnect, Reconnect, Unpair and a refusal act on one office.

**Trust.** Offices are separate trust domains. The resume list is keyed by
office and assignment id, since an office picks the ids of its opens: an office
that names another office's id resumes, mutes or ends nothing of the other's.
Chrome takes one debugger per tab, so a tab belongs to at most one office: an
offer, or a page a held tab opens, is refused when any office holds the tab in
any phase (offering, opening, on, revoking, as a popup) or waits to resume it.
A tab and its pages stay held until their release ends (the detach, the close
of an opened tab, the unmute), also after their connection closed: a detach or
command by tab id acts on whatever attachment the tab has then, and Chrome fires
no `onDetach` for it (task 8abe3d0d). Debugger events, detaches and new pages
reach only the office that holds the tab. The detach queue of closed
connections stays shared: a new connection of any office waits for it.

**Shared across offices.** The Agents window, the badge (green while any office
is connected) and the extension files. An office's Reload restarts the
extension and ends agent control in every office.

**Popup.** With an office paired, a picker under the Office heading lists each
office with its state, and Add an office shows an empty pair form. The
status line under it shows only for blocked and unknown, which the picker
shortens. Use this tab comes before the Agents picker and its member list, and
the Browser owner line is at the bottom, so Share and Use this tab fit in the
600 px popup with the member list open (task cfbf6ba5). The Share button and
the Agents label share a row with their pickers, and the member list has two
columns and no scroll of its own, so the popup is the only scroll (task
258b85f8). Every
command carries the picked office; a command that names an office that is not
paired fails, except the state poll, which answers for another. With no office
named, the background answers for the office that holds the popup's tab, else
the last office named (`selectedOffice`), else the first paired. Share goes to
the picked office. On a tab another office holds, Use this tab is off and
locked and names that office.

## Human pace (task 806eadc5, 2026-11-15)

Sites such as Amazon answer a scraper-like request pattern with a robot check. Nil chose pace over concealment: no driver patch, no pointer paths, no wheel mimicry. All of it is in `browser-extension-session.ts`; tests pin the values through the `BrowserPace` constructor argument.

- **Page-load gap.** Per offer handle (unique across browsers) and origin, the session keeps the end time of the last action during which a main-frame navigation request went to that origin, whatever the action's outcome (a goto, a click that loads a page, a 204). A `goto` to that origin waits until a gap of 2 to 5 s (random, drawn per goto) has passed. The wait runs before the action deadline starts and before every check, so the checks see the state after it. Records older than 60 s go at each write.
- **In-page goto.** A `goto` within the current `httpOrigin` (an opaque origin never qualifies) on an open gate runs `location.assign` in the page, so the site gets `Sec-Fetch-Site: same-origin` and a `Referer`, as from a link click. A goto through `chrome.debugger` arrives as `cross-site` with no `Referer` whatever its `transitionType`. A change of the hash only stays with `page.goto`. The bridge gate checks only `Page.navigate` URLs; the session refuses an office URL before either path, and the target origin is the current, ungated one, so the in-page path reaches no origin that `Page.navigate` could not. Redirects close the gate at `requestWillBeSent` as before. Endings match `page.goto`: a failed load rejects with its `net::ERR_*` code, a download is a generic failure, a 204 or 205 is `net::ERR_ABORTED`, and an error page that commits is "The page did not load." When no navigation starts within 1 s (Chrome holds the script while another navigation is on its way, or the page cancels it), `page.goto` runs; a held script can run only in the old document. The goto's own requests are the one for its URL and its server redirects. A wait that ends on a navigation to another page (the first main-frame navigation after the `location.assign` is not to the goto's URL or one of those requests; a later history API change of the URL does not count), or on `net::ERR_ABORTED` while the goto's own request has no answer, counts as interrupted and gets the `page.goto` second try above.
- **Click press.** `click` holds mouse-down to mouse-up for 50 to 120 ms (Playwright `delay`), at the element centre as before. `check` keeps Playwright's short press: `setChecked` has no delay option.
- **Typing.** `fill` types key by key (`pressSequentially`, 80 ms apart) when the text is 0x20-0x7E characters and the field is a `textarea` or an `input` of type text, email, url, tel or password, not read-only, with no `list`, no `role=combobox` and `aria-autocomplete` absent or `none`, and it has the focus after Playwright's `focus` (a disabled or hidden field does not, and keys would go to the focused element), and then the keys fit in what is left of the deadline (each key counted as its delay plus 50 ms; about 210 keys in 30 s). The check comes after the focus, which can wait for a late field. A filled value is selected first, so the keys replace it with no Delete key. The keys go in chunks of 5; from the second chunk on, the rest is counted at the cost measured after the first chunk (which pays a one-time cost), and when it no longer fits, one `fill` sets the whole text: on a remote Chrome a key can cost 400 ms or more (task ed1532b6). When the value after the keys is not the text (an input mask), `fill` sets it. Everything else keeps one `fill`. Before any input, one evaluate gives the value the field takes for the text (a one-line input turns line breaks into spaces and sanitizes by type) and the `maxLength` Chrome applies (textarea, and input of type text, search, url, tel, email, password): a longer text returns `action_failed` "The text was not filled: the field takes at most N characters". After the input, the page has 300 ms (`FILL_SETTLE_MS`) to act, then an `input` or `textarea` is read back with `evaluateAll`, which does not wait, so a field that left the page reads as ok at once. A value that is not the expected one returns `action_failed`, never ok: a cut names how many characters it holds, another change says the page changed it. Neither echoes the value. The waits before any key (focus, the field check, the one `fill`) end `INPUT_RESERVE_MS` before the deadline. A timeout there with no `Input.*` command sent returns `action_failed` "The text was not filled: <reason>" only when Playwright's call log names a state after its last check (missing, hidden, disabled, read-only): a check still running at the deadline can have set the value by script, as for a date input, and keeps `action_timeout`. A `press` with a selector ends its wait the same way and returns "The key was not pressed: <reason>" when no key was sent. The incident behind it (task d376e203) was a selector that matched nothing reported as a timeout with an unknown outcome. An inert field takes no focus, and since Playwright 1.65 its `fill` waits to the deadline; 1.64 returned ok with no text. No log line carries key text.
