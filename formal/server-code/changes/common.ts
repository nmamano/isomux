// The changes that every model has. Each one leaves out something that no rule reads.
import type { Changes } from "../code.ts";
import { all, replaceFunction } from "../text.ts";

const oneCatalog = (name: string) => () =>
  `import { en } from "./en.ts";\nexport const ${name}: any = en;\n`;
// A temporary file and its rename are one step: what the disk stand-in can lose is a whole write.
const wholeWrite = all(
  ...["atomicWriteFileSync", "writeSyncedFileSync"].map((name) =>
    replaceFunction(
      name,
      `export function ${name}(path: string, data: any, _mode?: number): void {\n  writeFileSync(path, data);\n}`,
    ),
  ),
);

export const common: Changes = {
  files: {
    "server/policy/cedar.ts": () => `
// The real rules of server/policy/rules answer; search/setup.ts asks them outside of the model, because they are WASM.
export const cedarLoaded = () => true;
export const cedarLoadTried = () => true;
export const cedarLoadCount = () => 1;
export const loadCedarPolicies = () => {};
export const cedarDecide = (req: any): any => (globalThis as any).__cedar(JSON.stringify([req.action, req.principal, req.resource, req.context]));
`,
    "server/persistence/base.ts": wholeWrite,
    // What the server did last, for the report of a slow event loop.
    "server/event-loop-stall.ts": replaceFunction(
      "noteLoopActivity",
      "export function noteLoopActivity(_kind: LoopActivityKind, _label: string): void {}",
    ),
    "server/audit-store.ts": replaceFunction(
      "recordAudit",
      "export function recordAudit(_input: AuditWrite): void {}",
    ),
    "shared/i18n/zh.ts": oneCatalog("zh"),
    "shared/i18n/es.ts": oneCatalog("es"),
    "shared/i18n/ca.ts": oneCatalog("ca"),
  },
};
