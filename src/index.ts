import { LoomApp } from "./app.ts";
import { json, raw, text, urlencoded } from "./body.ts";
import type { AppOptions } from "./types.ts";

/**
 * Create a Loom application.
 *
 * @example
 * const app = loom();
 * app.use(loom.json());
 * app.get("/hello/:name", (req, res) => res.json({ hi: req.params.name }));
 * app.static("/", "./public");
 * app.listen(3000);
 */
function createApp(options?: AppOptions): LoomApp {
  return new LoomApp(options);
}

/** The Loom factory, with body parsers attached as convenience members. */
export const loom = Object.assign(createApp, { json, urlencoded, text, raw });

export default loom;

export { LoomApp } from "./app.ts";
export { json, urlencoded, text, raw } from "./body.ts";
export { LoomRequest } from "./request.ts";
export { LoomResponse } from "./response.ts";
export { Router } from "./router.ts";
export { StaticMount } from "./static.ts";
export { LiveController } from "./live.ts";
export { HttpParser } from "./parser.ts";
export { HttpError } from "./errors.ts";
export type {
  AppOptions,
  Handler,
  Middleware,
  HttpMethod,
  StaticOptions,
  NextFunction,
} from "./types.ts";
