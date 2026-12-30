# Variable and MCP server requests

Part of the `connections` page: asking a member for a variable or an MCP server.

`POST /api/agents/:id/secret-requests` also asks a member to set a variable or add an MCP server, with the `scope`, `member` and `reason` rules, the wait and the notice of a secret request (`connections` page). Add `kind`: `secret` (the default), `variable` or `mcp-server`.

- `{kind:"variable",name,reason}` asks for a variable, model keys such as `OPENAI_API_KEY` included. The member types the value; a key's field is masked. You get the variable from your next start.
- `{kind:"mcp-server",name,reason,url?,secret?,oauth?}` asks for an MCP server. `url` and the sign-in are proposals the member can change: `secret` is a secret in the target scope, and `oauth:true` is for a server that signs in with OAuth, which takes no secret. The member can also type a URL you do not know, for example one with a token in it. An OAuth server's save sends the member to its sign-in page. You get the server from your next start.
- `{kind:"discord-bot",reason,applicationId?}` asks your manager for a Discord bot token, and the save connects the bot. Only a privileged agent opens it (page `discord-setup`).
- `{kind:"telegram-bot",reason}` asks your manager for a Telegram bot token, and the save connects the bot. Only a privileged agent opens it (page `telegram-setup`).

Errors: 400 `invalid_request` for a field the kind does not take, a variable name that is not valid, or `oauth` with `secret`; 409 `variable_exists` or `mcp_server_exists` when it is set (the member edits it on the Integrations page; for a new sign-in to an MCP server, ask with an `mcp-sign-in` step, `ask-steps` page); 400 `invalid_mcp_server` for a bad server name or URL; 422 `secret_not_found` for a proposed secret that is not in the target scope.
