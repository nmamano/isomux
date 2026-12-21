# Ask edits

Part of the `asks` page: editing an open ask.

`PATCH /api/agents/:id/asks/:askId` edits an open ask. It takes the fields of the create route (`asks` page) except `member`, `room` and `page`. A text/plain body replaces the prompt; an empty body, or JSON without `text` or `prompt`, keeps it. A field you send replaces that field, and one you leave out stays: `link=` removes the link, a single empty `option=` (or `options: []`) the options, and `commands`, `editFiles` and `readFiles` work the same way. On a step ask, `step` replaces the step: send the whole step, of the same kind, checked as at create. New options without `recommended` have none; send `recommended` alone to change only it, and `recommended=` to remove it. `recommended` and `recommendedTag` replace each other; `recommendedTag=` removes the tag and its text; `automateText=` removes the rule and its `automateScope`; `automateScope` alone needs a rule, sent or kept. `priority=` (or `priority: null`) removes the priority.

## Route contract

| Method and route                    | Request                                                                    | Success |
| ----------------------------------- | -------------------------------------------------------------------------- | ------- |
| `PATCH /api/agents/:id/asks/:askId` | text/plain prompt and query fields, or JSON with the create route's fields | The ask |

Errors: those of the create route for `:id`, the prompt and the fields (`asks` page); 400 for a step of another kind, a `step` on an ask with no step (but a rule, `ask-replies` page), or a step ask's `link`; 404 for an unknown or closed ask; 409 `secret_request` or `sudo_request` for a secret or sudo request, `step_done` or `action_in_flight` for a step that is done or that the member's Apply runs, `ask_busy` while a member's answer to it is on its way to you (read it first), and `answered` or `not_answered` around an automate rule (`ask-replies` page).
