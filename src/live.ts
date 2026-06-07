import { watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { readdir } from "node:fs/promises";
import type { Socket } from "node:net";
import path from "node:path";
import type { LoomRequest } from "./request.ts";
import type { LoomResponse } from "./response.ts";

const HEARTBEAT_MS = 15000;
const DEBOUNCE_MS = 60;

export interface RequestRecord {
  method: string;
  path: string;
  status: number;
  durationMs: number;
}

/**
 * "Loom Live": the signature creative feature. Implements two Server-Sent
 * Event streams directly on raw TCP sockets:
 *
 *  - `/_loom/live`   - pushes a `reload` event when watched files change, and
 *                      an injected client script auto-refreshes the browser.
 *  - `/_loom/events` - streams every incoming request to a built-in inspector
 *                      dashboard served at `/_loom` (a from-scratch network tab).
 */
export class LiveController {
  static readonly DASHBOARD_PATH = "/_loom";
  static readonly RELOAD_PATH = "/_loom/live";
  static readonly EVENTS_PATH = "/_loom/events";

  private readonly reloadClients = new Set<Socket>();
  private readonly inspectorClients = new Set<Socket>();
  private readonly watchers: FSWatcher[] = [];
  private readonly watchedRoots = new Set<string>();
  private heartbeat: NodeJS.Timeout | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;

  /** Inject the live-reload client into served HTML (used as an htmlTransform). */
  readonly htmlTransform = (html: Buffer): Buffer => {
    const snippet = clientScript();
    const text = html.toString("utf8");
    const idx = text.toLowerCase().lastIndexOf("</body>");
    const injected =
      idx === -1 ? text + snippet : text.slice(0, idx) + snippet + text.slice(idx);
    return Buffer.from(injected, "utf8");
  };

  /** Begin watching a directory tree; file changes trigger a browser reload. */
  async watchRoot(root: string): Promise<void> {
    const resolved = path.resolve(root);
    if (this.watchedRoots.has(resolved)) return;
    this.watchedRoots.add(resolved);
    this.ensureHeartbeat();

    try {
      this.addWatcher(watch(resolved, { recursive: true }, () => this.scheduleReload()));
    } catch {
      // Recursive watch unsupported (older Linux): watch each directory.
      await this.watchTreeManually(resolved);
    }
  }

  /**
   * Track a watcher and attach an error handler so a failed watch (e.g. EMFILE
   * when descriptors are exhausted) disables live-reload gracefully instead of
   * crashing the server. The HTTP server keeps running either way.
   */
  private addWatcher(watcher: FSWatcher): void {
    watcher.on("error", (err) => {
      console.warn(`[loom] live-reload watch disabled: ${(err as Error).message}`);
      try {
        watcher.close();
      } catch {
        /* ignore */
      }
    });
    this.watchers.push(watcher);
  }

  /** SSE endpoint for live-reload (`/_loom/live`). */
  handleReloadStream(_req: LoomRequest, res: LoomResponse): void {
    const socket = openSSE(res);
    this.reloadClients.add(socket);
    socket.on("close", () => this.reloadClients.delete(socket));
  }

  /** SSE endpoint feeding the inspector dashboard (`/_loom/events`). */
  handleInspectorStream(_req: LoomRequest, res: LoomResponse): void {
    const socket = openSSE(res);
    this.inspectorClients.add(socket);
    socket.on("close", () => this.inspectorClients.delete(socket));
  }

  /** The inspector dashboard page (`/_loom`). */
  handleDashboard(_req: LoomRequest, res: LoomResponse): void {
    res.type("text/html").send(dashboardPage());
  }

  /** Record a completed request and push it to every inspector client. */
  recordRequest(record: RequestRecord): void {
    if (record.path === LiveController.EVENTS_PATH) return; // avoid self-feedback
    const payload = JSON.stringify({ ...record, time: Date.now() });
    broadcast(this.inspectorClients, "request", payload);
  }

  close(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    for (const w of this.watchers) w.close();
    for (const s of this.reloadClients) s.end();
    for (const s of this.inspectorClients) s.end();
    this.reloadClients.clear();
    this.inspectorClients.clear();
  }

  private scheduleReload(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      broadcast(this.reloadClients, "reload", String(Date.now()));
    }, DEBOUNCE_MS);
  }

  private async watchTreeManually(root: string): Promise<void> {
    try {
      this.addWatcher(watch(root, () => this.scheduleReload()));
    } catch {
      return;
    }
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        await this.watchTreeManually(path.join(root, entry.name));
      }
    }
  }

  private ensureHeartbeat(): void {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      for (const s of this.reloadClients) s.write(":\n\n");
      for (const s of this.inspectorClients) s.write(":\n\n");
    }, HEARTBEAT_MS);
    this.heartbeat.unref();
  }
}

