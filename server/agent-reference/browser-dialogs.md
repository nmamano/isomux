# Browser dialogs

Part of the `browser` page: JavaScript dialogs that a page opens.

During an action, JavaScript dialogs are dismissed and `beforeunload` is accepted. The result lists the dialogs that its action opened in `dialogs:[{type,message,accepted}]`; a failure lists them in `error.dialogs`. Add `"dialog":"accept"` to a `click`, `press`, `select` or `check` to accept the first dialog that the action opens; later dialogs are dismissed. A dialog that opens while no action runs stays open for the member: until they answer it, each action fails at once and lists it in `error.dialogs`.
