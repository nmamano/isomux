// Model only: timers that the model lets pass, by their length. Their names inside are others, because the search has functions of its own with
// the names of the timers. The silence of a socket (45 s) and the office's wait for an answer (90 s) never pass.
export const alarms = {
  waiting: [] as { id: number; ms: number; run: () => void }[],
  last: 0,
};
const setAlarm = (run: () => void, ms = 0): any => {
  if (ms === 45000 || ms === 90000) return 0;
  alarms.last = alarms.last + 1;
  const id = alarms.last;
  alarms.waiting = [...alarms.waiting, { id, ms, run }];
  return id;
};
const clearAlarm = (id: any) => {
  if (id) alarms.waiting = alarms.waiting.filter((alarm) => alarm.id !== id);
};
export { setAlarm as setTimeout, clearAlarm as clearTimeout };
