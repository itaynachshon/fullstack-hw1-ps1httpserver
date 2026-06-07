# Loom

**A creative HTTP/1.1 framework woven from raw TCP sockets — built with only Node's `net` module.**

Loom is a small, expressive web framework written from scratch for Problem Set #1. It parses HTTP/1.1 by hand, generates valid responses by hand, and ships a fluent, Express‑inspired API — plus a signature creative feature, **Loom Live**: live‑reload and a real‑time request inspector, both delivered over Server‑Sent Events written directly onto raw sockets.

> No `http`, no `http2`, no Express, no third‑party HTTP libraries. Just `node:net` and a handful of Node core utilities (`fs`, `path`, `url`, `zlib`, `crypto`).

---

## Quick start

Requires **Node.js ≥ 23.6** (Node runs the TypeScript sources directly via native type‑stripping — there is **no build step** and **zero runtime dependencies**).

```bash
# from Fullstack/HW1
node examples/server.ts
# then open http://localhost:3000  and  http://localhost:3000/_loom
```

Run the test suite:

```bash
npm test          # 37 tests, node:test, no build
npm run typecheck # optional: tsc --noEmit (dev-only)
```

> The only `devDependencies` are `typescript` and `@types/node`, used purely for the optional `typecheck` script. They are **not** required to run the server or the tests.

---

## The API at a glance

```ts
import { loom } from "./src/index.ts";

const app = loom();

app.use(loom.json());                 // body parsing middleware

app.get("/api/users/:id", (req, res) => {
  res.json({ id: req.params.id, query: req.query });
});

app.post("/api/users", (req, res) => {
  res.status(201).json(req.body);     // chainable, Express-style
});

app.route("/api/posts")               // grouped, chainable routes
  .get(listPosts)
  .post(createPost);

app.static("/", "./public", { live: true }); // static files + Loom Live

app.listen(3000, () => console.log("up on :3000"));
```

### Request (`req`)
- `req.method`, `req.path`, `req.httpVersion`, `req.target`
- `req.params` — route params from `:id` / `*` patterns
- `req.query` — parsed query (repeated keys become arrays)
- `req.get(name)` — **case‑insensitive** header access
- `req.body` — populated by a body parser (`loom.json()`, etc.)
- `req.rawBody` — the raw `Buffer`, always available

### Response (`res`)
- `res.status(code)` — set status (chainable)
- `res.set(name, value)` / `res.type(ct)` — headers (CRLF‑sanitized)
- `res.json(obj)` · `res.send(any)` · `res.html(str)` · `res.text(str)`
- `res.redirect(url[, status])`
- `res.sendFile(path)` — streamed, correct MIME + `Content-Length`
- `res.send()` is content‑negotiating: objects → JSON, strings → `text/html`, Buffers → `application/octet-stream`.

### App
- `app.get/post/put/delete/patch(path, handler)` and `app.route(path)`
- `app.use(middleware)` — async pipeline (`(req, res, next) => …`)
- `app.static(prefix, dir, options)` — Express‑style mounting, incl. virtual prefixes (`app.static("/static", "./public")`)
- `app.listen(port, cb)` / `app.close(cb)`

---

## Why this design? (API rationale)

The brief asked for an API that is *fun and easy to use*. I optimized for the **principle of least surprise** for anyone who has touched Express, while fixing a few Express papercuts:

- **A single fluent factory, `loom()`.** No `new`, no ceremony. Body parsers hang off the same object (`loom.json()`), so there is exactly one import to remember.
- **Chainable responses (`res.status(201).json(...)`).** Familiar and readable. Every mutator returns `this`.
- **Content‑negotiating `send()`** so the common case is one call — but I deliberately **dropped the `res.send(number)` "status" overload** that some toy frameworks add, because it collides with sending a numeric body. Status is always explicit via `res.status()`.
- **Case‑insensitive headers and array‑aware queries** because real HTTP is messy and handlers shouldn't have to care.
- **`app.route()` grouping** to keep RESTful resources tidy.
- **Async‑first.** Handlers and middleware may be `async`; rejections are caught and turned into clean `500`s instead of crashing the process.

The framework is **TypeScript** for a typed, self‑documenting public API, but runs on plain `node` thanks to Node ≥ 23.6 type‑stripping — so it stays **zero‑dependency and zero‑build**.

---

## Architecture

