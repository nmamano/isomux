# Desktop browser control

`POST /api/agents/:id/browser` controls an offered desktop Chrome tab. A member pairs Chrome in Integrations → Browser Use, chooses which agents may use that browser, and turns on Use this tab. Other chat speakers do not change whose browser this is. Decline untrusted pages. Confirm whose browser it is before another member asks to use a login. To download the extension or pair a browser, fetch the `device-setup` page.

Open your own tab before you ask for one: `{action:"open",url}` makes a new tab in your manager's browser when they turned on "Open their own tabs" in the extension popup, then runs `goto` on it. Only you see and use the tabs you open; you may hold several. Close each one when done. Pass `browser` (an id or a name from `agentTabBrowsers`) to choose among several browsers; `open` uses another member's browser that lets your agents open tabs only when you name it. On `agent_tabs_off`, use Chrome on your manager's paired computer (`computer` page); when you cannot, give your manager the choice: a `browser-access` ask that turns on Open their own tabs (`action-asks` page), offer you a tab, or do the steps themselves.

`{action:"tabs"}` lists targets as `{target,scope,browser,member,title,url}`; `member` names whose browser it is, and a tab you opened has scope `{kind:"opened",agentId,via}`. It also gives `canOpenTabs` (a connected browser of your manager lets you open tabs) and `agentTabBrowsers:[{id,browser,member}]`, the online browsers where you may open one; with `canOpenTabs:false`, name one in `browser`. Without a `target`, your own tab is used, otherwise a sole offer from your manager's browsers, otherwise a sole offer of another member. When you hold several tabs of your own, or several offers tie, pass `target` on each call.

Actions `snapshot`, `text`, and `screenshot` read the current tab, also an offered page before `goto`; `screenshot` takes `fullPage:true`. `goto` needs `url` and navigates that same tab; `click` needs `selector`; `fill` needs `selector,text`; `select` needs the `<select>` element's `selector`, which can be hidden under a styled control, and exactly one of `value` or `label`; `check` needs the `selector` of a checkbox, radio button or switch (also under a styled cover) and optional `checked` (default true); `press` needs `key` and optionally `selector`; `upload` puts a server file in a file input and `download` saves a file from the tab on the server: fetch the `browser-files` page first; `mute` mutes the tab (`muted:false` unmutes; tabs you open start muted); `close` ends the grant, and closes a tab you opened.

To read or act in a child frame, to read one element of a long page, or when a snapshot leaves out text you expect, fetch the `browser-reads` page.

Selectors use Playwright syntax: `role=dialog >> role=button[name=/^Post$/]`. Use `[name="Post"]` for a name or `[name=/^Post$/]` for an exact name; `[exact=true]` is unsupported. CSS `[role="button"]` matches only explicit role attributes. A known selector syntax error, or a selector that matches several elements, returns `invalid_request` with guidance. A `text` or `snapshot` whose selector matches nothing within 3 s returns `action_failed`.

Within a site, click links rather than `goto`: a `goto` to the origin of the tab's last page load waits 2 to 5 s after that load.

A `click` that returns ok does not prove that the page applied it: take a snapshot when the outcome matters. A `click`, `select` or `check` waits for a navigation that it starts; if that page has not loaded by the deadline, the result adds `loading:true`. To accept a dialog that an action opens, or when a result or error lists `dialogs`, fetch the `browser-dialogs` page.

A result with `challenge` (`cloudflare`, `hcaptcha` or `recaptcha`) means the page shows a check for humans that did not pass. Do not try to pass it, in the browser or on the paired computer: open one ask for the member to pass it in that tab, then continue.

An offered tab acts as the member who offered it on every site where their Chrome is signed in. A tab you opened acts as the member whose browser it is. A tab they offered on an Isomux office lets you use that office as them; a tab you opened refuses every office page. Browser control refuses any other Isomux office page (`office_page_refused`). Isomux apps are not office pages: open one by its direct `url`, not its `shortUrl`, which is an office page.

Chrome fills a saved password only after a pick in its login list, which browser control cannot make. On a Mac, sign in with it through the paired computer (`computer` page).

Only HTTP(S) URLs without URL credentials are accepted. Desktop localhost is the member's computer; use `preview-url` for a server-local page. A connection loss or `action_timeout` can leave side effects unknown, so inspect before retrying. On an offered tab that is not your own, `close` ends the offer for every agent. An offer lasts until the member turns it off. On `browser_not_paired` or `browser_offline`, ask the member to pair or reconnect. When an action fails or times out, a click or `check` returns `action_failed`, an office page is refused, or a tab or browser goes away, fetch the `browser-failures` page.

Safe example: `POST /api/agents/:id/browser` with `{"action":"snapshot"}`.

## Route contract

Successful reads and actions return `{url,title,target,...}` with the fields named above: `screenshot` adds a file card and returns its `path` for an ask's `readFiles`, `select` returns `selected` (the selected values) and `check` returns `checked` (the state after the action). `open` returns the `goto` result with `target`, `browser` and `member`; a `goto` that fails closes the new tab and returns its error. `tabs` returns `{tabs,canOpenTabs,outdatedBrowsers?,agentTabBrowsers?}`. Every agent, including a privileged agent, can target only itself. A different target returns 403, and so does an Isomux office page that the member who offered the tab did not offer (`office_page_refused`). Invalid actions return 400/422, absent control and `agent_tabs_off` return 409, and bridge failures return structured errors named above.
