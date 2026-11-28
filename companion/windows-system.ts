// Windows programs the companion starts, by full path under the system
// folder, so a program of the same name earlier in PATH never runs instead.
import { win32 } from "node:path";

export function systemProgram(...parts: string[]): string {
  const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  return win32.join(root, "System32", ...parts);
}

export const POWERSHELL = () =>
  systemProgram("WindowsPowerShell", "v1.0", "powershell.exe");
export const REG = () => systemProgram("reg.exe");
