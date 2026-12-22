// The office's stop ends the download of the WhatsApp bridge package and
// waits for it (task 9f4b886b): the download writes in the state folder, and
// one that outlived the stop made the next test's boot fail when it removed
// that folder.
//
// Seam: startTestServer() with its own whatsappInstall. A new link starts
// the download; what a boot does with it is in whatsapp/supervisor.test.ts.

import { afterEach, expect, it } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { whatsappSupervisor } from "../office-managers.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

it("the bridge package download has ended when the office's stop resolves", async () => {
  const log: string[] = [];
  let started!: () => void;
  const downloading = new Promise<void>((r) => (started = r));
  server = await startTestServer({
    startServer: {
      // As the real one: it ends some time after the abort, not at once.
      whatsappInstall: async (_dir, signal) => {
        log.push("start");
        started();
        await new Promise((r) => signal.addEventListener("abort", r));
        await Bun.sleep(50);
        log.push("end");
        return 1;
      },
    },
  });
  void whatsappSupervisor.link("u-linking", { method: "qr" });
  await downloading;
  expect(log).toEqual(["start"]);

  await server.stop();
  expect(log).toEqual(["start", "end"]);
});
