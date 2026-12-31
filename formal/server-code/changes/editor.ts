// The files of an agent's folder, and the poll of a watch.
import type { Changes } from "../code.ts";

export const editor: Changes = {
  imports: {
    "./file-editor.ts": "editor-host.ts",
    "./office-managers.ts": "editor-host.ts",
  },
};
