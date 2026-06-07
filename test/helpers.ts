import net from "node:net";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { LoomApp } from "../src/app.ts";

export interface RunningApp {
  port: number;
  close: () => Promise<void>;
}

/** Start an app on an ephemeral port and resolve with its port + closer. */
export function startApp(app: LoomApp): Promise<RunningApp> {
  return new Promise((resolve) => {
    app.listen(0, () => {
      const port = app.address()!.port;
      resolve({
        port,
        close: () =>
          new Promise<void>((done) => {
            app.close(() => done());
          }),
      });
    });
  });
}

/**
 * Send raw bytes over a TCP socket and collect everything received until the
 * connection goes idle (or closes). Essential for testing keep-alive,
 * pipelining, SSE, and traversal, which `fetch` cannot express.
 */
export function rawRequest(
  port: number,
  payload: string | Buffer,
  options: { idleMs?: number; keepOpen?: boolean } = {},
): Promise<Buffer> {
  const idleMs = options.idleMs ?? 200;
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    const chunks: Buffer[] = [];
    let timer: NodeJS.Timeout;

    const finish = () => {
      clearTimeout(timer);
      if (!options.keepOpen) socket.destroy();
      resolve(Buffer.concat(chunks));
    };
    const bump = () => {
      clearTimeout(timer);
      timer = setTimeout(finish, idleMs);
    };

    socket.on("connect", () => {
      socket.write(payload);
      bump();
    });
    socket.on("data", (d: Buffer) => {
      chunks.push(d);
      bump();
    });
    socket.on("error", reject);
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    });
  });
}

/** Create a throwaway fixture directory with a few files. */
export function makeFixtures(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "loom-fixtures-"));
  writeFileSync(path.join(dir, "index.html"), "<!doctype html><body>home</body>");
  writeFileSync(path.join(dir, "hello.txt"), "hello world");
  mkdirSync(path.join(dir, "sub"));
  writeFileSync(path.join(dir, "sub", "page.txt"), "nested");
  // A binary file with all byte values 0..255 to prove byte-for-byte serving.
  writeFileSync(path.join(dir, "blob.bin"), Buffer.from(Array.from({ length: 256 }, (_, i) => i)));
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** Split a raw HTTP response buffer into head text and body buffer. */
export function splitResponse(raw: Buffer): { head: string; body: Buffer } {
  const sep = raw.indexOf("\r\n\r\n");
  if (sep === -1) return { head: raw.toString("latin1"), body: Buffer.alloc(0) };
  return {
    head: raw.subarray(0, sep).toString("latin1"),
    body: raw.subarray(sep + 4),
  };
}

/** Count how many HTTP status lines appear in a raw buffer (pipelining). */
export function countResponses(raw: Buffer): number {
  const matches = raw.toString("latin1").match(/HTTP\/1\.1 \d{3}/g);
  return matches ? matches.length : 0;
}
