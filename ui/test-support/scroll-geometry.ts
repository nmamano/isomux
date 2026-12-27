// happy-dom has no layout, so a test of a scroller owns its sizes. Every
// scrollTop write is recorded, and stops at the end as in a browser. A write
// fires no scroll event: the test fires it.
export type FakeScroll = ReturnType<typeof fakeGeometry>;
export function fakeGeometry(scroller: HTMLElement) {
  const geometry = { scrollTop: 0, scrollHeight: 1000, clientHeight: 200 };
  const writes: number[] = [];
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => geometry.scrollTop,
    set: (value: number) => {
      writes.push(value);
      geometry.scrollTop = Math.min(
        value,
        geometry.scrollHeight - geometry.clientHeight,
      );
    },
  });
  Object.defineProperty(scroller, "scrollHeight", {
    configurable: true,
    get: () => geometry.scrollHeight,
  });
  Object.defineProperty(scroller, "clientHeight", {
    configurable: true,
    get: () => geometry.clientHeight,
  });
  return { geometry, writes };
}
