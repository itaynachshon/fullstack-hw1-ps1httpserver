import { HttpError } from "./errors.ts";
import type { Middleware } from "./types.ts";

export interface BodyOptions {
  /** Reject bodies larger than this many bytes with 413. */
  limit?: number;
}

const DEFAULT_LIMIT = 1024 * 1024; // 1 MB

/**
 * Parse `application/json` bodies into `req.body`. Malformed JSON yields a
 * clean 400 instead of crashing the handler.
 */
export function json(options: BodyOptions = {}): Middleware {
  const limit = options.limit ?? DEFAULT_LIMIT;
  return async (req, _res, next) => {
    if (hasBody(req.rawBody) && req.is("application/json")) {
      enforceLimit(req.rawBody, limit);
      const text = req.rawBody.toString("utf8").trim();
      try {
        req.body = text.length === 0 ? undefined : JSON.parse(text);
      } catch {
        throw new HttpError(400, "Invalid JSON body");
      }
    }
    await next();
  };
}

/** Parse `application/x-www-form-urlencoded` bodies into `req.body`. */
export function urlencoded(options: BodyOptions = {}): Middleware {
  const limit = options.limit ?? DEFAULT_LIMIT;
  return async (req, _res, next) => {
    if (hasBody(req.rawBody) && req.is("application/x-www-form-urlencoded")) {
      enforceLimit(req.rawBody, limit);
      const params = new URLSearchParams(req.rawBody.toString("utf8"));
      const out: Record<string, string | string[]> = {};
      for (const key of new Set(params.keys())) {
        const all = params.getAll(key);
        out[key] = all.length > 1 ? all : all[0]!;
      }
      req.body = out;
    }
    await next();
  };
}

/** Expose the body as a UTF-8 string on `req.body`. */
export function text(options: BodyOptions = {}): Middleware {
  const limit = options.limit ?? DEFAULT_LIMIT;
  return async (req, _res, next) => {
    if (hasBody(req.rawBody) && req.is("text/")) {
      enforceLimit(req.rawBody, limit);
      req.body = req.rawBody.toString("utf8");
    }
    await next();
  };
}

/** Expose the raw Buffer body on `req.body`. */
export function raw(options: BodyOptions = {}): Middleware {
  const limit = options.limit ?? DEFAULT_LIMIT;
  return async (req, _res, next) => {
    if (hasBody(req.rawBody)) {
      enforceLimit(req.rawBody, limit);
      req.body = req.rawBody;
    }
    await next();
  };
}

function hasBody(body: Buffer): boolean {
  return body.length > 0;
}

function enforceLimit(body: Buffer, limit: number): void {
  if (body.length > limit) {
    throw new HttpError(413, "Payload too large");
  }
}
