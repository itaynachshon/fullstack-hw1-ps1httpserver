import path from "node:path";

/** Extension (with leading dot, lowercased) -> MIME type. */
const MIME_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".json": "application/json",
  ".txt": "text/plain",
  ".xml": "application/xml",
  ".csv": "text/csv",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".pdf": "application/pdf",
  ".wasm": "application/wasm",
};

/** Types that should carry an explicit UTF-8 charset. */
const TEXT_TYPES = new Set([
  "text/html",
  "text/css",
  "text/plain",
  "text/csv",
  "application/javascript",
  "application/json",
  "application/xml",
  "image/svg+xml",
]);

/** Resolve a Content-Type from a file path, including charset for text. */
export function mimeTypeFor(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const base = MIME_TYPES[ext] ?? "application/octet-stream";
  return withCharset(base);
}

/** Append `; charset=utf-8` to textual content types. */
export function withCharset(contentType: string): string {
  const base = contentType.split(";")[0]?.trim() ?? contentType;
  if (TEXT_TYPES.has(base) && !/charset=/i.test(contentType)) {
    return `${contentType}; charset=utf-8`;
  }
  return contentType;
}
