import { test } from "node:test";
import assert from "node:assert/strict";
import { HttpParser } from "../src/parser.ts";
import { HttpError } from "../src/errors.ts";

test("parses a simple GET request", () => {
  const p = new HttpParser();
  p.append(Buffer.from("GET /hello?x=1 HTTP/1.1\r\nHost: a\r\n\r\n"));
  const req = p.parseNext();
  assert.ok(req);
  assert.equal(req.method, "GET");
  assert.equal(req.target, "/hello?x=1");
  assert.equal(req.headers.get("host"), "a");
  assert.equal(req.body.length, 0);
});

test("returns null until headers fully arrive (partial framing)", () => {
  const p = new HttpParser();
  p.append(Buffer.from("GET / HTTP/1.1\r\nHost: "));
  assert.equal(p.parseNext(), null);
  p.append(Buffer.from("a\r\n\r\n"));
  const req = p.parseNext();
  assert.ok(req);
  assert.equal(req.headers.get("host"), "a");
});

test("waits for the full Content-Length body", () => {
  const p = new HttpParser();
  p.append(Buffer.from("POST /x HTTP/1.1\r\nContent-Length: 5\r\n\r\nab"));
  assert.equal(p.parseNext(), null);
  p.append(Buffer.from("cde"));
  const req = p.parseNext();
  assert.ok(req);
  assert.equal(req.body.toString(), "abcde");
});

test("preserves binary bodies byte-for-byte", () => {
  const p = new HttpParser();
  const bin = Buffer.from([0, 255, 10, 13, 200, 1, 2, 3]);
  const head = Buffer.from(`POST / HTTP/1.1\r\nContent-Length: ${bin.length}\r\n\r\n`);
  p.append(Buffer.concat([head, bin]));
  const req = p.parseNext();
  assert.ok(req);
  assert.deepEqual([...req.body], [...bin]);
});

test("parses pipelined requests one at a time", () => {
  const p = new HttpParser();
  p.append(Buffer.from("GET /a HTTP/1.1\r\n\r\nGET /b HTTP/1.1\r\n\r\n"));
  const first = p.parseNext();
  const second = p.parseNext();
  assert.equal(first?.target, "/a");
  assert.equal(second?.target, "/b");
  assert.equal(p.parseNext(), null);
});

test("decodes chunked transfer encoding", () => {
  const p = new HttpParser();
  const body = "POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n";
  p.append(Buffer.from(body));
  const req = p.parseNext();
  assert.ok(req);
  assert.equal(req.body.toString(), "hello world");
});

test("rejects Content-Length + Transfer-Encoding (smuggling) with 400", () => {
  const p = new HttpParser();
  p.append(
    Buffer.from(
      "POST / HTTP/1.1\r\nContent-Length: 3\r\nTransfer-Encoding: chunked\r\n\r\n",
    ),
  );
  assert.throws(
    () => p.parseNext(),
    (e: unknown) => e instanceof HttpError && e.status === 400,
  );
});

test("enforces header size limit with 431", () => {
  const p = new HttpParser({ maxHeaderSize: 64 });
  p.append(Buffer.from("GET / HTTP/1.1\r\nX: " + "a".repeat(200) + "\r\n\r\n"));
  assert.throws(
    () => p.parseNext(),
    (e: unknown) => e instanceof HttpError && e.status === 431,
  );
});

test("enforces body size limit with 413", () => {
  const p = new HttpParser({ maxBodySize: 4 });
  p.append(Buffer.from("POST / HTTP/1.1\r\nContent-Length: 10\r\n\r\n"));
  assert.throws(
    () => p.parseNext(),
    (e: unknown) => e instanceof HttpError && e.status === 413,
  );
});

test("signals 100-continue when a body is pending and Expect is set", () => {
  let continued = 0;
  const p = new HttpParser({ onContinue: () => continued++ });
  p.append(
    Buffer.from("POST / HTTP/1.1\r\nExpect: 100-continue\r\nContent-Length: 3\r\n\r\n"),
  );
  assert.equal(p.parseNext(), null);
  assert.equal(continued, 1);
  p.append(Buffer.from("abc"));
  const req = p.parseNext();
  assert.equal(req?.body.toString(), "abc");
});
