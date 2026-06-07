import { test } from "node:test";
import assert from "node:assert/strict";
import { Router } from "../src/router.ts";

const noop = () => {};

test("matches a static path and method", () => {
  const r = new Router();
  r.add("GET", "/health", noop);
  assert.ok(r.match("GET", "/health"));
  assert.equal(r.match("POST", "/health"), null);
});

test("extracts :params", () => {
  const r = new Router();
  r.add("GET", "/users/:id/posts/:postId", noop);
  const m = r.match("GET", "/users/42/posts/abc");
  assert.ok(m);
  assert.deepEqual(m.params, { id: "42", postId: "abc" });
});

test("first registered route wins", () => {
  const r = new Router();
  const a = () => {};
  const b = () => {};
  r.add("GET", "/x", a);
  r.add("GET", "/x", b);
  assert.equal(r.match("GET", "/x")?.handler, a);
});

test("supports trailing wildcard", () => {
  const r = new Router();
  r.add("GET", "/files/*", noop);
  const m = r.match("GET", "/files/deep/nested.txt");
  assert.ok(m);
  assert.equal(m.params.wildcard, "deep/nested.txt");
});

test("normalizes trailing slashes", () => {
  const r = new Router();
  r.add("GET", "/about", noop);
  assert.ok(r.match("GET", "/about/"));
});

test("reports allowed methods for 405 / OPTIONS", () => {
  const r = new Router();
  r.add("GET", "/thing", noop);
  r.add("POST", "/thing", noop);
  const allowed = r.allowedMethods("/thing").sort();
  assert.deepEqual(allowed, ["GET", "POST"]);
});

test("case-insensitive method matching", () => {
  const r = new Router();
  r.add("get", "/y", noop);
  assert.ok(r.match("GET", "/y"));
});
