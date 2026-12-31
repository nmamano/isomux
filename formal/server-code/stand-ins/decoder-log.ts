// Model only: the text of the last read (fs-log.ts), not its bytes.
import { readText } from "./fs-log.ts";
export class StringDecoder {
  write(_chunk: unknown) {
    return readText();
  }
}
