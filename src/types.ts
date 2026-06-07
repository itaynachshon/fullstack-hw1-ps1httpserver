import type { LoomRequest } from "./request.ts";
import type { LoomResponse } from "./response.ts";

export type HttpMethod =
  | "GET"
  | "POST"
  | "PUT"
  | "DELETE"
  | "PATCH"
  | "HEAD"
  | "OPTIONS";

/** A terminal route handler. May be sync or async. */
export type Handler = (
  req: LoomRequest,
  res: LoomResponse,
) => void | Promise<void>;

/**
 * Middleware runs before route handlers. Call `next()` to continue the
 * pipeline, or send a response to short-circuit it.
 */
export type Middleware = (
  req: LoomRequest,
  res: LoomResponse,
  next: () => Promise<void>,
) => void | Promise<void>;

/** A header value as parsed from the wire. */
export type HeaderValue = string | string[];

export interface ParsedRequest {
  method: string;
  /** Raw request target, e.g. "/users?page=1". */
  target: string;
  httpVersion: string;
  /** Lowercased header name -> value (array when the header repeats). */
  headers: Map<string, HeaderValue>;
  /** Header lines exactly as received, for inspection. */
  rawHeaders: string[];
  body: Buffer;
}

export interface AppOptions {
  /** Max bytes for the request header block before a 431 is returned. */
  maxHeaderSize?: number;
  /** Max bytes for a request body before a 413 is returned. */
  maxBodySize?: number;
  /** Idle socket timeout in milliseconds (keep-alive). */
  keepAliveTimeout?: number;
  /** Value sent in the `Server` response header. */
  serverName?: string;
}

export interface StaticOptions {
  /** Enable Loom Live (live-reload + request inspector). */
  live?: boolean;
  /** Index file served for directory paths. Defaults to "index.html". */
  index?: string | false;
  /** Send ETag / Last-Modified and answer conditional GETs. Defaults to true. */
  cache?: boolean;
}

export type NextFunction = () => Promise<void>;
