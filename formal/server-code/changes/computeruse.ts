// A companion and its office: the sockets between them and the timers of both sides are the model's. The deadline of a hello and the heartbeat
// never pass.
import type { Changes } from "../code.ts";

export const computeruse: Changes = {
  globals: {
    WebSocket: "line.ts",
    setTimeout: "alarms.ts",
    clearTimeout: "alarms.ts",
  },
  files: {
    "server/device-pairing.ts": (text) =>
      `import { clearInterval, clearTimeout, setInterval, setTimeout } from "${import.meta.dir}/../stand-ins/timers.ts";\n${text}`,
  },
};
