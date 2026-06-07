import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { loom } from "../src/index.ts";
import type { LoomApp } from "../src/app.ts";
import { makeFixtures, rawRequest, splitResponse, startApp } from "./helpers.ts";
import type { RunningApp } from "./helpers.ts";

let fixtures: ReturnType<typeof makeFixtures>;
let app: LoomApp;
let running: RunningApp;

before(async () => {
  fixtures = makeFixtures();
  app = loom();
  app.static("/assets", fixtures.dir);
  app.static("/", fixtures.dir);
  running = await startApp(app);
});

after(async () => {
  await running.close();
  fixtures.cleanup();
});

test("serves a text file with correct content-type", async () => {
  const res = await fetch(`http://127.0.0.1:${running.port}/hello.txt`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/plain/);
  assert.equal(await res.text(), "hello world");
});

test("resolves index.html for directory root", async () => {
  const res = await fetch(`http://127.0.0.1:${running.port}/`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /home/);
});

test("serves under a virtual path prefix", async () => {
  const res = await fetch(`http://127.0.0.1:${running.port}/assets/sub/page.txt`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "nested");
});

test("serves binary files byte-for-byte", async () => {
  const res = await fetch(`http://127.0.0.1:${running.port}/blob.bin`);
  const served = Buffer.from(await res.arrayBuffer());
  const onDisk = readFileSync(path.join(fixtures.dir, "blob.bin"));
  assert.deepEqual([...served], [...onDisk]);
});

test("answers conditional GET with 304", async () => {
  const first = await fetch(`http://127.0.0.1:${running.port}/hello.txt`);
  const etag = first.headers.get("etag");
  assert.ok(etag);
  const second = await fetch(`http://127.0.0.1:${running.port}/hello.txt`, {
    headers: { "if-none-match": etag },
  });
  assert.equal(second.status, 304);
});

test("returns 404 for a missing file", async () => {
  const res = await fetch(`http://127.0.0.1:${running.port}/nope.txt`);
  assert.equal(res.status, 404);
});

test("blocks directory traversal (raw request with ../)", async () => {
  // fetch would normalize the path, so send the raw bytes ourselves.
  const raw = await rawRequest(
    running.port,
    "GET /../../../../etc/passwd HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
  );
  const { head, body } = splitResponse(raw);
  assert.doesNotMatch(body.toString(), /root:/);
  assert.match(head, /HTTP\/1\.1 (403|404)/);
});
