// Model only: the processes of one computer, their file lock and their short waits.
export const computer = {
  pid: 1,
  alive: [1] as number[],
  locks: {} as Record<string, number>,
  platform: "win32" as string,
};
export const process: any = {
  get pid() {
    return computer.pid;
  },
  get platform() {
    return computer.platform;
  },
  env: {},
  getuid: () => 1000,
  kill: (pid: number) => {
    if (!computer.alive.includes(pid))
      throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
  },
};
// One holder per file; the lock is free when its process ends.
export const osLock = (path: string) => {
  const holder = computer.locks[path];
  if (holder !== undefined && computer.alive.includes(holder)) return undefined;
  const pid = computer.pid;
  computer.locks = { ...computer.locks, [path]: pid };
  return () => {
    const { [path]: _freed, ...rest } = computer.locks;
    computer.locks = rest;
  };
};
// The processes that wait 100 ms in takeLock.
export const naps = { waiting: [] as { pid: number; wake: () => void }[] };
export const nap = (_ms: number) =>
  new Promise<void>((wake) => {
    naps.waiting = [...naps.waiting, { pid: computer.pid, wake }];
  });
// Which locks the running process holds: the module has one Map per process, and here all processes share the module.
export const heldBy = {
  all: {} as Record<string, () => void>,
  key: (path: string) => computer.pid + " " + path,
  has: (path: string) => heldBy.key(path) in heldBy.all,
  get: (path: string) => heldBy.all[heldBy.key(path)],
  set: (path: string, free: () => void) => {
    heldBy.all = { ...heldBy.all, [heldBy.key(path)]: free };
  },
  delete: (path: string) => {
    const { [heldBy.key(path)]: _gone, ...rest } = heldBy.all;
    heldBy.all = rest;
  },
};
