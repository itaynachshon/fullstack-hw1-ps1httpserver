import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { LoomRequest } from "./request.ts";
import type { LoomResponse } from "./response.ts";
import { mimeTypeFor } from "./mime.ts";
import type { StaticOptions } from "./types.ts";

export type HtmlTransform = (html: Buffer, filePath: string) => Buffer;

/**
 * A static file mount. Maps a URL prefix onto a directory on disk, guards
 * against directory traversal, resolves index files, and serves with correct
 * MIME types and conditional-GET caching.
 */
export class StaticMount {
  readonly prefix: string;
  readonly root: string;
  private readonly index: string | false;
  private readonly cache: boolean;
  /** Optional HTML rewriter (used by Loom Live to inject its client script). */
  htmlTransform?: HtmlTransform;

  constructor(prefix: string, root: string, options: StaticOptions = {}) {
    this.prefix = normalizePrefix(prefix);
    this.root = path.resolve(root);
    this.index = options.index ?? "index.html";
    this.cache = options.cache ?? true;
  }

  /** Attempt to serve the request. Returns true only when a response was sent. */
  async tryServe(req: LoomRequest, res: LoomResponse): Promise<boolean> {
    if (req.method !== "GET" && req.method !== "HEAD") return false;

    const rel = this.stripPrefix(req.path);
    if (rel === null) return false;

    const target = this.resolveSafe(rel);
    if (target === null) {
      res.status(403).type("text/plain").send("Forbidden");
      return true;
    }

    let filePath = target;
    let stats = await statOrNull(filePath);

    if (stats?.isDirectory()) {
      if (this.index === false) return false;
      filePath = path.join(filePath, this.index);
      stats = await statOrNull(filePath);
    }

    if (!stats || !stats.isFile()) return false;

    const ext = path.extname(filePath).toLowerCase();
    const isHtml = ext === ".html" || ext === ".htm";

    // Conditional GET (ETag / Last-Modified) for cacheable, non-transformed files.
    const etag = `W/"${stats.size}-${stats.mtimeMs.toString(36)}"`;
    if (this.cache && !(isHtml && this.htmlTransform)) {
      res.set("ETag", etag);
      res.set("Last-Modified", stats.mtime.toUTCString());
      res.set("Cache-Control", "no-cache");
      if (isFresh(req, etag, stats.mtime)) {
        res.status(304).sendBuffer(Buffer.alloc(0));
        return true;
      }
    }

    if (isHtml && this.htmlTransform) {
      const raw = await readFile(filePath);
      const transformed = this.htmlTransform(raw, filePath);
      res.type(mimeTypeFor(filePath)).status(200).sendBuffer(transformed);
      return true;
    }

    await res.sendFile(filePath);
    return true;
  }

  private stripPrefix(reqPath: string): string | null {
    if (this.prefix === "") return reqPath;
    if (reqPath === this.prefix) return "/";
    if (reqPath.startsWith(this.prefix + "/")) {
      return reqPath.slice(this.prefix.length);
    }
    return null;
  }

  private resolveSafe(rel: string): string | null {
    const target = path.resolve(this.root, "." + path.posix.normalize(rel));
    const relative = path.relative(this.root, target);
    if (relative === "") return target; // root itself
    if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
    return target;
  }
}

function isFresh(req: LoomRequest, etag: string, mtime: Date): boolean {
  const inm = req.get("if-none-match");
  if (inm && inm.split(",").some((t) => t.trim() === etag)) return true;
  const ims = req.get("if-modified-since");
  if (ims) {
    const since = Date.parse(ims);
    if (!Number.isNaN(since) && mtime.getTime() <= since + 999) return true;
  }
  return false;
}

async function statOrNull(filePath: string) {
  try {
    return await stat(filePath);
  } catch {
    return null;
  }
}

function normalizePrefix(prefix: string): string {
  if (!prefix || prefix === "/") return "";
  let p = prefix.startsWith("/") ? prefix : "/" + prefix;
  if (p.endsWith("/")) p = p.slice(0, -1);
  return p;
}

/** Compute a strong ETag for an in-memory buffer (used by transformed HTML). */
export function bufferETag(buf: Buffer): string {
  return `"${createHash("sha1").update(buf).digest("base64").slice(0, 16)}"`;
}
