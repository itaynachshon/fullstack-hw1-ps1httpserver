import { HttpError } from "./errors.ts";
import type { HeaderValue, ParsedRequest } from "./types.ts";

const CRLF = Buffer.from("\r\n");
const DOUBLE_CRLF = Buffer.from("\r\n\r\n");

const DEFAULT_MAX_HEADER = 16 * 1024; // 16 KB
const DEFAULT_MAX_BODY = 5 * 1024 * 1024; // 5 MB

export interface ParserOptions {
  maxHeaderSize?: number;
  maxBodySize?: number;
  /**
   * Invoked once per message when a body is still pending and the client sent
   * `Expect: 100-continue`. The app uses this to write `100 Continue` so the
   * client releases the body (otherwise the request would deadlock).
   */
  onContinue?: () => void;
}

/**
 * Incremental, Buffer-based HTTP/1.1 request parser.
 *
 * The app feeds raw TCP chunks via `append()` and pulls complete requests with
 * `parseNext()`. The parser never converts the whole payload to a string (so
 * binary bodies survive intact) and leaves trailing bytes in the buffer so the
 * next pipelined request can be parsed on the following call.
 */
export class HttpParser {
  private buf: Buffer = Buffer.alloc(0);
  private readonly maxHeaderSize: number;
  private readonly maxBodySize: number;
  private readonly onContinue: (() => void) | undefined;
  private continueSignaled = false;

  constructor(options: ParserOptions = {}) {
    this.maxHeaderSize = options.maxHeaderSize ?? DEFAULT_MAX_HEADER;
    this.maxBodySize = options.maxBodySize ?? DEFAULT_MAX_BODY;
    this.onContinue = options.onContinue;
  }

  append(chunk: Buffer): void {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
  }

  /** Bytes currently buffered but not yet consumed. */
  get buffered(): number {
    return this.buf.length;
  }

  /**
   * Attempt to parse exactly one complete request. Returns the request when a
   * full message is available, or `null` when more bytes are needed. Throws an
   * {@link HttpError} on a protocol violation.
   */
  parseNext(): ParsedRequest | null {
    const headerEnd = this.buf.indexOf(DOUBLE_CRLF);
    if (headerEnd === -1) {
      if (this.buf.length > this.maxHeaderSize) {
        throw new HttpError(431, "Request header fields too large");
      }
      return null;
    }
    if (headerEnd > this.maxHeaderSize) {
      throw new HttpError(431, "Request header fields too large");
    }

    const headBlock = this.buf.subarray(0, headerEnd).toString("latin1");
    const bodyStart = headerEnd + DOUBLE_CRLF.length;
    const lines = headBlock.split("\r\n");

    const requestLine = lines[0] ?? "";
    const { method, target, httpVersion } = parseRequestLine(requestLine);

    const headers = new Map<string, HeaderValue>();
    const rawHeaders: string[] = [];
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const colon = line.indexOf(":");
      if (colon <= 0) {
        throw new HttpError(400, "Malformed header line");
      }
      const name = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      rawHeaders.push(line);
      const existing = headers.get(name);
      if (existing === undefined) {
        headers.set(name, value);
      } else if (Array.isArray(existing)) {
        existing.push(value);
      } else {
        headers.set(name, [existing, value]);
      }
    }

    const hasContentLength = headers.has("content-length");
    const transferEncoding = singleValue(headers.get("transfer-encoding"));

    // Defend against request smuggling: never accept both framings at once.
    if (hasContentLength && transferEncoding) {
      throw new HttpError(400, "Content-Length and Transfer-Encoding both present");
    }

    if (transferEncoding) {
      if (!/(^|,)\s*chunked\s*$/i.test(transferEncoding)) {
        throw new HttpError(501, `Unsupported Transfer-Encoding: ${transferEncoding}`);
      }
      const decoded = this.decodeChunked(bodyStart);
      if (decoded === null) {
        this.maybeSignalContinue(headers);
        return null;
      }
      this.continueSignaled = false;
      this.buf = this.buf.subarray(decoded.end);
      return { method, target, httpVersion, headers, rawHeaders, body: decoded.body };
    }

    let contentLength = 0;
    if (hasContentLength) {
      const raw = singleValue(headers.get("content-length")) ?? "";
      if (!/^\d+$/.test(raw)) {
        throw new HttpError(400, "Invalid Content-Length");
      }
      contentLength = Number(raw);
      if (contentLength > this.maxBodySize) {
        throw new HttpError(413, "Payload too large");
      }
    }

    const totalNeeded = bodyStart + contentLength;
    if (this.buf.length < totalNeeded) {
      this.maybeSignalContinue(headers);
      return null; // body not fully arrived yet
    }

    this.continueSignaled = false;
    const body = this.buf.subarray(bodyStart, totalNeeded);
    this.buf = this.buf.subarray(totalNeeded);
    return { method, target, httpVersion, headers, rawHeaders, body };
  }

  private maybeSignalContinue(headers: Map<string, HeaderValue>): void {
    if (this.continueSignaled || !this.onContinue) return;
    const expect = singleValue(headers.get("expect"));
    if (expect && expect.toLowerCase().includes("100-continue")) {
      this.continueSignaled = true;
      this.onContinue();
    }
  }

  private decodeChunked(start: number): { body: Buffer; end: number } | null {
    const parts: Buffer[] = [];
    let offset = start;
    let total = 0;

    while (true) {
      const lineEnd = this.buf.indexOf(CRLF, offset);
      if (lineEnd === -1) return null; // need more bytes for the size line

      const sizeToken = this.buf
        .subarray(offset, lineEnd)
        .toString("latin1")
        .split(";")[0]!
        .trim();
      if (!/^[0-9a-fA-F]+$/.test(sizeToken)) {
        throw new HttpError(400, "Invalid chunk size");
      }
      const size = parseInt(sizeToken, 16);
      const dataStart = lineEnd + CRLF.length;

      if (size === 0) {
        // Last chunk: consume optional trailers up to the terminating CRLF CRLF.
        if (this.buf.length < dataStart + 2) return null;
        if (this.buf[dataStart] === 0x0d && this.buf[dataStart + 1] === 0x0a) {
          return { body: Buffer.concat(parts), end: dataStart + 2 };
        }
        const trailerEnd = this.buf.indexOf(DOUBLE_CRLF, lineEnd);
        if (trailerEnd === -1) return null;
        return { body: Buffer.concat(parts), end: trailerEnd + DOUBLE_CRLF.length };
      }

      const chunkEnd = dataStart + size;
      if (this.buf.length < chunkEnd + CRLF.length) return null; // wait for data + CRLF
      total += size;
      if (total > this.maxBodySize) {
        throw new HttpError(413, "Payload too large");
      }
      parts.push(this.buf.subarray(dataStart, chunkEnd));
      offset = chunkEnd + CRLF.length;
    }
  }
}

function parseRequestLine(line: string): {
  method: string;
  target: string;
  httpVersion: string;
} {
  const parts = line.split(" ");
  if (parts.length !== 3) {
    throw new HttpError(400, "Malformed request line");
  }
  const [method, target, version] = parts as [string, string, string];
  if (!/^[A-Z]+$/.test(method)) {
    throw new HttpError(400, "Invalid HTTP method");
  }
  if (!target.startsWith("/") && target !== "*") {
    throw new HttpError(400, "Invalid request target");
  }
  if (!/^HTTP\/1\.[01]$/.test(version)) {
    throw new HttpError(505, "HTTP version not supported");
  }
  return { method, target, httpVersion: version };
}

function singleValue(value: HeaderValue | undefined): string | undefined {
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value[value.length - 1] : value;
}
