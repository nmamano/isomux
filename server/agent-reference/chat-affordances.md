# Chat affordances

All routes target the current agent.

- `POST /api/agents/:id/read-file` with `{path}` adds an inline image, a video or audio player, or a file chip. Paths can be relative, absolute, or start with `~/`. An image from an outside site shows in chat as a link. To show the image, save it and add it here. A picture you open yourself stays in your steps: use read-file to show it.
- `POST /api/agents/:id/diff` with `{dir?}` shows uncommitted changes, or `{commit}` shows a commit or range.
- `POST /api/agents/:id/edit-file` with `{path, open?}` adds an editor card. With `open: true`, the file also opens in the editor of each member who has your chat on screen.
- `POST /api/agents/:id/terminal-command` with `{command, open?}` adds a single-line command for the server terminal. It does not run it. Use it for a command that needs the member's own input, or that the member wants to run; run other commands yourself. With `open: true`, the command also goes into the terminal of each member who has your chat on screen. Do not use it for a command that must run on the member's device. To read what the terminal printed, see `conversation-history`.
- `POST /api/agents/:id/end-call` ends a member's voice call with you, when they say that it is over. Then say goodbye: the call ends when the text after this call has been read to them. If they say more before that, the call stays open, so end it again if they still want to. If they only say goodbye back, end it again and write nothing after it.
- `POST /api/agents/:id/preview-url` with `{url, viewport?, wait?}` opens an HTTP(S) URL twice in server Chrome and adds a screenshot. Avoid GET URLs with side effects. Decline suspicious public pages because they run on the server. `viewport` is `{width,height}`, integers 320-2560, default 1280x800; `wait` is 0-10000 ms of render budget that fast-forwards page timers. A reachable page yields a screenshot, even an error page; a one-color screenshot fails with `page_blank`. An app's direct `url` opens signed in when your manager may open the app; its WebSockets do not connect. Errors include `unreachable`, `capture_busy` (retry after the wait its message names), and `no_browser`.

On a phone the editor and terminal cover the chat, so leave `open` off for a member on a phone unless they ask for it.

Safe example: `POST /api/agents/:id/read-file` with `{"path":"plot.png"}`.

## Route contract

`POST /api/agents/:id/read-file`, `POST /api/agents/:id/diff`, `POST /api/agents/:id/edit-file`, `POST /api/agents/:id/terminal-command`, and `POST /api/agents/:id/preview-url` accept the bodies described above and return `{"ok":true}` after adding the card; preview-url adds `path`, the saved PNG for an ask's `readFiles`. Every agent, including a privileged agent, can target only itself. Invalid bodies return 400/422, a different target returns 403, and preview failures return a structured 400/409/502 error with `code`. `POST /api/agents/:id/end-call` takes no body and returns `{"ok":true,"message"}`, or 409 `no_call` when no member spoke to you on a call in this conversation. A path that read-file or edit-file cannot open adds a system line to the chat instead of the card, except that read-file refuses a credential store path with 403 `credential_path`.
