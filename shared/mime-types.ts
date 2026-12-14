// Extension → MIME type lookup, shared between /api/files response headers
// (server/mime-types.ts), emitAgentReadFile attachment inference, legacy log
// entries (loadLog), and the iPhone Home Screen file viewer, which shows a
// file only when the browser draws its type (ui/home-screen-file.ts). Active
// types (HTML, SVG, XML) are safe to name here because every file route
// serves them under untrustedFileHeaders (server/auth-middleware.ts).

const EXT_TO_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  csv: "text/csv",
  xml: "text/xml",
  html: "text/html",
  css: "text/css",
  yaml: "text/yaml",
  yml: "text/yaml",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
};

export const DEFAULT_MIME = "application/octet-stream";

export function mimeTypeForFilename(filename: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot <= 0) return DEFAULT_MIME;
  const ext = filename.slice(dot + 1).toLowerCase();
  return EXT_TO_MIME[ext] ?? DEFAULT_MIME;
}
