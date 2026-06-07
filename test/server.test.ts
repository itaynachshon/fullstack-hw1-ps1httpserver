import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loom } from "../src/index.ts";
import type { LoomApp } from "../src/app.ts";
import { countResponses, rawRequest, splitResponse, startApp } from "./helpers.ts";
import type { RunningApp } from "./helpers.ts";

const publicDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "examples",
  "public",
);

let app: LoomApp;
let running: RunningApp;

before(async () => {
  app = loom({ maxBodySize: 1024 });
  app.use(loom.json());
  app.get("/api/ping", (_req, res) => res.json({ pong: true }));
  app.get("/api/echo/:msg", (req, res) => res.json({ msg: req.params.msg }));
  app.post("/api/sum", (req, res) => {
    const { a, b } = (req.body ?? {}) as { a?: number; b?: number };
    res.json({ sum: Number(a) + Number(b) });
  });
  app.static("/", publicDir, { live: true });
  running = await startApp(app);
});

after(async () => {
  await running.close();
});

test("GET route returns JSON", async () => {
  const res = await fetch(`http://127.0.0.1:${running.port}/api/ping`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { pong: true });
});

test("route params and POST JSON body", async () => {
  const echo = await fetch(`http://127.0.0.1:${running.port}/api/echo/hi`);
  assert.deepEqual(await echo.json(), { msg: "hi" });

  const sum = await fetch(`http://127.0.0.1:${running.port}/api/sum`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ a: 2, b: 3 }),
  });
  assert.equal(sum.status, 200);
  assert.deepEqual(await sum.json(), { sum: 5 });
});

test("404 and 405 with Allow header", async () => {
  const notFound = await fetch(`http://127.0.0.1:${running.port}/api/missing`);
  assert.equal(notFound.status, 404);

  const wrongMethod = await fetch(`http://127.0.0.1:${running.port}/api/ping`, {
    method: "DELETE",
  });
  assert.equal(wrongMethod.status, 405);
  assert.match(wrongMethod.headers.get("allow") ?? "", /GET/);
});

test("auto HEAD sends headers without a body", async () => {
  const raw = await rawRequest(
    running.port,
    "HEAD /api/ping HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
  );
  const { head, body } = splitResponse(raw);
  assert.match(head, /HTTP\/1\.1 200/);
  assert.match(head, /Content-Length: \d+/);
  assert.equal(body.length, 0);
});

test("auto OPTIONS returns 204 with Allow", async () => {
  const raw = await rawRequest(
    running.port,
    "OPTIONS /api/ping HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
  );
  const { head } = splitResponse(raw);
  assert.match(head, /HTTP\/1\.1 204/);
  assert.match(head, /Allow: .*GET/);
});

test("keep-alive: two requests on one socket", async () => {
  const responses = await sequentialOnOneSocket(running.port, [
    "GET /api/ping HTTP/1.1\r\nHost: x\r\n\r\n",
    "GET /api/echo/two HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
  ]);
  assert.equal(countResponses(responses), 2);
  assert.match(responses.toString(), /"pong":true/);
  assert.match(responses.toString(), /"msg":"two"/);
});

test("pipelining: responses stay in request order", async () => {
  const raw = await rawRequest(
    running.port,
    "GET /api/echo/first HTTP/1.1\r\nHost: x\r\n\r\n" +
      "GET /api/echo/second HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
  );
  const text = raw.toString();
  assert.equal(countResponses(raw), 2);
  assert.ok(text.indexOf("first") < text.indexOf("second"));
});

test("chunked request body is decoded", async () => {
  // Body {"a":10,"b":20} (15 bytes) split into a 10-byte (0xa) + 5-byte chunk.
  const raw = await rawRequest(
    running.port,
    "POST /api/sum HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n" +
      "Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n" +
      'a\r\n{"a":10,"b\r\n5\r\n":20}\r\n0\r\n\r\n',
  );
  const { body } = splitResponse(raw);
  assert.deepEqual(JSON.parse(body.toString()), { sum: 30 });
});

test("oversized Content-Length is rejected with 413", async () => {
  const raw = await rawRequest(
    running.port,
    "POST /api/sum HTTP/1.1\r\nHost: x\r\nContent-Length: 5000\r\nConnection: close\r\n\r\n",
  );
  const { head } = splitResponse(raw);
  assert.match(head, /HTTP\/1\.1 413/);
});

test("Expect: 100-continue gets an interim response before the body", async () => {
  const result = await expectContinueFlow(running.port);
  assert.match(result, /HTTP\/1\.1 100 Continue/);
  assert.match(result, /"sum":7/);
});

test("SSE endpoint performs the event-stream handshake", async () => {
  const raw = await rawRequest(
    running.port,
    "GET /_loom/live HTTP/1.1\r\nHost: x\r\n\r\n",
    { idleMs: 350 },
  );
  const { head, body } = splitResponse(raw);
  assert.match(head, /HTTP\/1\.1 200/);
  assert.match(head, /Content-Type: text\/event-stream/);
  assert.match(body.toString(), /loom-live connected/);
});

test("static HTML has the live-reload script injected", async () => {
  const res = await fetch(`http://127.0.0.1:${running.port}/`);
  const html = await res.text();
  assert.match(html, /_loom\/live/);
  assert.match(html, /EventSource/);
});

// --- raw-socket helpers tailored to specific protocol flows -----------------

function sequentialOnOneSocket(port: number, payloads: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    const chunks: Buffer[] = [];
    let index = 0;
    let seen = 0;

    socket.on("connect", () => socket.write(payloads[index]!));
    socket.on("data", (d: Buffer) => {
      chunks.push(d);
      const total = countResponses(Buffer.concat(chunks));
      if (total > seen) {
        seen = total;
        index++;
        if (index < payloads.length) socket.write(payloads[index]!);
      }
    });
    socket.on("error", reject);
    socket.on("close", () => resolve(Buffer.concat(chunks)));
    setTimeout(() => socket.destroy(), 2000);
  });
}

function expectContinueFlow(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    const chunks: Buffer[] = [];
    const bodyText = JSON.stringify({ a: 3, b: 4 });
    let bodySent = false;

    socket.on("connect", () => {
      socket.write(
        "POST /api/sum HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n" +
          `Expect: 100-continue\r\nContent-Length: ${Buffer.byteLength(bodyText)}\r\n` +
          "Connection: close\r\n\r\n",
      );
    });
    socket.on("data", (d: Buffer) => {
      chunks.push(d);
      if (!bodySent && Buffer.concat(chunks).toString().includes("100 Continue")) {
        bodySent = true;
        socket.write(bodyText);
      }
    });
    socket.on("error", reject);
    socket.on("close", () => resolve(Buffer.concat(chunks).toString()));
    setTimeout(() => socket.destroy(), 2000);
  });
}