/** Hijack the socket and send an SSE response head. */
function openSSE(res: LoomResponse): Socket {
  res
    .status(200)
    .set("Content-Type", "text/event-stream")
    .set("Cache-Control", "no-cache")
    .set("Connection", "keep-alive");
  const socket = res.hijack();
  socket.write(": loom-live connected\n\n");
  return socket;
}

function broadcast(clients: Set<Socket>, event: string, data: string): void {
  const frame = `event: ${event}\ndata: ${data}\n\n`;
  for (const socket of clients) {
    socket.write(frame);
  }
}

function clientScript(): string {
  return `
<script>
(function () {
  try {
    var es = new EventSource("${LiveController.RELOAD_PATH}");
    es.addEventListener("reload", function () { location.reload(); });
    es.onerror = function () { /* auto-reconnect */ };
  } catch (e) {}
})();
</script>`;
}

function dashboardPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Loom Live - Request Inspector</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { font: 14px/1.5 system-ui, sans-serif; margin: 0; background: #0b0f17; color: #e6edf3; }
  header { padding: 1rem 1.5rem; border-bottom: 1px solid #222b3a; display: flex; align-items: center; gap: .75rem; }
  header h1 { font-size: 1.1rem; margin: 0; }
  .dot { width: .6rem; height: .6rem; border-radius: 50%; background: #2ecc71; box-shadow: 0 0 8px #2ecc71; }
  .meta { margin-left: auto; opacity: .6; font-size: .85rem; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: .5rem 1.5rem; border-bottom: 1px solid #161d29; }
  th { position: sticky; top: 0; background: #0f1521; font-weight: 600; font-size: .8rem; text-transform: uppercase; letter-spacing: .04em; opacity: .7; }
  td.method { font-weight: 700; }
  .m-GET { color: #58a6ff; } .m-POST { color: #2ecc71; } .m-PUT { color: #f0ad4e; }
  .m-DELETE { color: #ff7b72; } .m-PATCH { color: #d2a8ff; }
  .s2 { color: #2ecc71; } .s3 { color: #58a6ff; } .s4 { color: #f0ad4e; } .s5 { color: #ff7b72; }
  tbody tr:first-child { animation: flash .6s ease; }
  @keyframes flash { from { background: #1d2b1d; } to { background: transparent; } }
  .empty { padding: 2rem 1.5rem; opacity: .5; }
</style>
</head>
<body>
<header>
  <span class="dot"></span>
  <h1>Loom Live &middot; Request Inspector</h1>
  <span class="meta" id="count">0 requests</span>
</header>
<table>
  <thead><tr><th>Time</th><th>Method</th><th>Path</th><th>Status</th><th>Duration</th></tr></thead>
  <tbody id="rows"><tr><td class="empty" colspan="5">Waiting for requests&hellip; try opening another page.</td></tr></tbody>
</table>
<script>
  var rows = document.getElementById("rows");
  var count = document.getElementById("count");
  var n = 0, cleared = false;
  var es = new EventSource("${LiveController.EVENTS_PATH}");
  es.addEventListener("request", function (e) {
    var r = JSON.parse(e.data);
    if (!cleared) { rows.innerHTML = ""; cleared = true; }
    var tr = document.createElement("tr");
    var t = new Date(r.time).toLocaleTimeString();
    tr.innerHTML =
      "<td>" + t + "</td>" +
      "<td class='method m-" + r.method + "'>" + r.method + "</td>" +
      "<td>" + escapeHtml(r.path) + "</td>" +
      "<td class='s" + String(r.status)[0] + "'>" + r.status + "</td>" +
      "<td>" + r.durationMs + " ms</td>";
    rows.insertBefore(tr, rows.firstChild);
    while (rows.children.length > 200) rows.removeChild(rows.lastChild);
    count.textContent = (++n) + " requests";
  });
  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
</script>
</body>
</html>`;
}
