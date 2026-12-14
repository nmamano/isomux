// File response headers of the chat file routes: the Content-Type and the
// ?download header. The extension → MIME list is in shared/mime-types.ts.

import { mimeTypeForFilename } from "../shared/mime-types.ts";

export { mimeTypeForFilename };

// Content-Type for an HTTP *response* serving a file. Same lookup as
// mimeTypeForFilename, but appends charset=utf-8 for text-based types so
// browsers (notably on Windows) don't fall back to a legacy codepage and
// render mojibake. Kept separate from mimeTypeForFilename because that value
// is also stored as attachment mediaType, which should stay charset-free.
export function httpContentTypeForFilename(filename: string): string {
  const mime = mimeTypeForFilename(filename);
  if (mime.startsWith("text/") || mime === "application/json") {
    return `${mime}; charset=utf-8`;
  }
  return mime;
}

// Content-Disposition for a file served with ?download=<name>: save it under
// the name the client asks for (chat attachments keep their original name only
// in the log entry). Control characters and path parts go; a name left empty,
// "." or ".." falls back to the server filename. filename= is a printable-ASCII
// fallback for old clients, filename* the exact UTF-8 name (RFC 6266).
function attachmentDisposition(
  requested: string,
  serverFilename: string,
): string {
  const stripped = requested
    // eslint-disable-next-line no-control-regex -- control chars are the point
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/.*[/\\]/, "");
  const name =
    stripped === "" || stripped === "." || stripped === ".."
      ? serverFilename
      : stripped;
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

// ?download=<name> (the chat's download button): save under that name.
export function downloadHeader(
  query: URLSearchParams,
  serverFilename: string,
): Record<string, string> {
  const requested = query.get("download");
  if (requested === null) return {};
  return {
    "Content-Disposition": attachmentDisposition(requested, serverFilename),
  };
}
