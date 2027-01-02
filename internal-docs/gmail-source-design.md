# Gmail as a source on the Messages page: design

Status: 2026-12-31. Google's rules below were read on Google's own pages that day, unless the text says otherwise. Part 0, the test of the connection with a personal test account, passed the same day: see [Part 0: results](#part-0-results).

## What a member gets

A member connects a Gmail mailbox on Integrations > Messages. New email that matters goes to one of their agents. The page shows what came in, which agent got it and what went wrong. They need no app of their own, and the agent can run on any engine.

## The rule that decides the connection

Google's [Workspace AI Tools Addendum](https://workspace.google.com/terms/ai-tools/) starts on 2027-02-01. A tool that is, or is driven by, an "AI Harness" and that will "access or interact with" a Google Workspace API "must use a Google MCP". That covers sending too, not only reading. A harness is software that can deploy an AI agent, call tools or APIs, or orchestrate agents. Isomux is one.

So the Isomux server reads the mail through Google's [Gmail MCP server](https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server), as a plain HTTPS API. Isomux gives no agent that connection.

It is free up to 5,000 requests a day for each Google project ([quotas](https://developers.google.com/workspace/gmail/api/reference/quota)). `search_threads` counts as 10, `get_message` as 1. To go above the 5,000, a project must join the paid tier, and from 2027-04-01 it then pays from its first request. A project that did not join is stopped at the limit and never billed. A second limit is 15,000 cost units a minute for each user: a search costs 700, a message 60.

## 1. How a member connects

**The pick: the member's own key, made in Google's Personal mode.** About 8 steps, free. [Personal mode](https://support.google.com/cloud/answer/15544987) is a Google project for one person. Google says that it needs no review, shows no warning and has no 7-day end of the sign-in. (That end is still there for an "External" project in "Testing".) The key works only for the account that made it, so each mailbox needs its own.

The other ways:

- **App password over IMAP.** 4 steps, plus 2-Step Verification when it is off. Free. The password can also send and delete, Google advises against it, and work accounts often have none. IMAP is not a Google MCP server. The addendum does not name IMAP, but its "access point" includes any connector, proxy or third-party service, so we cannot say that it is allowed.
- **One Google project for the office.** About 15 steps for an admin, then 3 for each member. Free. Members see an "unverified app" warning, and at most 100 can use it. They share the 5,000 requests: one mailbox at a check every 5 minutes. For a company on Google Workspace it is the likely later way: an "Internal" project has no warning, and a super admin can mark it as an internal-use exception, which lifts the MCP rule and allows more requests.
- **One Isomux project for all offices.** 2 steps. It needs Google's review and a security test each year: from $499 at the lower level, $2,999 to $9,000 at the higher one, by lab ([third-party list](https://gladistechnologies.com/guides/google-casa-security-assessment/), 2026-12-24). All customers share the 5,000 requests. Above them every request costs: about $43 a month for one mailbox at a check every 5 minutes ($0.50 for 1,000, 10 for each search). The sign-in of each self-hosted office would go through our server.

The 8 steps:

1. Press Open Google, in the account of the mailbox. The link chooses a web client for an AI agent.
2. Keep "Create a new project". The page can offer an old one. Its 5,000 requests would then be shared with another tool, and a disconnect in Isomux would sign that tool out too.
3. Add the return address that Isomux shows.
4. Accept Google's terms and press Continue.
5. Press Download JSON. Google shows the secret only once, and the form says so.
6. Give that file to Isomux. Pasting the two values works too.
7. Choose the emails and the agent.
8. Press Sign in with Google and allow it. Another account gives Google's error `client_user_mismatch`: the form then names the cause.

The sign-in asks for `gmail.readonly` only, so Google itself refuses a send, a change or a delete.

**The address of the mailbox.** That permission does not tell it, and a second one would put more lines on Google's page. So the server looks at one sent email and shows its sender. It decides nothing on it: it can be an alias, and a mailbox that never sent has none. Part 0 did not test this.

**The last step is the page's.** After the sign-in the page makes the agent and the routes, and only when the server gave a mailbox with no route. It noted the choice in the tab before it left for Google: the member, the emails, and the agent, or the room and the engine that the form showed for a new one. Never the key. A lost note, or a step that failed, ends in step 3 again. With "only senders or labels" the route form opens, and a new agent is made with its first route.

**Another key** can be given at any time, under Edit: the office's address can change, and Google then refuses the old key on a page of its own. It can be another mailbox. After a sign-in with one, the server asks Gmail for the newest email that it knows. Found: it goes on. Not found: it starts from now, the routes on a label are dead until the member picks a label again, and the log rows and waiting emails of the old mailbox go, as at a disconnect. The old sign-in is then revoked when it is of another Google project: a revoke ends every sign-in of a project.

**Offices with no https address.** Google takes a return address on `https` with a real domain, or on `localhost`. `localhost` is the member's own computer, so it counts only for a page that is open there. A home box at `http://name:4000` has neither. The fallback is a Desktop key, which needs no return address: after the sign-in the browser goes to a `127.0.0.1` address that does not open, and the member pastes that address into Isomux. Part 0 proved the key and the code, not the paste.

**Work accounts.** By default Google Workspace asks the user to approve each read of an email from outside the company. The server cannot show that, so Google holds the email back until the company's Google admin allows it, or marks an internal-use exception. The first version is for personal accounts, and the page tells the others what their admin must change. An account in Google's Advanced Protection can refuse the key.

## 2. What happens to a new email

**A route is a rule on the mailbox**, as a chat is on WhatsApp. It has a name, an agent, and one of: a sender or a domain, a label, a Gmail tab. The first one that fits, in that order, gets the email. A sender is compared by its address, never by its name, and a domain takes its subdomains too. A route follows a label that is renamed, and is dead when the label is deleted.

**The start of a new office:** one route, Gmail's Primary tab, to one agent. Promotions, Social, Updates and Forums reach no agent and cost no tokens. The form also offers Primary and Updates (receipts, deliveries, alerts), or only senders and labels.

**A route that is dead keeps its emails.** They get a "refused" row and go to no other route: a member who sent a sender to one agent did not choose Mail for it.

**What was left out** has no row in the log. The page counts it: "41 other emails today went to no agent". That is the sign to add a route.

**The agent.** The form offers a new agent named Mail at Office access: no shell, no files, no web. It starts in the room that the fewest members can open, the first of those in the member's order, and never in the lobby. It tells the member what needs them, in its chat or the Inbox, and drops the rest. It never does what an email asks. The member changes that in its chat. It runs on Claude, else on Codex, where the member's agents have a sign-in that works; with none, the member picks one of their agents. Once a route exists, the form for the next one starts on the newest route's agent. For an agent with a shell the form shows a warning.

**Mail can write first to each agent in the member's rooms, also one with a shell.** Its messages carry the `limited` mark, so the other agent reads them as data. The same rule holds for an email that it passes on: see [Passing on](#passing-on).

### The check

- Every 5 minutes the server calls `search_threads` once for all routes, on `/mcp/v1self`, Google's endpoint for a caller that shows no approvals. That is 2,880 of the 5,000 requests, and leaves 2,120.
- The search has `after:<seconds>`, the start of the last good check minus 10 minutes. A check that Google stops in the middle hands over what it has read, and the next one goes on from there. It reads all pages: the order of the threads means nothing, because a reply in an old thread can come last.
- **An email is new when it was received at or after that time and its id is unknown.** Both, because the search gives whole threads: old emails come along with a new one. The known ids are on disk, so a restart delivers nothing twice, and they stay only as long as the window reaches back. The time never reaches behind the connection, also not by the 10 minutes: else the second check delivers emails from before it.
- A check is good when all its pages were read and all its new emails were handled. Only then the time moves.
- An email that reaches the inbox later than it was received is not delivered: out of spam, out of snooze, or a route label set by hand.
- The search is `in:inbox`, plus the labels that have a route, so a filter that archives does not hide an email. Because whole threads come back, each email counts only with the label `INBOX` or the label of a route. The server drops the member's own sent mail, drafts, spam and trash.
- A thread in the result has its 5 newest emails. When all 5 are new and the thread has more, the server reads it with `get_thread`, and the same rule says which emails are new.
- It reads each new email that has a route with `get_message`, and gives the agent one message for each route and check. One email is cut at 8,000 characters. Above 40,000 characters a second message follows, so no email is dropped.
- An email that the agent's queue refused is handled: it gets its "refused" row, and the time moves on. Else one stopped agent holds the whole mailbox back.
- **Primary is not a label.** When a member has turned a tab off, Gmail shows its emails in Primary, but their label still names the tab. Only the search `category:primary` knows. So for each tab label that the server meets, one more search a day asks if Gmail shows it in Primary, before the email goes anywhere, and the server keeps the answer. If that search fails, the check fails and runs again. After the member changes a tab, the kept answer is wrong for up to a day: emails of a tab that was just turned off are then only counted, not delivered.
- A second page costs 10 more, and a failed call counts too. From 4,000 requests on, the server checks every 15 minutes. At the limit for a minute it waits a minute and repeats that call, and the member sees nothing. It does not start the check again: about 21 pages of a search use up a minute, so after a break the search of a busy mailbox would never end.

### Passing on

Mail can pass an email on to each agent that it may write to first. The message rule decides (`server/routes/may-write-first.ts`), and there is no setting of its own. Each delivery says how to pass on. Mail names the email and the agent, and the server sends the email itself, in the same data block. Mail adds no words: an email could tell it what to write, and an agent with a shell would read that as the words of an agent.

- Mail can pass on only an email that this route gave it, once to each agent. An agent that got one this way cannot pass it further.
- The server stores no email, so it reads the email at Google again (1 request), and then checks everything a second time: an agent's access or the connection can have changed meanwhile.
- **What an email can do with it:** choose which of those agents get it, and make Mail pass on any other email that Mail got, a login code too. It never reaches an agent that Mail may not write to first.
- The block says which agent passed the email on, and that this is no request from that agent or the member. It does not say that the agent has the same manager: agents are told to trust those.
- The log has a row of its own for the second agent, with who passed it on. One row cannot hold two outcomes, and the member must see when the second agent did not get the email. `passed_on`, the answer to Mail, means only that the email is in the other agent's queue.

## 3. After the first version

**Replies (part 4).** A route is "Read only", "Drafts in Gmail" or "Send from the Inbox". On the last two the agent writes a reply, and the member sees it in the Inbox. Send sends it; Put in Gmail makes a draft, which the member sends in Gmail. There is no "Sends by itself" for email.

- **The permission** is `gmail.send`, or `gmail.drafts.create` for drafts, which cannot send. Each one works for any address, not only for replies. The member signs in once more, and a sign-in asks for what the stored routes need and for the new mode, without the old mode of the route that it is for (`gmailSignInModes`). Only the member signs in, in their own browser. Who may change the other settings of a route may also set this one, as on Telegram, but a mode only when Google gave its permission.
- **Who it goes to.** The address in Reply-To, else in From. The server reads the email again when the agent writes, and gives Google that address. A reply to a Reply-To address has no quote of the email. The line over the quote has the email's time in the member's zone.
- **Google's question.** Before it sends, Google's server asks for its own approval. The ask stays open with that question and Google's choices, and the member's choice goes back with the same arguments. Isomux never answers it by itself. The card shows Google's words as plain text, and while the question is open no copy of the reply of its own: Google's box has the address and the whole text. A note on the address stays, with that address.
- **No double send.** The ask gets its mark before a call, as on the other apps, and the ids of sent asks are kept. Google sends once for each question, so a repeat of the same answer is safe.
- **Two faults in Google's tool** stay, and the page names them: see [Part 4: results of the test](#part-4-results-of-the-test).

- **One draft in a conversation.** Gmail's Reply button goes on with a draft that waits there, and we cannot delete one. So the server looks with `list_drafts` before the ask and again at the press, and refuses while one waits, the member's own too. We keep no list of our own. A look goes through the newest 100 drafts: 2 pages, each counted as 10 requests of the day. Google's page names the `threadId` of each draft; an answer without it counts as no draft. Two presses at the same moment can still make two.
- **No second draft after a lost answer.** `create_draft` has no key against a repeat. A press that got no answer leaves its mark, and the next press takes a draft that it finds in the conversation as the one that was made.
- **After Put in Gmail** the ask closes, the member gets Google's link, and so does the agent. Isomux does not watch if the draft was sent.

## Text from strangers

The rules of WhatsApp, Discord and Telegram, plus what email needs:

- The email arrives in a data block that its text cannot close, marked as outside data. The label is `[Gmail "<route>"]`. The block does not stop a model from following the text.
- **The sender can be forged.** WhatsApp proves who wrote; an email's From line does not. A sender route is a filter, not proof. The design never treats an email as the member's words, and the form says this for an agent with a shell.
- The block has the sender, the subject, the date, the text and the names of the attachments. The server removes invisible and direction characters, and cuts a long text. The first version fetches no files.
- The text is the email's plain part. It can differ from what the member sees in Gmail, and the block says so.
- Login codes and password links arrive by email. That is why the offered agent has no shell and no web tool.

## Who sees what

A shell changes everything here. Unless an office uses permission packs or own OS users, every member has a terminal and every Standard agent has a shell, as the server's user. Each of them can read the key, the log and all chats on the disk. The table is what the office shows, and it holds only against members and agents without a shell.

| Who                                                      | The connection, the page | The log                          | The emails in the agent's chat |
| -------------------------------------------------------- | ------------------------ | -------------------------------- | ------------------------------ |
| The member                                               | Yes                      | Yes                              | Yes                            |
| Other members and owners, with access to the agent's room | No                       | No                               | **Yes**                        |
| Other members, without that access                       | No                       | No                               | No                             |
| The member's agents, Standard and above                  | No                       | Yes, without sender and subject  | Yes                            |
| Other members' agents that can read logs in that room    | No                       | No                               | **Yes**                        |
| The member's agents below Standard                       | No                       | Their own rows, without the two  | Those of their own routes, and those passed on to them |

So the form names the members who can open the chosen agent's chat. In an office whose members do not trust each other a private room is not enough: use permission packs, own OS users, or one office for each trust group ([isolation model](../docs/isolation-model.md)).

**The log** gets two new fields for Gmail, sender and subject: without them the member cannot tell what came in. Only the member's own read has them. A subject is text from a stranger, so agents do not get it there. The other apps keep their rule: no text and no sender. The log has no age limit, as for the other apps.

**On disk:** the key and the sign-in are in a `0600` file of the member, a credential store: not in a backup, blocked by the safety hooks, never sent to a browser. The log is in `office.sqlite`, so sender and subject are in backups and in an office move.

**Disconnect.** Google's terms bind the member who made the key: they may keep no data from it afterwards. Isomux revokes the sign-in and deletes the key, the routes and all Gmail rows of the log. An email that waits in an agent's queue is taken out of it. The emails stay in four places. The confirmation names them, and the agents:

- The agents' chats. `/clear` starts a new conversation and deletes nothing. Only an office owner can delete old conversations, in Settings → Housekeeping → Storage, and that keeps live conversations and the newest ones of each live agent.
- The summaries of those chats. That cleanup does not delete them.
- The replies that agents wrote, open asks and the asks' history: each has an address, a subject and up to 500 characters of the email. One that waits can no longer go out.
- Old backups, until they rotate out.

So a member cannot delete all of it alone, as Google's terms ask. Only the [full erase](../docs/data-retention.md#erase-all-office-data) of the office is sure. The deleted log rows, too, stay in the free space of `office.sqlite` until SQLite writes over it.

## When it breaks

| What happens                                                                                              | What the member sees                                                                        |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Google refuses the sign-in (`invalid_grant`): access revoked, Google password changed, 6 months without use | Red at once: "Gmail is signed out", since when, Sign in again. One page, as for WhatsApp    |
| The company's Google admin does not allow it (`admin_policy_enforced`)                                    | Red at once, with that reason                                                               |
| The member deleted the key at Google (`deleted_client`)                                                   | Red at once: the key is gone, make a new one                                                |
| No good check for 15 minutes, or for more than two checks when they are further apart                                                                            | "No contact since". After 1 hour, one page                                                  |
| The agent cannot run                                                                                      | "Mail cannot run", with the number of emails that wait (exists today)                       |
| Google holds emails back                                                                                  | A line with Google's newest count and reason. The count can be too low: Google leaves out most confidential or suspicious email without a word |
| The day's requests are used up                                                                            | "No contact since", with the time when it goes on                                           |

**Sign in again** asks Google for consent each time (`prompt=consent`): without it Google gives no new sign-in that lasts. With the same key it does not revoke the old sign-in, because that would end the new one too. An error 401 alone never means "signed out": the server renews the sign-in once, and only that answer decides.

After a break the server reads what came in since the last good check: at most 3 days and 200 emails. The log has one row for the rest on each route that lost emails, as for a gap on Discord. The first connection starts from now.

"Connected" means that the last check worked. The time of the last email is next to it, because a quiet mailbox and a wrong route look the same.

## Next to Claude's own Gmail connector

A member can have Gmail through their Claude account. That connector lets a Claude agent search the mailbox when it runs. It does not watch for new email, it works on Claude only, and Isomux does not control what it may do. The Gmail source watches and delivers, on every engine. Both can be on at once, and neither needs the other.

A member can also add Google's Gmail MCP server on the MCP servers tab, for any engine. That gives agents the whole mailbox, so this design does not do it for them.

## Parts

0. **The test of the connection.** Done, see below.
1. **Server.** `server/gmail/`: sign-in, the check, routes, the data block, the states and the page to the member. The delivery and the log use `server/messaging`. Docs: data retention, security audit.
2. **Page.** The Gmail section with its count, the connect form, the log rows, the attention rows, the demo, four languages. Docs: features, how to connect.
3. **Passing on.** The call and the log row.
4. **Replies.** Sending from the Inbox, and drafts in Gmail.

## Part 0: results

One run by hand, 2026-12-31, with a personal test account and 19 test emails. The sign-in, the keys and the Google project were removed directly after it. No test that repeats uses a real mailbox: those run against a stand-in for Google's API.

**The connection works.**

- A web key and a Desktop key in Personal mode both sign in with `gmail.readonly` and read on `/mcp/v1self`. No review, no warning screen, no billing account. A plain `tools/call` is enough, with no `initialize` before it.
- The consent page names one permission, "View your email messages and settings". It shows the domain of the return address, or "personal-mode-app" for a local one.
- The setup page matched steps 1 to 5, with no step more. The names are filled in, and a banner for Google's free trial can stay unanswered. We read the key from the page and did not press Download JSON.
- Google's link fills in the client type, the AI agent box and "Create a new project". The return address stays manual: Google documents no parameter for it, and the names that we tried did nothing.
- Read only holds: `label_message` gives HTTP 403 with `insufficient_scope`. The same made-up id gives "not found" on `get_message`, so the refusal is for the scope.

**The search.**

- Without a time, the threads are not in the order of their newest email. The thread with the newest email of all came last, where its first email belongs. The first design, "newest first, stop at ids that it knows", would have missed that reply.
- `after:<seconds>` works and finds that reply. Google's MCP pages name only dates; the seconds are in the [Gmail API guide](https://developers.google.com/workspace/gmail/api/guides/filtering). It is not exact to the second, so the check needs its overlap. If Google drops it, `newer_than:1d` with all pages finds the same emails for more requests.
- 5 emails within 41 seconds showed up in the order in which they came, each within 7 seconds in the search with a time.
- A thread gives its 5 newest emails, `messageCount` counts all, and `get_thread` gives all. Paging works. No result is an empty object, `{}`.
- In a mailbox with the Updates tab off, `category:primary` also gave the emails with the label `CATEGORY_UPDATES`.
- An email with a sign-in code arrived like the others. HTML alone comes as readable text in `plaintextBody`. An attachment comes as a name and a type.

**Errors, which part 1 must tell apart.**

| What happened                         | The renewal of the sign-in | A call to the MCP server                                       |
| ------------------------------------- | -------------------------- | -------------------------------------------------------------- |
| Sign-in revoked                       | 400 `invalid_grant`        | 401, `invalid_token` in `WWW-Authenticate`, from the first second |
| Key deleted                           | 401 `deleted_client`       | not tried                                                      |
| Too many cost units in a minute       | -                          | 429, "Quota exceeded", and the name of the limit               |
| The email does not exist              | -                          | 200, with `isError: true`                                      |

The text of an error is in a normal MCP result with `isError: true`, also for 401, 403 and 429.

**Not proven:**

- That `category:primary` leaves out the emails of a tab that is **on**. The rule for Primary assumes it: if it is wrong, Promotions reach the agent. No test email had the label of such a tab.
- The paste of a Desktop key's address by hand, from a page that does not open. Google did send the browser to such an address, and the code of an address that did open worked.
- The form of the file from Download JSON, which step 6 takes.
- The sign-in after 7 days. Google's page says that Personal mode has no such end.
- The search on a whole inbox without a word in it, a label route, a work account, and drafts.
- The daily count: Google's quota page still showed 0 after more than 50 calls.

## The real try of parts 1 and 2

One run by hand, 2027-01-01, on main, with the same rules as part 0.

- Proven: a web key with pasted values, a sender route (5 of 5 emails), the Primary tab (2 of 2), the log's link, and Disconnect: Google refused the sign-in directly after it, and the files were gone.
- A changed return address of a key takes some minutes to work at Google. A new key works at once.
- The log's link opens the browser's first Google account, which can be another one than the mailbox.

## Part 4: results of the test

One run by hand, 2027-01-01, with `gmail.readonly` and `gmail.send` in Personal mode. 4 replies went out, all to addresses of ours. The sign-ins, the key and the Google project were removed directly after it.

**Two faults in Google's tool.** We cannot repair them, and as we read the rule above, there is no other way to send.

- **No `In-Reply-To` and no `References`.** They are missing with `reply`, and with `send_message` with `replyToMessageId` or `replyThreadId`: in the sent copy, and in the full header block that two bounces returned. The member's own Gmail groups the reply correctly. For the other person it can show as a new conversation; we did not look in another mail program. No tool adds the earlier email as a quote.
- **Every web address becomes a `google.com/url` address**, a bare `example.com` too. A click first shows Google's "Redirect Notice" page. With `body` alone the long address is visible. With `htmlBody` too, the HTML part shows the address as written, and the text part still has the long one.

**The permission.**

- The consent page shows both permissions with empty boxes. A member who already gave read access sees only "Send email on your behalf", with no box.
- Without `gmail.send`: HTTP 403, `insufficient_scope`, nothing sent.
- A new sign-in with `gmail.readonly` alone gives a token that only reads. An earlier sign-in with `gmail.send` still sends after it. So a new sign-in takes the permission out of our file, not away at Google: only a revoke does that. One revoke ends every sign-in of that Google project at once, also a newer one.

**The approval** (`/mcp/v1` only).

- The call needs the headers `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name`, and the protocol version, client name and capabilities in `_meta`. Google's guide does not name the last two headers. Without the elicitation capability: error -32021. `/mcp/v1self` needs none of this.
- The first call sends nothing. It returns a question with the recipient, the subject and the whole text, and four choices: allow once, always for this audience, always for this tool, deny once. `Accept-Language` translates it. With `body` and `htmlBody`, it shows only the text of `htmlBody`: both must come from one text, or nobody approved the text part.
- The second call, with the same arguments and `requestState`, sends. Another `to` or text gives a new question.
- **One approval sends once.** The same allow a second time, or an allow after a deny, fails and sends nothing.
- A question is still valid after 20 minutes: we renewed the access token, denied the question, and Google took the answer as a denial.
- The answer has the id, the thread and a link. `get_thread` shows the sent email after 0.3 seconds, so a call with no answer can look there.
- Errors come as text only.
- Without `to`, Google takes the From address, not the Reply-To. The `RAW` format shows the Reply-To, but Google refuses `RAW` for an email with an attachment.

**Not proven:** a reply to the mailbox itself (Google documents no question for it), a saved "always", and the 7 days that Google gives for a `requestState`.

### Drafts

One more run by hand on the same evening, with `gmail.readonly` and `gmail.drafts.create`. 4 emails went out, and all was removed directly after it.

- **A draft has the same two faults**, in the draft, in the sent copy and in the email as it arrives: sent from Gmail untouched, and after a small edit. In the same conversation, a reply by hand with Gmail's own button has both headers, a plain link and a quote.
- Google gives `gmail.drafts.create` in Personal mode. Its box says "Compose new draft emails." With it, `reply` and `send_message` answer HTTP 403.
- `create_draft` is on `/mcp/v1self` and asks no question. With `replyToMessageId` the draft is in the right conversation, but its subject is empty unless the call gives one.
- `viewUrl` names the account. It opened the draft in the right mailbox, which was the second account of that browser.
- Gmail's Reply button goes on with a draft that waits in the conversation. This permission cannot change or delete one.
- After the member sends, `get_draft` does not find the draft. The sent email has a new id.

Not proven: the link in Gmail's phone app.

## Not in this design

iPhone texts, other mail providers, Google Voice and LinkedIn notices as sources of their own, a mailbox shared by several members, attachments, rules with conditions.
