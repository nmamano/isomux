// What the live checks for Windows share: the click that a person would make to
// give a check's own window the focus. The companion never does this.
import type { DesktopCalls } from "../windows-desktop";

// One real left click at a point, only when the window is what is there. Puts
// the pointer back. The answer says why there was no click.
export function loadClick(desktop: DesktopCalls) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- bun:ffi only on Windows
  const ffi = require("bun:ffi") as typeof import("bun:ffi");
  const { dlopen, FFIType, ptr } = ffi;
  const user32 = dlopen("user32.dll", {
    SetCursorPos: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    // A POINT by value: x in the low half, y in the high half.
    WindowFromPoint: { args: [FFIType.u64], returns: FFIType.u64 },
    GetAncestor: { args: [FFIType.u64, FFIType.u32], returns: FFIType.u64 },
    GetSystemMetrics: { args: [FFIType.i32], returns: FFIType.i32 },
    GetAsyncKeyState: { args: [FFIType.i32], returns: FFIType.i16 },
    SendInput: {
      args: [FFIType.u32, FFIType.ptr, FFIType.i32],
      returns: FFIType.u32,
    },
  }).symbols;
  const GA_ROOT = 2;
  const SM_SWAPBUTTON = 23;
  const INPUT_BYTES = 40;
  const down = (vk: number) => (user32.GetAsyncKeyState(vk) & 0x8000) !== 0;
  return async (window: number, x: number, y: number): Promise<string> => {
    const before = desktop.cursor();
    if (!before) return "no pointer";
    const at =
      BigInt.asUintN(32, BigInt(x)) | (BigInt.asUintN(32, BigInt(y)) << 32n);
    const ours = () =>
      Number(
        user32.GetAncestor(BigInt(user32.WindowFromPoint(at)), GA_ROOT),
      ) === window;
    if (!ours()) return "another window is over the place";
    // Left, right or middle button of the person.
    if (down(1) || down(2) || down(4) || desktop.modifierHeld())
      return "a button or key is held down";
    // MOUSEINPUT.dwFlags: the main button down, then up.
    const flags = user32.GetSystemMetrics(SM_SWAPBUTTON) ? [8, 16] : [2, 4];
    const inputs = new DataView(new ArrayBuffer(2 * INPUT_BYTES));
    flags.forEach((flag, i) =>
      inputs.setUint32(i * INPUT_BYTES + 20, flag, true),
    );
    try {
      user32.SetCursorPos(x, y);
      // No await between the last look and the click.
      const now = desktop.cursor();
      if (now?.x !== x || now.y !== y || !ours()) return "the pointer moved";
      if (user32.SendInput(2, ptr(inputs), INPUT_BYTES) !== 2)
        return "Windows did not take the click";
      for (let i = 0; i < 20 && desktop.foreground() !== window; i++)
        await Bun.sleep(25);
      return "clicked";
    } finally {
      user32.SetCursorPos(before.x, before.y);
    }
  };
}
