// Our phone app around the page, as the page meets it (internal-docs/
// mobile-apps.md, section 7): window.isomuxApp, and what the app knows of the
// page from its messages.

import type { IsomuxAppPort } from "../app-channel.ts";

interface FromPage {
  type: string;
  [field: string]: unknown;
}

/** Puts the app around the page, until the test deletes window.isomuxApp. takes:
 * what this version of the app understands. */
export function appShell(
  takes: readonly string[] = ["theme", "call"],
  heard: (message: FromPage) => void = () => {},
) {
  const shell = {
    // Each message of the page, the oldest first.
    messages: [] as FromPage[],
    // The text of the call that has the microphone.
    call: null as unknown,
    theme: null as unknown,
    hellos: 0,
    // The raw data of one event.
    sayRaw(data: unknown) {
      port.onmessage?.({ data } as { data: string });
    },
    say(message: object) {
      shell.sayRaw(JSON.stringify(message));
    },
  };
  const port: IsomuxAppPort = {
    onmessage: null,
    postMessage(text) {
      const message = JSON.parse(text) as FromPage;
      shell.messages.push(message);
      heard(message);
      if (message.type === "hello") {
        shell.hellos++;
        shell.call = null;
        shell.say({ type: "hello", phone: "android", takes });
      } else if (message.type === "call")
        shell.call = message.on === true ? message.text : null;
      else if (message.type === "theme") shell.theme = message.color;
    },
  };
  window.isomuxApp = port;
  return shell;
}
