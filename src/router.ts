import type { Handler, HttpMethod } from "./types.ts";

export const ROUTABLE_METHODS: HttpMethod[] = [
  "GET",
  "POST",
  "PUT",
  "DELETE",
  "PATCH",
];

interface Route {
  method: string;
  regex: RegExp;
  paramNames: string[];
  handler: Handler;
}

export interface RouteMatch {
  handler: Handler;
  params: Record<string, string>;
}

/**
 * Registration-order router: the first route added that matches both method
 * and path wins (predictable, like Express). Supports `:param` segments and a
 * trailing `*` wildcard, and normalizes trailing slashes.
 */
export class Router {
  private readonly routes: Route[] = [];

  add(method: string, pattern: string, handler: Handler): void {
    const { regex, paramNames } = compile(pattern);
    this.routes.push({ method: method.toUpperCase(), regex, paramNames, handler });
  }

  /** Find a handler for this method+path, or `null` if none matches. */
  match(method: string, path: string): RouteMatch | null {
    const normalized = normalizePath(path);
    const upper = method.toUpperCase();
    for (const route of this.routes) {
      if (route.method !== upper) continue;
      const m = route.regex.exec(normalized);
      if (!m) continue;
      return { handler: route.handler, params: extractParams(route, m) };
    }
    return null;
  }

  /** Methods registered for a path (used for 405 Allow / auto OPTIONS). */
  allowedMethods(path: string): string[] {
    const normalized = normalizePath(path);
    const methods = new Set<string>();
    for (const route of this.routes) {
      if (route.regex.test(normalized)) methods.add(route.method);
    }
    return [...methods];
  }
}

function extractParams(route: Route, match: RegExpExecArray): Record<string, string> {
  const params: Record<string, string> = {};
  route.paramNames.forEach((name, i) => {
    const value = match[i + 1];
    if (value !== undefined) params[name] = value;
  });
  return params;
}

function compile(pattern: string): { regex: RegExp; paramNames: string[] } {
  const paramNames: string[] = [];
  const normalized = normalizePath(pattern);
  const regexBody = normalized
    .split("/")
    .map((segment) => {
      if (segment === "") return "";
      if (segment.startsWith(":")) {
        paramNames.push(segment.slice(1));
        return "([^/]+)";
      }
      if (segment === "*") {
        paramNames.push("wildcard");
        return "(.*)";
      }
      return escapeRegex(segment);
    })
    .join("/");
  return { regex: new RegExp(`^${regexBody}$`), paramNames };
}

function normalizePath(path: string): string {
  if (path.length > 1 && path.endsWith("/")) {
    return path.replace(/\/+$/, "") || "/";
  }
  return path;
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
