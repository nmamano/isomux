// Model only: the store holds in the part of a call that runs at once.
export class AsyncLocalStorage<T = any> {
  value: T | undefined = undefined;
  constructor(..._args: any[]) {}
  run<R>(value: T, step: () => R): R {
    const before = this.value;
    this.value = value;
    try {
      return step();
    } finally {
      this.value = before;
    }
  }
  getStore() {
    return this.value;
  }
}
