# Account and device asks

Part of the `action-asks` page: open these steps as an action ask.

A credential of a Claude or Codex account removed: `step` is `{"kind": "provider-remove", "provider": "<claude or codex>", "credential": "<sign-in, api-key or cloud>", "scope": "personal"}`. `cloud` is the Amazon Bedrock or Google Vertex AI entry, for `claude` only. `personal` (the default) is your manager's own and goes only to them; `office` goes only to an office owner. The card says what the member's agents use after it. You can run on this credential yourself: check with your manager before you ask. The create refuses 409 `step_done` when the credential is not there.

To sign in, use a `provider-sign-in` step (page `ask-steps`); for a key, a request (page `variable-requests`).

Push notifications turned off for one of your manager's devices: `step` is `{"kind": "push-device-off", "device": "<part of the device's name>"}`; without `device` the card offers all of them. It goes only to your manager, who picks the device on the card. You do not learn the names of their devices, nor whether one matches. The create refuses 409 `step_done` when no device has push on. Push can be turned on only in the browser of that device, in Settings > You > Notifications.
