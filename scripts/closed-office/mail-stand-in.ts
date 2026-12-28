// A stand-in mail server for the closed test office (README.md in this
// folder). It runs in the office container, as root, because Isomux sends mail
// without TLS only to its own machine. It takes every mail and keeps it in
// DIR, mode 0600: the mails hold sign-in codes, and members have a shell there.
//
//   bun mail-stand-in.js DIR PORT
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, port] = process.argv.slice(2);
mkdirSync(dir, { recursive: true, mode: 0o700 });

interface Session {
  buffer: string;
  /** The lines of the mail since DATA; null outside of it. */
  mail: string[] | null;
  /** The answers of AUTH LOGIN that are still to come. */
  asked: number;
}

Bun.listen<Session>({
  hostname: "127.0.0.1",
  port: Number(port),
  socket: {
    open(socket) {
      socket.data = { buffer: "", mail: null, asked: 0 };
      socket.write("220 mail.closed.test ready\r\n");
    },
    data(socket, chunk) {
      const { data } = socket;
      const say = (line: string) => socket.write(`${line}\r\n`);
      data.buffer += chunk.toString("utf8");
      for (;;) {
        const end = data.buffer.indexOf("\r\n");
        if (end < 0) return;
        const line = data.buffer.slice(0, end);
        data.buffer = data.buffer.slice(end + 2);
        if (data.mail) {
          if (line !== ".") {
            data.mail.push(line.startsWith("..") ? line.slice(1) : line);
            continue;
          }
          const file = `${String(Date.now())}-${crypto.randomUUID()}.eml`;
          writeFileSync(join(dir, file), data.mail.join("\n"), { mode: 0o600 });
          data.mail = null;
          say("250 kept");
        } else if (data.asked > 0) {
          data.asked--;
          say(data.asked > 0 ? "334 UGFzc3dvcmQ6" : "235 welcome");
        } else if (/^EHLO/i.test(line)) {
          say("250-mail.closed.test");
          say("250 AUTH PLAIN LOGIN");
        } else if (/^AUTH PLAIN \S/i.test(line)) say("235 welcome");
        else if (/^AUTH/i.test(line)) {
          data.asked = /LOGIN$/i.test(line) ? 2 : 1;
          say("334 VXNlcm5hbWU6");
        } else if (/^DATA/i.test(line)) {
          data.mail = [];
          say("354 go on");
        } else if (/^QUIT/i.test(line)) {
          say("221 bye");
          socket.end();
        } else say("250 ok");
      }
    },
  },
});
