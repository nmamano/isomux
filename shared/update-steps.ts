// What the office's update screen (ui/update-watch.ts) and the page that Caddy
// shows while the office is stopped (scripts/office-down-page.ts) say about a
// running update. One source, so the two say the same.

export type UpdateStep = "prepare" | "install" | "restart";

// Any other phase of the updater is the restart.
export const UPDATE_STEPS: Readonly<Record<string, UpdateStep>> = {
  init: "prepare",
  validate: "prepare",
  fetch: "prepare",
  // System packages and Bun: the long part of a host update.
  deps: "install",
  image: "prepare",
  assets: "prepare",
  checkout: "install",
  install: "install",
  build: "install",
};

export function stepOf(phase: string | null): UpdateStep {
  return (phase && UPDATE_STEPS[phase]) || "restart";
}

export const UPDATE_STEP_KEYS = {
  prepare: "update.screen.prepare",
  install: "update.screen.install",
  restart: "update.screen.restart",
} as const satisfies Record<UpdateStep, string>;

// From here on, both say that the update takes longer than usual.
export const UPDATE_SLOW_AFTER_SECONDS = 30 * 60;

// From here on, both say when the update started and when to restart the server:
// UPDATE_RESTART_AFTER_SECONDS after the start. Only when the updater's record
// says that a restart is safe (restartSafe).
export const UPDATE_RESTART_NOTICE_AFTER_SECONDS = 10 * 60;

// From here on, both offer the restart with no time, under the same condition.
export const UPDATE_RESTART_AFTER_SECONDS = UPDATE_SLOW_AFTER_SECONDS;