```
src/
  index.ts     Public surface: the loom() factory + exports
  app.ts       net server, per-connection state machine, dispatch pipeline
  parser.ts    Incremental, Buffer-based HTTP/1.1 request parser
  request.ts   LoomRequest: path/query/params/headers/body
  response.ts  LoomResponse: status line + headers + body, keep-alive aware
  router.ts    Registration-order routing with :params and wildcards
  body.ts      json / urlencoded / text / raw body parsers
  static.ts    Static file serving (traversal-safe, MIME, conditional GET)
  live.ts      Loom Live: SSE hub + file watcher + inspector dashboard
  mime.ts      Extension → MIME map (+ charset for text)
  errors.ts    HttpError + reason phrases + safe error pages
  types.ts     Shared public types
```

**Request lifecycle:** raw TCP chunks are appended to a per‑connection buffer → the parser extracts one complete request at a time → a middleware pipeline runs → the router matches (else static, else 404) → the handler writes a response → if keep‑alive, the loop continues on the same socket.

Responses are **serialized per connection**: the next request is not dispatched until the current response (including a streamed file) has fully flushed, which keeps the byte stream correct under keep‑alive and pipelining.

---

## Creative feature — Loom Live

Enable it by adding `{ live: true }` to a static mount:

```ts
app.static("/", "./public", { live: true });
```

Two things light up, both implemented as **Server‑Sent Events written straight onto raw `net` sockets** (an SSE response is just an HTTP response you never close):

1. **Live reload** — Loom injects a tiny `<script>` into served HTML that opens an `EventSource("/_loom/live")`. A debounced, recursive file watcher pushes a `reload` event whenever a file under the static root changes, and the browser refreshes itself. (Because injection changes the byte size, those HTML responses are sent from memory with a recomputed `Content-Length`.)
2. **Request inspector** — open **`http://localhost:3000/_loom`** for a self‑contained, framework‑free dashboard. Every incoming request streams in live (method, path, status, duration) — a from‑scratch "network tab." The inspector never logs its own event stream, avoiding a feedback loop.

This shows the protocol mastery the assignment is really about: once you understand that HTTP is just framed text over a socket, real‑time streaming falls out naturally.

---

## Production hardening (the interesting edge cases)

Loom is built to survive real clients, not just the happy path:

- **TCP framing** — handles partial reads and **pipelined** requests via an incremental buffer; never `toString()`s the whole payload, so **binary bodies and files stay byte‑for‑byte intact**.
- **Keep‑alive** — HTTP/1.1 default; correct `Content-Length` on every response; honors `Connection: close`; idle sockets time out.
- **`Expect: 100-continue`** — replies `100 Continue` so large uploads don't deadlock.
- **Request smuggling** — rejects requests carrying both `Content-Length` and `Transfer-Encoding` (400).
- **Chunked** request bodies are decoded; unknown transfer codings get `501`.
- **DoS limits** — header block capped (`431`) and body size capped during accumulation (`413`).
- **Directory traversal** — path resolution uses `path.relative` (not the buggy `startsWith` check), rejecting `..` escapes and null bytes (`403`).
- **Correct status semantics** — `404` vs `405` (with `Allow`), automatic `HEAD` (headers, no body) and `OPTIONS`.
- **Resilience** — socket errors (`ECONNRESET`) are swallowed; a failed file watch disables live‑reload without taking the server down; `EADDRINUSE` is reported clearly.

---

## Tests

`npm test` runs 37 tests with the built‑in `node:test` runner:

- **parser** — partial framing, pipelining, binary bodies, chunked decode, CL+TE rejection, header/body limits, 100‑continue signaling.
- **router** — params, wildcards, registration order, trailing‑slash normalization, allowed‑methods.
- **static** — text + binary (byte‑for‑byte) serving, index resolution, virtual prefixes, conditional `304`, `404`, traversal blocking.
- **server (integration)** — driven by a **raw `net.Socket` client** (not `fetch`) to genuinely exercise keep‑alive (two requests on one socket), pipelined ordering, chunked bodies, `413`, the `100-continue` flow, and the SSE handshake.

---

## Try the demo manually

```bash
node examples/server.ts

curl -s http://localhost:3000/api/hello
curl -s http://localhost:3000/api/users
curl -s http://localhost:3000/api/users/1
curl -s -X POST http://localhost:3000/api/users \
  -H 'content-type: application/json' \
  -d '{"name":"Grace Hopper","email":"grace@example.com"}'

# Open in a browser:
#   http://localhost:3000/        (edit examples/public/* and watch it auto-reload)
#   http://localhost:3000/_loom   (watch requests stream in live)
```

---

## License

MIT
