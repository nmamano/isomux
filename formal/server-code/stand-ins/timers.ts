// Model only: timers that never run. Their names inside are others, because the search has functions of its own with the names of the timers.
const never = (_run: () => void, _ms?: number): any => 0;
const neverAgain = (_run: () => void, _ms?: number): any => ({
  unref: () => {},
});
const nothing = (_timer: any) => {};
export {
  never as setTimeout,
  nothing as clearTimeout,
  neverAgain as setInterval,
  nothing as clearInterval,
};
