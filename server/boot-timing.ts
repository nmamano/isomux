// Boot timing lines: each boot step that takes BOOT_STEP_LOG_MS or longer
// logs "[boot] <step> took <n> ms", and the listener logs how long after the
// process start it came up. They show where a slow restart spends its time.

// A step shorter than this logs nothing.
export const BOOT_STEP_LOG_MS = 250;

export interface BootTimingOptions {
  // Default console.log.
  log?: (line: string) => void;
  // Default performance.now().
  now?: () => number;
}

// Runs `fn` and logs its time when it is long. A promise is timed until it
// settles; its value or error goes on unchanged.
export function bootStep<T>(
  name: string,
  fn: () => T,
  options: BootTimingOptions = {},
): T {
  const now = options.now ?? (() => performance.now());
  const log = options.log ?? ((line: string) => console.log(line));
  const start = now();
  const done = () => {
    const ms = Math.round(now() - start);
    if (ms >= BOOT_STEP_LOG_MS) log(`[boot] ${name} took ${ms} ms`);
  };
  let value: T;
  try {
    value = fn();
  } catch (error) {
    done();
    throw error;
  }
  if (value instanceof Promise) {
    return value.then(
      (result: unknown) => {
        done();
        return result;
      },
      (error: unknown) => {
        done();
        throw error;
      },
    ) as T;
  }
  done();
  return value;
}

// bootStep with its options bound, as startServer gives it to a boot function
// of another module.
export type BootStep = <T>(name: string, fn: () => T) => T;

// One line with the time since the process started (performance.now()
// counts from it), for a point of the boot that is not a step.
export function bootMark(what: string, options: BootTimingOptions = {}): void {
  const now = options.now ?? (() => performance.now());
  const log = options.log ?? ((line: string) => console.log(line));
  const seconds = Math.round(now() / 100) / 10;
  log(`[boot] ${what} ${seconds} s after the process started`);
}

// The listener is up.
export function bootListening(options: BootTimingOptions = {}): void {
  bootMark("the listener is up", options);
}
