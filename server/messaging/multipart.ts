// A multipart/form-data body that streams its files from disk (task
// 9074113e). Built by hand: FormData turns each line break of a text field
// into CRLF, and a caption must reach Telegram as written; FormData and a
// Blob that joins bytes with a Bun.file also read or drop the file. A name
// or file name has its quotes and line breaks percent-encoded, as FormData
// does.

import { randomBytes } from "crypto";
import { stat } from "fs/promises";

// One file part: the bytes are read only while the body is sent.
export interface MultipartFile {
  name: string;
  mediaType: string;
  data: Blob;
}

export interface MultipartBody {
  contentType: string;
  // The bytes of the whole body: the content-length.
  length: number;
  // A new stream of the body, one chunk per pull; a stream reads once, so a
  // retry asks for another. It errors when a file gives more or fewer bytes
  // than its size when the body was built.
  stream(): ReadableStream<Uint8Array>;
}

// The path of a Blob that Bun.file made (a Blob, not a File, with a name),
// else null.
function diskPath(blob: Blob): string | null {
  const name = (blob as { name?: unknown }).name;
  return !(blob instanceof File) && typeof name === "string" ? name : null;
}

export function multipartBody(
  fields: [string, string][],
  files: [string, MultipartFile][],
): MultipartBody {
  const boundary = `isomux-${randomBytes(16).toString("hex")}`;
  const quoted = (v: string) =>
    v.replace(/"/g, "%22").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const enc = new TextEncoder();
  const head = (name: string) =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${quoted(name)}"`;
  // The parts in order: bytes as they are, and each file with its size now.
  const parts: (Uint8Array | { blob: Blob; size: number })[] = [];
  for (const [name, value] of fields)
    parts.push(enc.encode(`${head(name)}\r\n\r\n${value}\r\n`));
  for (const [name, file] of files)
    parts.push(
      enc.encode(
        `${head(name)}; filename="${quoted(file.name)}"\r\nContent-Type: ${file.mediaType.replace(/[\r\n]/g, "")}\r\n\r\n`,
      ),
      { blob: file.data, size: file.data.size },
      enc.encode("\r\n"),
    );
  parts.push(enc.encode(`--${boundary}--\r\n`));
  const length = parts.reduce(
    (n, p) => n + (p instanceof Uint8Array ? p.length : p.size),
    0,
  );

  function stream(): ReadableStream<Uint8Array> {
    let index = 0;
    // The file being read, and how many of its bytes came so far.
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let read = 0;
    const release = async (reason?: unknown) => {
      const current = reader;
      reader = null;
      await current?.cancel(reason).catch(() => {});
    };
    // The next chunk of the body, or null at its end.
    async function next(): Promise<Uint8Array | null> {
      for (;;) {
        const part = parts[index];
        if (part === undefined) return null;
        if (part instanceof Uint8Array) {
          index++;
          return part;
        }
        reader ??= part.blob.stream().getReader();
        const chunk = await reader.read();
        if (chunk.done) {
          reader = null;
          if (read !== part.size)
            throw new Error("a file became shorter while it was sent");
          // Bun stops a file's stream at the size it saw first: a file that
          // grew shows only on disk.
          const path = diskPath(part.blob);
          if (path !== null && (await stat(path)).size !== part.size)
            throw new Error("a file became longer while it was sent");
          read = 0;
          index++;
          continue;
        }
        read += chunk.value.length;
        if (read > part.size)
          throw new Error("a file became longer while it was sent");
        if (chunk.value.length > 0) return chunk.value;
      }
    }
    return new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          let chunk: Uint8Array | null;
          try {
            chunk = await next();
          } catch (error) {
            await release(error);
            throw error;
          }
          if (chunk) controller.enqueue(chunk);
          else controller.close();
        },
        cancel: release,
      },
      { highWaterMark: 0 },
    );
  }

  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    length,
    stream,
  };
}
