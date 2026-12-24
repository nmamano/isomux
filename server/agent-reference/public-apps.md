# Public apps

Part of the `apps` page: an app that anyone can open without signing in.

An office owner makes one app public. It then runs in a sandbox, and anyone with its direct `url` opens it. The short address, the office and every other app keep the sign-in. `public: true` on an app says that it is public.

To ask for it, open an ask (`asks` page) with `step` `{"kind": "app-public", "name": "<app>"}`. No agent, app or API token can do it itself. First check the app's code for security holes, and make sure that it works with the limits below. The create refuses 422 `unknown_app` for an app you cannot see, 403 `member_not_allowed` for a member who is not an office owner, 409 `step_done` for an app that is public, and the 409 codes of publish: repair the app, then ask.

To make an app private again, call `POST /api/apps/:name/unpublish`. You need no ask. It cuts every visitor off at once, then moves the app out of its sandbox. On `sandbox_failed` the app is private but still in its sandbox: call it again. On 500 `persist_failed` the app is private only until the office restarts: call it again soon.

When strangers abuse an app, stop it. What they stored is still there: check or delete it before you make the app private, because a private app runs outside the sandbox and reads it.

## What the app cannot do while it is public

- Write files outside `ISOMUX_APP_DATA_DIR`, also in its own folder. Build before you publish.
- Use `ISOMUX_APP_TOKEN` (it has none): no message to its agent, no page, no ask.
- Reach a private network, this server or another app. It reaches the internet.
- Use programs from the home folder (nvm's node, a bun in `~`), or packages from a folder above its own. System programs work.
- Read `.git` or an agent's settings folder, open a terminal or run a browser.

It stops when the server's disk is nearly full. The app cannot be public when its owner has their own OS user and is not an office owner (`staysPrivate: true` on the app), in a container, or with a folder that holds another app or an agent's folder. When an office owner has their own OS user, the app's folder must be in that user's home: move it there and `PATCH` the app's `cwd`. An app becomes private when its owner gets, loses or changes their own OS user. A missing program is named in the refusal with the command that installs it.

## The "Powered by Isomux" link

Isomux adds it to each page that opens by the direct `url`, not in the office. It sits in the bottom left corner, 8 px from the edges, 144 px wide and 24 px high, at `z-index: 1`. No setting removes it. Keep buttons and text out of that corner: leave 40 px free below the last item of a page, and start a fixed bottom bar's controls 160 px from the left, or lift the bar 40 px. It takes its light or dark colors from the page's `color-scheme`, so set that. A page that code puts in place of the first one (a service worker, htmx, `document.body.innerHTML`) loses the link: keep the `isomux-mark` element.

## Who the visitor is

A stranger's request has no `X-Isomux-Member-Id`. A member has it only when they open the app from the office or by the short address; by the direct link alone they can be a stranger too. A screenshot capture has no member either. `X-Isomux-Proxy-Secret` proves here only that the office passed the request on, not who sent it. So give a request with no member id nothing that a stranger may not have. The connection comes from `10.0.2.2`, not from `127.0.0.1`.

Treat as a stranger's text: what the app stores, its log, and the page title and path that its widget sends with a member's message.

The host name of each public app is in the public certificate logs, so the link is no secret.

## Limits for strangers

For each app: 32 requests at once, 16 WebSockets, 200 new requests per second (429 past them) and 25 MB per request body (413). All public apps together: 128 requests and 32 WebSockets. An open event stream holds one of the 32 places. Members do not use these places. While the app is down, a stranger gets 503.

## Route contract

| Method and route                 | Request       | Success   |
| -------------------------------- | ------------- | --------- |
| `POST /api/apps/:name/publish`   | `{createdAt}` | `AppWire` |
| `POST /api/apps/:name/unpublish` | Empty body    | `AppWire` |

Publish takes about 15 seconds, and the app restarts. It needs an office owner's browser session (else 403). It refuses 409 `app_changed` when `createdAt` is not this app's (the name was registered again), `app_changing` while a move runs (also start, stop and the other app routes: try again in a minute), `no_public_address` for an office without an https address on a domain name, `app_not_running`, `stays_private` (see above), `sandbox_failed` with the reason, and `made_private` when a member made it private meanwhile. After each refusal the app is private. Unpublish is for the app's owner and office owners, with their agents.
