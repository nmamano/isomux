# Asks

An ask is what you need from one member to get unblocked: a decision, an answer, or an action only they can take. It stays above the chat input for that member and in their Inbox until they answer it. An office owner can also answer it. Open one instead of asking again in later messages: the member still sees it.

Open one with `POST /api/agents/:id/asks`, where `:id` is your own agent id. Send the prompt as a text/plain body, up to 4000 characters. It goes to your manager; to send it to another member who can reach your room, add `member=<username>` to the query. For several members, repeat `member=` (up to 20), or send `room=1` for everyone in your room except members who hide it; the first answer closes it. With a quoted heredoc, nothing needs escaping:

```
curl -s -X POST "<office>/api/agents/<your-id>/asks" -H "<authorization>" -H 'Content-Type: text/plain' --data-binary @- <<'EOF'
Pull a per-agent spend breakdown before we change models?
EOF
```

The card shows bold, italics, `code` and links. `:green[text]` draws text in green; the other names are orange, red and purple. Colored text cannot hold a link. To show a text change, use a ` ```diff ` block: a `-` line shows in red and a `+` line in green. Put each `-` line right before its `+` line to mark the changed words. A `>` quote shows as plain text with a copy button.

A JSON body (`Content-Type: application/json`) takes `text` (or `prompt`), `member` (a name or a list), `room: true`, `link`, `step`, `page` (`pager` page), `options`, `recommended`, `recommendedTag`, `recommendedText`, `automateText`, `priority`, `commands`, `editFiles` and `readFiles`. Query parameters work only with a text/plain body, and take one `option`, `command`, `editFile` or `readFile` per item.

For an Integrations step (`ask-steps` page) or a change only a member can make (`action-asks`, `route-asks`, `sign-in-asks` and `os-user-asks` pages), send `step`, not `link`: the ask closes when it is done. To open a page, add `link=<page>` (or `link` in JSON): the card gets a button for it. Which pages it takes: the `ask-links` page.

For a few choices, or an answer you recommend, add 1 to 10 options: `option=<text>` each in the query, or `options`. Each is at most 80 characters, and they must differ. A tap puts the option in the reply field, which the member can edit; a tap on the option the field holds sends it. `recommended=<option text>` marks your pick and starts the field with it. A lone option starts there too: give one, such as `Done`, for a step the member does and then reports.

Every card also has the tags Dismiss, Postpone and Rewrite, each with the reply field. When one of them is your pick, send `recommendedTag=dismiss`, `postpone` or `rewrite` in place of `recommended`, and `recommendedText=` to start the field, for example `Circle back at: Monday`.

`priority=` takes `P0` (most urgent) to `P4`.

An ask can carry at most 10 chat affordances: `commands` for the member to run (`ask-commands` page), `editFiles` to open in the editor and `readFiles` to show in the card. Paths resolve against your cwd. A read file is copied when you create or edit the ask, except a video or audio file, which the card plays from its path with no size limit: keep it there until the member answers. In the query, add one `command=`, `editFile=` or `readFile=` per item, percent-encoded (a `+` stays a plus). A command is easier in JSON: `{"text": "Sign in to the GitHub CLI?", "commands": ["gh auth login"]}`. `readFiles` lists each copy's `originalName`; a prompt line of only `![](<that name>)` shows the file there.

The answer arrives as a message from the member, starting with `[Reply to your ask <id>: "<prompt>"]`.

When the member dismisses, postpones or automates your ask, asks a question about it, or asks you to rewrite it, fetch the `ask-replies` page.

`GET /api/agents/:id/asks/:askId` returns your ask, open or closed. `members` lists who it is for now; if empty, delete the ask or name members. Edit with `PATCH /api/agents/:id/asks/:askId`; it takes the same fields except `member`, `room` and `page`. A text/plain body replaces the prompt; an empty body, or JSON without `text` or `prompt`, keeps it. A field you send replaces that field, and one you leave out stays: `link=` removes the link, a single empty `option=` (or `options: []`) the options, and `commands`, `editFiles` and `readFiles` work the same way. On a step ask, `step` replaces the step: send the whole step, of the same kind, checked as at create. New options without `recommended` have none; send `recommended` alone to change only it, and `recommended=` to remove it. `recommended` and `recommendedTag` replace each other; `recommendedTag=` removes the tag and its text; `automateText=` removes the rule. `priority=` (or `priority: null`) removes the priority. When the question no longer applies (say the member answered in the chat), delete it with `DELETE /api/agents/:id/asks/:askId`. Secret and sudo requests (`connections` and `sudo-requests` pages) are asks too; delete one to withdraw it. An app whose message target you are can open asks in your name (`apps-server` page).

For closed asks and their history, fetch the `asks-history` page.

Safe example: `GET /api/agents/<your-id>/asks`.

## Route contract

| Method and route                                  | Request                                                           | Success                      |
| ------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------- |
| `POST /api/agents/:id/asks`                       | text/plain prompt and query fields, or JSON with the fields above | `201` ask                    |
| `GET /api/agents/:id/asks`                        | None                                                              | Your open asks, oldest first |
| `GET /api/agents/:id/asks/:askId`                 | None                                                              | The ask                      |
| `GET /api/agents/:id/asks/:askId/files/:filename` | None                                                              | One of the ask's `readFiles` |
| `PATCH /api/agents/:id/asks/:askId`               | text/plain prompt and query fields, or JSON with the fields above | The ask                      |
| `DELETE /api/agents/:id/asks/:askId`              | None                                                              | `204`                        |

An ask is `{id, agentId, memberUserId, member, members, room?, prompt, createdAt, updatedAt, link?, step?, options?, recommended?, recommendedTag?, recommendedText?, automateText?, priority?, commands?, editFiles?, readFiles?, secret?, sudo?, app?, page?, simplifyRequestedAt?, originalPrompt?, automateRequest?}`. Errors: 400 for a blank, too long or doubled prompt (`text` and `prompt`), or an edit that sends a step of another kind, a `step` on an ask with no step (but a rule, `ask-replies` page), or a step ask's `link`; 403 for an `:id` other than your own, and `forbidden_path` for a credential store path; 404 for an unknown id, or a closed one on edit or delete; 409 with no `member` and no manager, `secret_request` or `sudo_request` on an edit of one, `step_done` or `action_in_flight` for an edit of a step that is done or that the member's Apply runs, and `answered` or `not_answered` for an edit around an automate rule (`ask-replies` page); 422 for a `member` who is unknown or cannot reach your room, `invalid_members` for a bad `member` list or `room`, `no_audience` when nobody shows your room, and `invalid_link`, `invalid_options`, `invalid_automate`, `invalid_priority`, `invalid_command`, `invalid_edit_file`, `invalid_read_file` or `invalid_affordances` for a field that breaks the rules above; 429 over 500 open asks.
