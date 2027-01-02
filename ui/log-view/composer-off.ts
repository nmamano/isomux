// The props of one composer button that is off while the field beside it may be
// on: disabled, and dim as the buttons of a composer that is off as a whole
// (data-composer-off in ui/styles.ts).
export function offUnless(on: boolean): {
  disabled: boolean;
  "data-composer-off"?: "";
} {
  return on ? { disabled: false } : { disabled: true, "data-composer-off": "" };
}
