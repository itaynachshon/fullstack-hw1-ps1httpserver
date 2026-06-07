import net from "node:net";
import type { AddressInfo, Server, Socket } from "node:net";
import { errorPage, HttpError } from "./errors.ts";
import { LiveController } from "./live.ts";
import { HttpParser } from "./parser.ts";
import { LoomRequest } from "./request.ts";
import { LoomResponse } from "./response.ts";
import { Router } from "./router.ts";
import { StaticMount } from "./static.ts";
import type { AppOptions, Handler, Middleware, StaticOptions } from "./types.ts";

const DEFAULT_KEEP_ALIVE_TIMEOUT = 5000;
const DEFAULT_SERVER_NAME = "Loom";

/** Chainable builder returned by `app.route(path)`. */
export interface RouteBuilder {
  get(handler: Handler): RouteBuilder;
  post(handler: Handler): RouteBuilder;
  put(handler: Handler): RouteBuilder;
  delete(handler: Handler): RouteBuilder;
  patch(handler: Handler): RouteBuilder;
}

/** Hook a live controller registers to observe every request (for the inspector). */
export type RequestObserver = (info: {
  method: string;
  path: string;
  status: number;
  durationMs: number;
}) => void;

export class LoomApp {
  private readonly middlewares: Middleware[] = [];
  private readonly router = new Router();
  private readonly mounts: StaticMount[] = [];
  private readonly options: Required<AppOptions>;
  private server: Server | null = null;
  private readonly connections = new Set<Socket>();
  private observers: RequestObserver[] = [];
  private live: LiveController | null = null;

  constructor(options: AppOptions = {}) {
    this.options = {
      maxHeaderSize: options.maxHeaderSize ?? 16 * 1024,
      maxBodySize: options.maxBodySize ?? 5 * 1024 * 1024,
      keepAliveTimeout: options.keepAliveTimeout ?? DEFAULT_KEEP_ALIVE_TIMEOUT,
      serverName: options.serverName ?? DEFAULT_SERVER_NAME,
    };
  }

  use(middleware: Middleware): this {
    this.middlewares.push(middleware);
    return this;
  }

  get(path: string, handler: Handler): this {
    this.router.add("GET", path, handler);
    return this;
  }
  post(path: string, handler: Handler): this {
    this.router.add("POST", path, handler);
    return this;
  }
  put(path: string, handler: Handler): this {
    this.router.add("PUT", path, handler);
    return this;
  }
  delete(path: string, handler: Handler): this {
    this.router.add("DELETE", path, handler);
    return this;
  }
  patch(path: string, handler: Handler): this {
    this.router.add("PATCH", path, handler);
    return this;
  }

  /** Group several methods on a single path with a chainable builder. */
  route(path: string): RouteBuilder {
    const self = this;
    const builder: RouteBuilder = {
      get(handler) {
        self.router.add("GET", path, handler);
        return builder;
      },
      post(handler) {
        self.router.add("POST", path, handler);
        return builder;
      },
      put(handler) {
        self.router.add("PUT", path, handler);
        return builder;
      },
      delete(handler) {
        self.router.add("DELETE", path, handler);
        return builder;
      },
      patch(handler) {
        self.router.add("PATCH", path, handler);
        return builder;
      },
    };
    return builder;
  }

  /** Mount a static directory at a URL prefix. */
  static(prefix: string, root: string, options: StaticOptions = {}): this {
    const mount = new StaticMount(prefix, root, options);
    this.mounts.push(mount);
    if (options.live) this.enableLive(mount);
    return this;
  }

  /** Wire up Loom Live for a mount: SSE routes, HTML injection, file watch. */
  private enableLive(mount: StaticMount): void {
    if (!this.live) {
      const live = new LiveController();
      this.live = live;
      this.router.add("GET", LiveController.DASHBOARD_PATH, (req, res) =>
        live.handleDashboard(req, res),
      );
      this.router.add("GET", LiveController.RELOAD_PATH, (req, res) =>
        live.handleReloadStream(req, res),
      );
      this.router.add("GET", LiveController.EVENTS_PATH, (req, res) =>
        live.handleInspectorStream(req, res),
      );
      this.observe((info) => live.recordRequest(info));
    }
    mount.htmlTransform = this.live.htmlTransform;
    void this.live.watchRoot(mount.root);
  }

  /** Register an observer notified after every completed request. */
  observe(observer: RequestObserver): void {
    this.observers.push(observer);
  }

