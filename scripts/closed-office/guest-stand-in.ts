// The stand-ins of a paired browser and a paired computer for the closed test
// office (README.md in this folder). They run in the guest container: each
// pairs once with a code, stays connected, comes back after a restart, and
// answers no command.
//
//   bun guest-stand-in.js FILE
//
// FILE holds the list of Device and takes each credential, mode 0600.
import { readFileSync, writeFileSync } from "node:fs";

export interface Device {
  /** The path of the socket on the office. */
  path: string;
  headers: Record<string, string>;
  /** The first message. */
  hello: Record<string, unknown>;
  /** For the first hello; then a credential takes its place. */
  code?: string;
  credential?: string;
  /** The office let it in, and it is connected. */
  online?: boolean;
}

function start(office: string, file: string) {
  const devices = JSON.parse(readFileSync(file, "utf8")) as Device[];
  const connect = (device: Device) => {
    // Bun takes headers here, and the DOM's type does not know it.
    const socket = new WebSocket(`${office}${device.path}`, {
      headers: device.headers,
    } as unknown as string[]);
    const { code, credential } = device;
    const save = (over: Partial<Device>) => {
      Object.assign(device, over);
      writeFileSync(file, JSON.stringify(devices), { mode: 0o600 });
    };
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          ...device.hello,
          ...(credential ? { credential } : { code }),
        }),
      );
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.kind === "ping") socket.send('{"kind":"pong"}');
      if (message.kind === "paired")
        save({ credential: message.credential, code: undefined });
      if (["paired", "ready"].includes(message.kind)) save({ online: true });
    };
    socket.onclose = ({ code: why }) => {
      save({ online: false });
      console.log(`${device.path} closed: ${why}`);
      setTimeout(() => connect(device), 1000);
    };
  };
  devices.forEach(connect);
}

if (import.meta.main) start("ws://office:10000", process.argv[2]);
