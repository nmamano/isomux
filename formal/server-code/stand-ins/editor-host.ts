// Model only: the files of the hosts. A read, a save and a poll answer in steps of their own.
export type FileWatcher = any;
export const editorHost = {
  waiting: [] as {
    kind: "open" | "save";
    agent: string;
    by?: string;
    answer: () => void;
  }[],
  watches: [] as { onEvent: (event: any) => void; stopped: boolean }[],
  saved: [] as string[],
  known: (_agent: string): boolean => true,
};
const wait = <T>(kind: "open" | "save", agent: string, value: () => T) =>
  new Promise<T>((resolve) => {
    editorHost.waiting = [
      ...editorHost.waiting,
      { kind, agent, answer: () => resolve(value()) },
    ];
  });
export const agentManager = {
  openEditorFile: async (agent: string, path: string) => {
    if (!editorHost.known(agent)) return { ok: false, error: "not_agent" };
    return {
      ok: true,
      host: null,
      result: await wait("open", agent, () => ({
        kind: "ok",
        path,
        content: "text",
        mtime: 1,
        language: "text",
        size: 4,
        rev: 1,
        sig: "s",
      })),
    };
  },
  saveEditorFile: async (agent: string, _path: string, content: string) => {
    if (!editorHost.known(agent)) return null;
    return wait("save", agent, () => {
      editorHost.saved = [...editorHost.saved, agent + content];
      return { kind: "ok", mtime: 2, rev: 2 };
    });
  },
  resolveEditorPathForAgent: (agent: string, path: string) =>
    editorHost.known(agent) ? { path, host: null } : null,
} as any;
export const watchFile = (
  _path: string,
  onEvent: (event: any) => void,
  ..._rest: unknown[]
): any => {
  const watch = { onEvent, stopped: false };
  editorHost.watches = [...editorHost.watches, watch];
  return watch;
};
export const stopWatch = (watch: any) => {
  watch.stopped = true;
  editorHost.watches = editorHost.watches.filter((one) => one !== watch);
};