  listen(port: number, callback?: () => void): this {
    const server = net.createServer((socket) => this.handleConnection(socket));
    this.server = server;
    server.on("error", (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EADDRINUSE") {
        console.error(`[loom] Port ${port} is already in use.`);
      } else {
        console.error(`[loom] Server error: ${err.message}`);
      }
      process.exitCode = 1;
    });
    server.listen(port, callback);
    return this;
  }

  address(): AddressInfo | null {
    const addr = this.server?.address();
    return addr && typeof addr === "object" ? addr : null;
  }

  /** Stop accepting connections and end existing ones. */
  close(callback?: () => void): void {
    this.live?.close();
    for (const socket of this.connections) socket.end();
    this.server?.close(callback);
  }

  private handleConnection(socket: Socket): void {
    this.connections.add(socket);
    let hijacked = false;
    let processing = false;

    const parser = new HttpParser({
      maxHeaderSize: this.options.maxHeaderSize,
      maxBodySize: this.options.maxBodySize,
      onContinue: () => socket.write("HTTP/1.1 100 Continue\r\n\r\n"),
    });

    socket.setTimeout(this.options.keepAliveTimeout, () => {
      if (!hijacked) socket.end();
    });
    socket.on("error", () => {
      /* swallow ECONNRESET etc. so a flaky client can't crash the process */
    });
    socket.on("close", () => this.connections.delete(socket));

    const pump = async (): Promise<void> => {
      if (processing || hijacked) return;
      processing = true;
      try {
        while (!hijacked) {
          let parsed;
          try {
            parsed = parser.parseNext();
          } catch (err) {
            await this.failConnection(socket, err);
            return;
          }
          if (!parsed) break;

          const req = new LoomRequest(parsed, socket);
          const keepAlive = wantsKeepAlive(req);
          const res = new LoomResponse({
            socket,
            method: req.method,
            keepAlive,
            serverName: this.options.serverName,
          });

          const started = Date.now();
          try {
            await this.dispatch(req, res);
          } catch (err) {
            if (!res.headersSent) this.sendErrorResponse(res, err);
            else socket.destroy();
          }
          if (!res.finished && !res.headersSent) {
            res.status(404).type("text/html").send(errorPage(404));
          }
          await res.whenFinished();
          this.notify(req, res, Date.now() - started);

          if (res.hijacked) {
            hijacked = true;
            socket.setTimeout(0);
            return;
          }
          if (!keepAlive) {
            socket.end();
            return;
          }
        }
      } finally {
        processing = false;
      }
    };

    socket.on("data", (chunk: Buffer) => {
      if (hijacked) return;
      parser.append(chunk);
      void pump();
    });
  }

  private async dispatch(req: LoomRequest, res: LoomResponse): Promise<void> {
    const finalHandler = async (): Promise<void> => {
      if (res.finished) return;
      const { method, path } = req;

      const match = this.router.match(method, path);
      if (match) {
        req.params = match.params;
        await match.handler(req, res);
        return;
      }

      if (method === "HEAD") {
        const headMatch = this.router.match("GET", path);
        if (headMatch) {
          req.params = headMatch.params;
          await headMatch.handler(req, res);
          return;
        }
      }

      if (method === "OPTIONS") {
        const allowed = this.router.allowedMethods(path);
        if (allowed.length > 0) {
          res
            .status(204)
            .set("Allow", [...allowed, "OPTIONS"].join(", "))
            .sendBuffer(Buffer.alloc(0));
          return;
        }
      }

      for (const mount of this.mounts) {
        if (await mount.tryServe(req, res)) return;
      }

      const allowed = this.router.allowedMethods(path);
      if (allowed.length > 0) {
        res
          .status(405)
          .set("Allow", [...allowed, "OPTIONS"].join(", "))
          .type("text/html")
          .send(errorPage(405));
      } else {
        res.status(404).type("text/html").send(errorPage(404));
      }
    };

    const run = async (index: number): Promise<void> => {
      if (res.finished) return;
      if (index < this.middlewares.length) {
        const mw = this.middlewares[index]!;
        await mw(req, res, () => run(index + 1));
      } else {
        await finalHandler();
      }
    };

    await run(0);
  }

  private sendErrorResponse(res: LoomResponse, err: unknown): void {
    if (err instanceof HttpError) {
      res
        .status(err.status)
        .type("text/html")
        .send(errorPage(err.status, err.expose ? err.message : undefined));
      return;
    }
    console.error("[loom] Unhandled handler error:", err);
    res.status(500).type("text/html").send(errorPage(500));
  }

  private async failConnection(socket: Socket, err: unknown): Promise<void> {
    const res = new LoomResponse({
      socket,
      method: "GET",
      keepAlive: false,
      serverName: this.options.serverName,
    });
    this.sendErrorResponse(res, err);
    await res.whenFinished();
    socket.end();
  }

  private notify(req: LoomRequest, res: LoomResponse, durationMs: number): void {
    if (this.observers.length === 0) return;
    for (const observer of this.observers) {
      observer({
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs,
      });
    }
  }
}

function wantsKeepAlive(req: LoomRequest): boolean {
  const connection = req.get("connection")?.toLowerCase();
  if (req.httpVersion === "HTTP/1.0") return connection === "keep-alive";
  return connection !== "close";
}
