// The office's apps (server/office-apps.ts) on the real supervisor router, over the one systemd of stand-ins/systemd.ts.
import type { Changes } from "../code.ts";
import { all, edit, member } from "../text.ts";
import { apps } from "./apps.ts";

const stand = (file: string) =>
  JSON.stringify(`${import.meta.dir}/../stand-ins/${file}`);
const OUTSIDE =
  "app-widget-metadata member-app-move member-hosts office-move-swap office-lock-gate locked-member-apps lockdown lockdown-apps app-supervisor-default app-isolation-host app-launcher-reconcile app-url-reconcile".split(
    " ",
  );

export const appoffice: Changes = {
  ...apps,
  files: {
    ...apps.files,
    "server/office-apps.ts": all(
      (text) =>
        text.replace(/from "\.\/([a-z-]+)\.ts"/g, (from, file) =>
          OUTSIDE.includes(file) ? `from ${stand("apps-outside.ts")}` : from,
        ),
      edit(
        ["Bun.sleep(ms)", "modelSleep(ms)"],
        // The boot's wait for stops: a planted start leaves an app up there.
        ["Bun.sleep(100)", "modelSleep(100)"],
      ),
      (text) =>
        `import { sleep as modelSleep } from ${stand("apps-outside.ts")};\n${text}`,
    ),
    // The systemd of a member's own OS user.
    "server/member-app-host.ts": (text) =>
      [...text.matchAll(/^export (?:async )?(?:function|const|class) (\w+)/gm)]
        .map(
          ([, name]) =>
            `export const ${name}: any = () => { throw new Error("${name} is not in the model"); };`,
        )
        .join("\n"),
    "server/office-managers.ts": (text) => `
import { appRunRefusal } from "./app-may-run.ts";
import { appRegistry } from "./app-registry.ts";
import { createAppSupervisorRouter } from "./app-supervisor-router.ts";
import { modelSupervisor } from ${stand("systemd.ts")};
// No member has an OS user of their own.
export const appSupervisor = createAppSupervisorRouter({
  office: modelSupervisor as any,
  officeAppUid: () => null,
  owners: () => new Map(),
  anyIsolated: () => false,
  target: () => ({ kind: "office" }),
  memberName: (userId) => userId,
  ${member(text, "startRefusal")},
});
export const appHostingUnsupported = (): string | null => null;
// No model of the apps reads the messages.
export const messageLog = { settleAppSources: () => {} };
`,
  },
};
