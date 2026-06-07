/** Reason phrases for the status codes Loom produces. */
export const REASON_PHRASES: Record<number, string> = {
  100: "Continue",
  200: "OK",
  201: "Created",
  204: "No Content",
  301: "Moved Permanently",
  302: "Found",
  303: "See Other",
  304: "Not Modified",
  307: "Temporary Redirect",
  308: "Permanent Redirect",
  400: "Bad Request",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  408: "Request Timeout",
  411: "Length Required",
  413: "Payload Too Large",
  414: "URI Too Long",
  431: "Request Header Fields Too Large",
  500: "Internal Server Error",
  501: "Not Implemented",
  505: "HTTP Version Not Supported",
};

export function reasonPhrase(status: number): string {
  return REASON_PHRASES[status] ?? "Unknown";
}

/**
 * An error that carries an HTTP status. Thrown anywhere in the request
 * lifecycle, it is translated into a clean response instead of a crash.
 */
export class HttpError extends Error {
  readonly status: number;
  readonly expose: boolean;

  constructor(status: number, message?: string, expose = true) {
    super(message ?? reasonPhrase(status));
    this.name = "HttpError";
    this.status = status;
    this.expose = expose;
  }
}

/** Render a minimal, safe HTML error page. */
export function errorPage(status: number, message?: string): string {
  const phrase = reasonPhrase(status);
  const detail = message && message !== phrase ? escapeHtml(message) : "";
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    `<title>${status} ${phrase}</title>`,
    "<style>body{font:16px system-ui,sans-serif;margin:3rem auto;max-width:40rem;color:#222}" +
      "h1{font-size:1.4rem}code{background:#f4f4f5;padding:.15rem .35rem;border-radius:.25rem}</style>",
    "</head><body>",
    `<h1>${status} &middot; ${phrase}</h1>`,
    detail ? `<p><code>${detail}</code></p>` : "",
    "<hr><p>Served by Loom</p>",
    "</body></html>",
  ].join("");
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
