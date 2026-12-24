export type Features = {
  sessions: boolean; // session picker, new conversation, resume
  terminal: boolean; // terminal open/panel
  editor: boolean; // editor side panel + /isomux-edit
  llmConnected: boolean; // false in demo - send_message produces fake response
  liveAppPreviews: boolean; // false when app URLs are synthetic demo addresses
  embed: boolean; // true when embedded in landing page - hides all chrome
  // true inside the office overview's small rooms (task 6edb6b07): frozen
  // animations, no name tags, no in-room flights.
  miniature?: boolean;
  // true in the public demo: the office opens on the overview of all rooms,
  // which says that a room can be opened.
  overviewFirst?: boolean;
  // false in the public demo: no seasonal decorations, whatever the date.
  seasons?: boolean;
  // The fixed time on the wall clocks of the landing's hero.
  clockAt?: Date;
};

export const PRODUCTION_FEATURES: Features = {
  sessions: true,
  terminal: true,
  editor: true,
  llmConnected: true,
  liveAppPreviews: true,
  embed: false,
};

export const DEMO_FEATURES: Features = {
  sessions: false,
  terminal: false,
  editor: false,
  llmConnected: false,
  liveAppPreviews: false,
  embed: false,
  seasons: false,
};
