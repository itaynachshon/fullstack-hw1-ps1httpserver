import path from "node:path";
import { fileURLToPath } from "node:url";
import { loom } from "../src/index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, "public");

const app = loom();

// --- Middleware -------------------------------------------------------------
app.use(loom.json());
app.use(loom.urlencoded());

// A tiny in-memory "database" so the routes feel real.
interface User {
  id: number;
  name: string;
  email: string;
}
const users: User[] = [
  { id: 1, name: "Ada Lovelace", email: "ada@example.com" },
  { id: 2, name: "Alan Turing", email: "alan@example.com" },
];
let nextId = 3;

// --- Required feature #1: route handlers (GET/POST/:params) -----------------
app.get("/api/hello", (_req, res) => {
  res.json({ message: "Hello from Loom, woven from raw TCP!" });
});

app.get("/api/users", (req, res) => {
  res.json({ users, query: req.query });
});

app.get("/api/users/:id", (req, res) => {
  const user = users.find((u) => u.id === Number(req.params.id));
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json(user);
});

app.post("/api/users", (req, res) => {
  const body = (req.body ?? {}) as Partial<User>;
  if (!body.name || !body.email) {
    res.status(400).json({ error: "name and email are required" });
    return;
  }
  const user: User = { id: nextId++, name: body.name, email: body.email };
  users.push(user);
  res.status(201).json(user);
});

// Chainable route grouping + the full verb set.
app
  .route("/api/users/:id")
  .put((req, res) => {
    const user = users.find((u) => u.id === Number(req.params.id));
    if (!user) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    const body = (req.body ?? {}) as Partial<User>;
    if (body.name) user.name = body.name;
    if (body.email) user.email = body.email;
    res.json(user);
  })
  .delete((req, res) => {
    const index = users.findIndex((u) => u.id === Number(req.params.id));
    if (index === -1) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    const [removed] = users.splice(index, 1);
    res.json({ deleted: removed });
  });

// --- Required feature #2: static file serving (+ Loom Live creative feature) -
// Serves examples/public, injects live-reload, and powers the /_loom inspector.
app.static("/", publicDir, { live: true });

const PORT = Number(process.env.PORT ?? 3000);
app.listen(PORT, () => {
  console.log(`\n  Loom server running at http://localhost:${PORT}`);
  console.log(`  Static site  ->  http://localhost:${PORT}/`);
  console.log(`  API example  ->  http://localhost:${PORT}/api/hello`);
  console.log(`  Live inspector -> http://localhost:${PORT}/_loom\n`);
});
