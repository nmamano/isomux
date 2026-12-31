// The office's log of outside messages (server/messaging/delivery-tracker.ts), as the queue calls it. No rule of the models reads it.
const nothing = () => {};
export const deliveries = {
  turnStarted: nothing,
  accepted: nothing,
  turnEnded: nothing,
  turnDied: nothing,
  deathShown: nothing,
  requeued: nothing,
  removed: nothing,
  failed: nothing,
  stopped: nothing,
  check: nothing,
  conversationEnded: nothing,
  killed: nothing,
  restored: nothing,
};
