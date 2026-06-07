import type { Socket } from "node:net";
import { HttpError } from "./errors.ts";
import type { HeaderValue, ParsedRequest } from "./types.ts";

/**
 * A parsed, ergonomic view of an incoming HTTP request. Header access is
 * case-insensitive; `body` is populated lazily by body-parser middleware.
 */
export class LoomRequest {
  readonly socket: Socket;
  readonly method: string;
  readonly httpVersion: string;
  readonly target: string;
  readonly path: string;
  readonly query: Record<string, string | string[]>;
  readonly headers: Map<string, HeaderValue>;
  readonly rawHeaders: string[];
  /** Raw request body bytes (always available, even before parsing). */
  readonly rawBody: Buffer;

  /** Route parameters, filled in by the router (e.g. `/users/:id`). */
  params: Record<string, string> = {};
  /** Parsed body, set by a body parser middleware. `undefined` until then. */
  body: unknown = undefined;
  /** Per-request scratch space for middleware to share data. */
  readonly locals: Record<string, unknown> = {};

  constructor(parsed: ParsedRequest, socket: Socket) {
    this.socket = socket;
    this.method = parsed.method;
    this.httpVersion = parsed.httpVersion;
    this.target = parsed.target;
    this.headers = parsed.headers;
    this.rawHeaders = parsed.rawHeaders;
    this.rawBody = parsed.body;

    const qIndex = parsed.target.indexOf("?");
    const rawPath = qIndex === -1 ? parsed.target : parsed.target.slice(0, qIndex);
    const rawQuery = qIndex === -1 ? "" : parsed.target.slice(qIndex + 1);

    this.path = decodePath(rawPath);
    this.query = parseQuery(rawQuery);
  }

  /** Case-insensitive header lookup. Arrays are joined with ", ". */
  get(name: string): string | undefined {
    const value = this.headers.get(name.toLowerCase());
    if (value === undefined) return undefined;
    return Array.isArray(value) ? value.join(", ") : value;
  }

  /** True when the Content-Type matches (substring) the given type. */
  is(type: string): boolean {
    const ct = this.get("content-type");
    return ct ? ct.toLowerCase().includes(type.toLowerCase()) : false;
  }
}

function decodePath(rawPath: string): string {
  if (rawPath.includes("\0")) {
    throw new HttpError(400, "Null byte in path");
  }
  try {
    const decoded = decodeURIComponent(rawPath);
    if (decoded.includes("\0")) {
      throw new HttpError(400, "Null byte in path");
    }
    return decoded;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, "Malformed percent-encoding in path");
  }
}

function parseQuery(rawQuery: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  if (!rawQuery) return out;
  const params = new URLSearchParams(rawQuery);
  for (const key of new Set(params.keys())) {
    const all = params.getAll(key);
    out[key] = all.length > 1 ? all : all[0]!;
  }
  return out;
}
