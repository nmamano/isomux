// A member is at a page this long after their last input on it. An Inbox or a
// chat left open on an empty desk then marks nothing and silences nothing.
export const SEEN_ACTIVE_MS = 5 * 60_000;
// A visible page pings this often, and says in each ping when the last input
// was. So the office can hear of an input this much later.
export const PAGE_PING_MS = 25_000;
