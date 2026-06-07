import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { Socket } from "node:net";
import path from "node:path";
import { reasonPhrase } from "./errors.ts";
import { mimeTypeFor, withCharset } from "./mime.ts";

export interface ResponseInit {
  socket: Socket;
  method: string;
  /** Whether the connection should be kept alive after this response. */
  keepAlive: boolean;
  serverName: string;
}

interface HeaderEntry {
  name: string;
  value: string | number | string[];
}

/**
 * Chainable HTTP response writer. Always emits a correct `Content-Length`
 * (so keep-alive framing stays valid), strips CRLF from header values to
 * prevent response splitting, and omits the body for HEAD requests.
 */
export class LoomResponse {
  statusCode = 200;

  private readonly socket: Socket;
  private readonly method: string;
  private readonly keepAlive: boolean;
  private readonly serverName: string;
  private readonly headers = new Map<string, HeaderEntry>();

  headersSent = false;
  finished = false;
  /** Set when the raw socket is taken over (e.g. for SSE). */
  hijacked = false;

  private readonly finishPromise: Promise<void>;
  private resolveFinish!: () => void;

  constructor(init: ResponseInit) {
    this.socket = init.socket;
    this.method = init.method;
    this.keepAlive = init.keepAlive;
    this.serverName = init.serverName;
    this.finishPromise = new Promise((resolve) => {
      this.resolveFinish = resolve;
    });
  }

  /** Resolves once the response has been fully handed to the socket. */
  whenFinished(): Promise<void> {
    return this.finishPromise;
  }

  /** Whether this response wants to keep the connection open. */
  get keepConnectionAlive(): boolean {
    return this.keepAlive;
  }

  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  set(name: string, value: string | number | string[]): this {
    this.headers.set(name.toLowerCase(), { name, value: sanitize(value) });
    return this;
  }

  getHeader(name: string): string | number | string[] | undefined {
    return this.headers.get(name.toLowerCase())?.value;
  }

  removeHeader(name: string): this {
    this.headers.delete(name.toLowerCase());
    return this;
  }

  /** Set the Content-Type (textual types gain a charset automatically). */
  type(contentType: string): this {
    return this.set("Content-Type", withCharset(contentType));
  }

  json(data: unknown): void {
    const body = Buffer.from(JSON.stringify(data ?? null), "utf8");
    if (!this.headers.has("content-type")) {
      this.type("application/json");
    }
    this.sendBuffer(body);
  }

  html(markup: string): void {
    if (!this.headers.has("content-type")) this.type("text/html");
    this.sendBuffer(Buffer.from(markup, "utf8"));
  }

  text(value: string): void {
    if (!this.headers.has("content-type")) this.type("text/plain");
    this.sendBuffer(Buffer.from(value, "utf8"));
  }

  /**
   * Content-negotiating send: objects/arrays become JSON, strings become
   * `text/html`, and Buffers are sent as-is.
   */
  send(body: string | Buffer | object): void {
    if (Buffer.isBuffer(body)) {
      if (!this.headers.has("content-type")) this.type("application/octet-stream");
      this.sendBuffer(body);
      return;
    }
    if (typeof body === "string") {
      this.html(body);
      return;
    }
    this.json(body);
  }

  redirect(location: string, status = 302): void {
    this.statusCode = status;
    this.set("Location", location);
    this.sendBuffer(Buffer.alloc(0));
  }

  /** Stream a file from disk with the correct MIME type and Content-Length. */
  async sendFile(filePath: string): Promise<void> {
    const resolved = path.resolve(filePath);
    const stats = await stat(resolved);
    if (!stats.isFile()) {
      const err = new Error("Not a file") as NodeJS.ErrnoException;
      err.code = "ENOENT";
      throw err;
    }
    if (!this.headers.has("content-type")) {
      this.type(mimeTypeFor(resolved));
    }
    this.set("Content-Length", stats.size);
    this.writeHead();

    if (this.method === "HEAD") {
      this.settle();
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(resolved);
      stream.on("error", reject);
      stream.on("end", () => resolve());
      stream.pipe(this.socket, { end: false });
    });
    this.settle();
  }

  /** Send an already-buffered body, setting Content-Length precisely. */
  sendBuffer(body: Buffer): void {
    if (this.finished) return;
    const bodyless =
      this.statusCode === 204 || this.statusCode === 304 || this.method === "HEAD";
    this.set("Content-Length", body.length);
    this.writeHead();
    if (!bodyless && body.length > 0) {
      this.socket.write(body);
    }
    this.settle();
  }

  /**
   * Take over the raw socket (used by SSE). Writes the status line + headers,
   * marks the response finished so the app won't send a default body, and
   * returns the socket for the caller to write to directly.
   */
  hijack(): Socket {
    this.writeHead();
    this.hijacked = true;
    this.settle();
    return this.socket;
  }

  private writeHead(): void {
    if (this.headersSent) return;
    this.headersSent = true;

    if (!this.headers.has("date")) {
      this.set("Date", new Date().toUTCString());
    }
    if (!this.headers.has("server")) {
      this.set("Server", this.serverName);
    }
    if (!this.headers.has("connection")) {
      this.set("Connection", this.keepAlive ? "keep-alive" : "close");
    }

    const phrase = reasonPhrase(this.statusCode);
    let head = `HTTP/1.1 ${this.statusCode} ${phrase}\r\n`;
    for (const { name, value } of this.headers.values()) {
      if (Array.isArray(value)) {
        for (const v of value) head += `${name}: ${v}\r\n`;
      } else {
        head += `${name}: ${value}\r\n`;
      }
    }
    head += "\r\n";
    this.socket.write(Buffer.from(head, "latin1"));
  }

  private settle(): void {
    if (this.finished) return;
    this.finished = true;
    this.resolveFinish();
  }
}

function sanitize(value: string | number | string[]): string | number | string[] {
  if (typeof value === "number") return value;
  if (Array.isArray(value)) return value.map((v) => stripCRLF(v));
  return stripCRLF(value);
}

function stripCRLF(value: string): string {
  return value.replace(/[\r\n]/g, "");
}
