/**
 * SinwanJS Core Runtime — HTTPRouter Plugin
 *
 * Radix-tree HTTPRouter with static fastpath, ALL bucket fallback,
 * and manual URL parsing for lower overhead.
 */

import type { HttpContext } from "../context/http-context";
import * as path from "node:path";

export type RouteHandler = (ctx: HttpContext) => Promise<void> | void;

const SPECIFIC_METHODS = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "HEAD",
  "QUERY",
] as const;

type SpecificMethod = (typeof SPECIFIC_METHODS)[number];
type HttpMethod = SpecificMethod | "ALL";

const SPECIFIC_METHODS_SET = new Set<string>(SPECIFIC_METHODS);

function isSpecificMethod(method: string): method is SpecificMethod {
  return SPECIFIC_METHODS_SET.has(method);
}

interface HttpRoute {
  method: HttpMethod;
  path: string;
  handlers: RouteHandler[];
}

interface RadixNode {
  prefix: string;
  children: RadixNode[];
  isParam: boolean;
  paramName: string;
  isWildcard: boolean;
  handlers: Partial<Record<HttpMethod, RouteHandler[]>>;
}

/** Handlers created by `HTTPRouter.static()`: a chain ending in one answers 404 on a miss. */
const staticFileHandlers = new WeakSet<RouteHandler>();

/** Decode a path segment for `ctx.params`; a malformed escape keeps the raw segment. */
function decodeSegment(segment: string): string {
  if (segment.indexOf("%") === -1) return segment;
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** `ctx.skip()` after the chain halted has no effect: say so outside production. */
function warnIgnoredSkip(ctx: HttpContext): void {
  ctx.clearSkip();
  if (process.env.NODE_ENV !== "production") {
    console.warn(
      "[sinwan] ctx.skip() was called but the chain already halted (responded/stopped/responded-early). The skip has no effect.",
    );
  }
}

function createRadixNode(prefix: string): RadixNode {
  return {
    prefix,
    children: [],
    isParam: prefix.startsWith(":"),
    paramName: prefix.startsWith(":") ? prefix.slice(1) : "",
    isWildcard: prefix === "*",
    handlers: {},
  };
}

// Helper for zero-prototype empty params object.
function createEmptyParams(): Record<string, string> {
  return Object.create(null);
}

// Fast key-by-key copy — cheaper than spread (avoids iterator protocol).
function copyParams(src: Record<string, string>): Record<string, string> {
  const dst: Record<string, string> = Object.create(null);
  for (const key in src) dst[key] = src[key]!;
  return dst;
}

function addHandlers(
  node: RadixNode,
  method: HttpMethod,
  handlers: RouteHandler[],
  path: string,
): void {
  if (node.handlers[method]) {
    throw new Error(
      `[sinwan] Duplicate route: ${method} "${path}" is already registered. Use a different path or remove the duplicate registration.`,
    );
  }
  node.handlers[method] = handlers;
}

function getHandlers(
  node: RadixNode,
  method: HttpMethod,
): RouteHandler[] | null {
  return node.handlers[method] ?? null;
}

function nodeHasAnyHandlers(node: RadixNode): boolean {
  for (const key in node.handlers) {
    const bucket = node.handlers[key as HttpMethod];
    if (bucket && bucket.length > 0) return true;
  }
  return false;
}

function normalizePath(path: string): string {
  if (path === "") return "/";
  if (path.length > 1 && path.charCodeAt(path.length - 1) === 47) {
    return path.slice(0, -1);
  }
  return path;
}

function splitPath(path: string): string[] {
  return path.split("/").filter(Boolean);
}

function segmentPath(pathname: string): string[] {
  const segments: string[] = [];
  let start = pathname.charCodeAt(0) === 47 ? 1 : 0;
  for (let i = start; i <= pathname.length; i += 1) {
    if (i === pathname.length || pathname.charCodeAt(i) === 47) {
      if (i > start) segments.push(pathname.slice(start, i));
      start = i + 1;
    }
  }
  return segments;
}

function clearParams(params: Record<string, string>): void {
  for (const key in params) delete params[key];
}

function wildcardValue(segments: string[], depth: number): string {
  let rest = "";

  for (let i = depth; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg === undefined || seg === "") continue;
    if (rest === "") rest = seg;
    else rest += `/${seg}`;
  }

  return rest ? `/${rest}` : "";
}

// ── Radix Insert ──────────────────────────────────────────────

function radixInsert(
  root: RadixNode,
  segments: string[],
  depth: number,
  method: HttpMethod,
  handlers: RouteHandler[],
): void {
  if (depth === segments.length) {
    addHandlers(root, method, handlers, `/${segments.join("/")}`);
    return;
  }

  const seg = segments[depth];
  if (seg === undefined) return;

  if (seg === "*") {
    let wildcardChild: RadixNode | undefined;
    for (const child of root.children) {
      if (child.isWildcard) {
        wildcardChild = child;
        break;
      }
    }
    if (!wildcardChild) {
      wildcardChild = createRadixNode("*");
      root.children.push(wildcardChild);
    }
    addHandlers(wildcardChild, method, handlers, `/${segments.join("/")}`);
    return;
  }

  if (seg.startsWith(":")) {
    const paramName = seg.slice(1);
    let paramChild: RadixNode | undefined;
    for (const child of root.children) {
      if (child.isParam && child.paramName === paramName) {
        paramChild = child;
        break;
      }
    }
    if (!paramChild) {
      paramChild = createRadixNode(seg);
      root.children.push(paramChild);
    }
    radixInsert(paramChild, segments, depth + 1, method, handlers);
    return;
  }

  for (const child of root.children) {
    if (child.isParam || child.isWildcard) continue;
    if (child.prefix !== seg) continue;
    radixInsert(child, segments, depth + 1, method, handlers);
    return;
  }

  const newNode = createRadixNode(seg);
  root.children.push(newNode);
  radixInsert(newNode, segments, depth + 1, method, handlers);
}

// ── Radix Search ──────────────────────────────────────────────

function radixSearch(
  node: RadixNode,
  segments: string[],
  depth: number,
  method: HttpMethod,
  params: Record<string, string>,
): RouteHandler[] | null {
  if (depth === segments.length) {
    const direct = getHandlers(node, method);
    if (direct) return direct;

    for (const child of node.children) {
      if (child.isWildcard) {
        params["_wildcard"] = "";
        return getHandlers(child, method);
      }
    }

    return null;
  }

  const seg = segments[depth];
  if (seg === undefined) return null;

  for (const child of node.children) {
    if (child.isParam || child.isWildcard) continue;

    if (child.prefix !== seg) continue;
    const found = radixSearch(child, segments, depth + 1, method, params);
    if (found) return found;
  }

  for (const child of node.children) {
    if (!child.isParam) continue;

    params[child.paramName] = decodeSegment(seg);
    const found = radixSearch(child, segments, depth + 1, method, params);
    if (found) return found;
    delete params[child.paramName];
  }

  for (const child of node.children) {
    if (!child.isWildcard) continue;
    params["_wildcard"] = wildcardValue(segments, depth);
    return getHandlers(child, method);
  }

  return null;
}

function radixHasAnyMethod(
  node: RadixNode,
  segments: string[],
  depth: number,
): boolean {
  if (depth === segments.length) {
    if (nodeHasAnyHandlers(node)) return true;
    for (const child of node.children) {
      if (child.isWildcard) return nodeHasAnyHandlers(child);
    }
    return false;
  }

  const seg = segments[depth];
  if (seg === undefined) return false;

  for (const child of node.children) {
    if (child.isParam || child.isWildcard) continue;

    if (child.prefix !== seg) continue;
    if (radixHasAnyMethod(child, segments, depth + 1)) return true;
  }

  for (const child of node.children) {
    if (!child.isParam) continue;
    if (radixHasAnyMethod(child, segments, depth + 1)) return true;
  }

  for (const child of node.children) {
    if (!child.isWildcard) continue;
    return nodeHasAnyHandlers(child);
  }

  return false;
}

export class HTTPRouter {
  public readonly name = "sinwan:http-router";

  private readonly routes: HttpRoute[] = [];

  /** Returns a read-only view of registered routes (used by mount()). */
  getRoutes(): readonly HttpRoute[] {
    return this.routes;
  }

  // HTTPRouter-level middleware; baked into each route's chain at registration
  // time (registration-order semantics) rather than applied at resolve time.
  // The only exception is handle()'s 404/405 path, which has no route chain.
  private readonly middlewares: RouteHandler[] = [];

  /** Returns a copy of this router's middleware list. */
  getMiddlewares(): RouteHandler[] {
    return [...this.middlewares];
  }

  private readonly staticRoutes: Record<
    SpecificMethod,
    Map<string, RouteHandler[]>
  > = {
    GET: new Map(),
    POST: new Map(),
    PUT: new Map(),
    PATCH: new Map(),
    DELETE: new Map(),
    OPTIONS: new Map(),
    HEAD: new Map(),
    QUERY: new Map(),
  };

  private readonly staticAll: Map<string, RouteHandler[]> = new Map();

  private readonly radix: Record<SpecificMethod, RadixNode> = {
    GET: createRadixNode(""),
    POST: createRadixNode(""),
    PUT: createRadixNode(""),
    PATCH: createRadixNode(""),
    DELETE: createRadixNode(""),
    OPTIONS: createRadixNode(""),
    HEAD: createRadixNode(""),
    QUERY: createRadixNode(""),
  };

  private readonly radixAll: RadixNode = createRadixNode("");

  // ─── Middleware & Grouping ────────────────────────────────

  /**
   * Add HTTPRouter-level middleware. Baked into routes registered after this
   * call; unmatched (404/405) requests run all of it before the fallback.
   */
  use(...handlers: RouteHandler[]) {
    this.middlewares.push(...handlers);
  }

  /** Mount a group of routes under a prefix. */
  group(prefix: string, callback: (HTTPRouter: HTTPRouter) => void) {
    const childRouter = new HTTPRouter();
    callback(childRouter);
    this.mount(prefix, childRouter);
  }

  /** Mount an existing HTTPRouter instance under a prefix. */
  mount(prefix: string, HTTPRouter: HTTPRouter) {
    const cleanPrefix = prefix === "/" ? "" : prefix.replace(/\/$/, "");
    const childRoutes = HTTPRouter.getRoutes();
    const childRouteCount = childRoutes.length;
    // Each child route's handlers already carry the child router's middleware
    // (baked in at child registration time). this.add() bakes this (parent)
    // router's middleware at mount time, yielding parent mw -> child mw -> handlers.
    for (let routeIndex = 0; routeIndex < childRouteCount; routeIndex += 1) {
      const route = childRoutes[routeIndex];
      if (!route) continue;

      let mergedPath = cleanPrefix + route.path;
      if (mergedPath === "" || mergedPath === "//") mergedPath = "/";

      this.add(route.method, mergedPath, route.handlers);
    }
  }

  /**
   * Serve static files from a directory.
   * Only responds if the file exists on disk: a miss falls through to a
   * matching `all()` route (an SPA fallback), else answers the router's 404.
   *
   * Security: Uses path.relative() to detect ALL traversal attempts including
   * URL-encoded sequences, double encoding, and mixed encoding attacks.
   *
   * @param prefix The URL prefix (e.g. "/public")
   * @param root   The local directory path (e.g. "./public")
   */
  static(prefix: string, root: string) {
    const cleanPrefix = prefix === "/" ? "" : prefix.replace(/\/$/, "");
    const cleanRoot = path.resolve(root.replace(/\/$/, ""));

    const handler: RouteHandler = async (ctx) => {
      const subPath = ctx.params["_wildcard"] || "";
      if (subPath === "") return;

      // Security: Decode URL-encoded sequences (handles %2e%2e%2f, etc.)
      let decodedPath: string;
      try {
        // Decode multiple times to catch double/triple encoding attacks
        decodedPath = subPath;
        let prev = "";
        while (prev !== decodedPath) {
          prev = decodedPath;
          decodedPath = decodeURIComponent(decodedPath);
        }
      } catch {
        // Invalid encoding - reject
        return;
      }

      // Security: Reject any path containing traversal sequences
      // This catches both encoded and decoded ".." attempts
      if (decodedPath.includes("..") || decodedPath.includes("\0")) {
        return;
      }

      // Build the full path
      const normalizedSubPath = decodedPath.startsWith("/")
        ? decodedPath.slice(1)
        : decodedPath;
      const filePath = path.resolve(cleanRoot, normalizedSubPath);

      // Security: Use path.relative() to detect if the resolved path escapes root
      // If the relative path starts with "..", it's outside the allowed directory
      const relativePath = path.relative(cleanRoot, filePath);
      if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
        return;
      }

      const file = Bun.file(filePath);
      if (await file.exists()) {
        ctx.file(filePath);
      }
    };
    staticFileHandlers.add(handler);
    this.get(cleanPrefix + "/*", handler);
  }

  // ─── Route Registration ───────────────────────────────────

  get(path: string, ...handlers: RouteHandler[]) {
    this.add("GET", path, handlers);
  }
  post(path: string, ...handlers: RouteHandler[]) {
    this.add("POST", path, handlers);
  }
  put(path: string, ...handlers: RouteHandler[]) {
    this.add("PUT", path, handlers);
  }
  patch(path: string, ...handlers: RouteHandler[]) {
    this.add("PATCH", path, handlers);
  }
  delete(path: string, ...handlers: RouteHandler[]) {
    this.add("DELETE", path, handlers);
  }
  options(path: string, ...handlers: RouteHandler[]) {
    this.add("OPTIONS", path, handlers);
  }
  head(path: string, ...handlers: RouteHandler[]) {
    this.add("HEAD", path, handlers);
  }
  /**
   * Register a QUERY route handler.
   *
   * `QUERY` (draft-ietf-httpbis-safe-method-w-body) is a safe, idempotent HTTP
   * method that — unlike `GET` — carries a request body, intended for complex
   * queries that don't fit in the URL query string. The body is read with
   * `ctx.parseBody()` / `ctx.req.json()` like any other body-carrying method.
   */
  query(path: string, ...handlers: RouteHandler[]) {
    this.add("QUERY", path, handlers);
  }
  all(path: string, ...handlers: RouteHandler[]) {
    this.add("ALL", path, handlers);
  }

  private add(method: HttpMethod, path: string, handlers: RouteHandler[]) {
    const normalized = normalizePath(path);

    // Registration-order semantics: snapshot the middleware registered so far
    // into this route's chain, so middleware added later does not apply to
    // routes registered earlier.
    const mw = this.middlewares;
    const chain = mw.length > 0 ? [...mw, ...handlers] : handlers;

    this.routes.push({ method, path: normalized, handlers: chain });

    const hasParamsOrWildcard =
      normalized.includes(":") || normalized.includes("*");

    if (method === "ALL") {
      if (!hasParamsOrWildcard) {
        const current = this.staticAll.get(normalized);
        if (current)
          throw new Error(
            `[sinwan] Duplicate route: ALL "${normalized}" is already registered. Use a different path or remove the duplicate registration.`,
          );
        this.staticAll.set(normalized, chain);
      } else {
        const segments = splitPath(normalized);
        radixInsert(this.radixAll, segments, 0, "ALL", chain);
      }
      return;
    }

    if (!hasParamsOrWildcard) {
      const current = this.staticRoutes[method].get(normalized);
      if (current)
        throw new Error(
          `[sinwan] Duplicate route: ${method} "${normalized}" is already registered. Use a different path or remove the duplicate registration.`,
        );
      this.staticRoutes[method].set(normalized, chain);
      return;
    }

    const segments = splitPath(normalized);
    radixInsert(this.radix[method], segments, 0, method, chain);
  }

  // ─── Resolution ───────────────────────────────────────────

  public resolve(
    method: string,
    pathname: string,
  ):
    | {
        type: "match";
        source: "specific" | "all";
        handlers: RouteHandler[];
        params: Record<string, string>;
      }
    | { type: "method-not-allowed"; allowed: SpecificMethod[] }
    | null {
    const m = isSpecificMethod(method) ? method : undefined;

    let segs: string[] | null = null;

    // 1) Exact method match
    if (m) {
      const staticBucket = this.staticRoutes[m].get(pathname);
      if (staticBucket) {
        return {
          type: "match",
          source: "specific",
          handlers: staticBucket,
          params: createEmptyParams(),
        };
      }

      if (segs === null) segs = segmentPath(pathname);
      const params: Record<string, string> = Object.create(null);
      const handlerBucket = radixSearch(this.radix[m], segs, 0, m, params);
      if (handlerBucket) {
        return {
          type: "match",
          source: "specific",
          handlers: handlerBucket,
          params: copyParams(params),
        };
      }

      // 2) HEAD fallback to GET
      if (m === "HEAD") {
        const getStatic = this.staticRoutes.GET.get(pathname);
        if (getStatic) {
          return {
            type: "match",
            source: "specific",
            handlers: getStatic,
            params: createEmptyParams(),
          };
        }

        clearParams(params);
        const getBucket = radixSearch(this.radix.GET, segs, 0, "GET", params);
        if (getBucket) {
          return {
            type: "match",
            source: "specific",
            handlers: getBucket,
            params: copyParams(params),
          };
        }
      }
    }

    // 3) ALL bucket fallback
    const allStatic = this.staticAll.get(pathname);
    if (allStatic) {
      return {
        type: "match",
        source: "all",
        handlers: allStatic,
        params: createEmptyParams(),
      };
    }

    if (segs === null) segs = segmentPath(pathname);
    const params: Record<string, string> = Object.create(null);
    const allBucket = radixSearch(this.radixAll, segs, 0, "ALL", params);
    if (allBucket) {
      return {
        type: "match",
        source: "all",
        handlers: allBucket,
        params: copyParams(params),
      };
    }

    // 4) 405 detection
    const segsFor405 = segs;
    let routeExists = false;
    for (const sm of SPECIFIC_METHODS) {
      if (
        this.staticRoutes[sm].has(pathname) ||
        radixHasAnyMethod(this.radix[sm], segsFor405, 0)
      ) {
        routeExists = true;
        break;
      }
    }
    if (!routeExists) {
      routeExists =
        this.staticAll.has(pathname) ||
        radixHasAnyMethod(this.radixAll, segsFor405, 0);
    }

    if (routeExists)
      return {
        type: "method-not-allowed",
        allowed: this.resolveAllowedMethods(pathname, segsFor405),
      };

    return null;
  }

  /**
   * Compute the list of `SpecificMethod`s that have a handler (static or radix)
   * for `pathname`, used to populate the RFC 9110 `Allow` header on 405
   * responses.
   *
   * Called only from the 405 path, which is reached after the ALL bucket
   * fallback (step 3) has already failed to match — so no `ALL` route exists
   * for this pathname and we only need to scan the per-method buckets.
   */
  private resolveAllowedMethods(
    pathname: string,
    segments: string[],
  ): SpecificMethod[] {
    const allowed: SpecificMethod[] = [];
    for (const sm of SPECIFIC_METHODS) {
      if (
        this.staticRoutes[sm].has(pathname) ||
        radixHasAnyMethod(this.radix[sm], segments, 0)
      ) {
        allowed.push(sm);
      }
    }
    return allowed;
  }

  private resolveAll(
    pathname: string,
  ): { handlers: RouteHandler[]; params: Record<string, string> } | null {
    const allStatic = this.staticAll.get(pathname);
    if (allStatic) {
      return { handlers: allStatic, params: createEmptyParams() };
    }

    const params: Record<string, string> = Object.create(null);
    const segments = segmentPath(pathname);
    const allBucket = radixSearch(this.radixAll, segments, 0, "ALL", params);
    if (allBucket) {
      return { handlers: allBucket, params: copyParams(params) };
    }

    return null;
  }

  // ─── Static handler chain runner ─────────────────────────

  private static async runChainAsync(
    ctx: HttpContext,
    chain: RouteHandler[],
    startIndex: number,
    firstResult: Promise<void>,
    onError?: (error: unknown) => Promise<void> | void,
  ): Promise<void> {
    const len = chain.length;
    let i = startIndex;
    try {
      await firstResult;
      if (ctx.isFailed()) throw ctx.failError;
      if (ctx.hasResponded() || ctx.isStopped() || ctx.isRespondEarly()) {
        if (ctx.isSkipped()) warnIgnoredSkip(ctx);
        return;
      }
      if (ctx.isSkipped()) {
        i += ctx.skipCount;
        ctx.clearSkip();
      }
      for (let j = i + 1; j < len; j += 1) {
        const h = chain[j];
        if (h) await h(ctx);
        if (ctx.isFailed()) throw ctx.failError;
        if (ctx.hasResponded() || ctx.isStopped() || ctx.isRespondEarly()) {
          if (ctx.isSkipped()) warnIgnoredSkip(ctx);
          return;
        }
        if (ctx.isSkipped()) {
          j += ctx.skipCount;
          ctx.clearSkip();
        }
      }
    } catch (error) {
      if (onError) {
        await onError(error);
        ctx.clearFail();
        return;
      }
      throw error;
    }
  }

  private static runChain(
    ctx: HttpContext,
    chain: RouteHandler[],
    onError?: (error: unknown) => Promise<void> | void,
  ): void | Promise<void> {
    const len = chain.length;
    for (let i = 0; i < len; i += 1) {
      const handler = chain[i];
      if (!handler) continue;
      const result = handler(ctx);
      if (result instanceof Promise) {
        return HTTPRouter.runChainAsync(ctx, chain, i, result, onError);
      }

      if (ctx.isFailed()) {
        if (onError) {
          const r = onError(ctx.failError);
          ctx.clearFail();
          if (r instanceof Promise) return r;
        }
        throw ctx.failError;
      }
      if (ctx.hasResponded() || ctx.isStopped() || ctx.isRespondEarly()) {
        if (ctx.isSkipped()) warnIgnoredSkip(ctx);
        return;
      }
      if (ctx.isSkipped()) {
        i += ctx.skipCount;
        ctx.clearSkip();
      } // Skip next N handlers
    }
  }

  // ─── Request Handling ─────────────────────────────────────

  /**
   * Resolve the incoming request against registered routes and run the
   * matched handler chain. Called directly by the Runtime for HTTP requests.
   *
   * @param ctx     The request context (must have `req` set; HTTP only).
   * @param onError Optional error handler invoked when a chain handler throws.
   *                Receives the error; the error handler is expected to set a
   *                response on the context.
   * @returns A Promise when the chain is async, otherwise void.
   */
  handle(
    ctx: HttpContext,
    onError?: (error: unknown) => Promise<void> | void,
  ): void | Promise<void> {
    const pathname = ctx.pathname || "/";
    const match = this.resolve(ctx.req.method, pathname);

    if (!match || match.type === "method-not-allowed") {
      // No route chain to bake middleware into, so run this router's
      // middleware directly before the 404/405 fallback. This lets `cors()`
      // answer preflights and decorate the fallback response.
      const mw = this.middlewares;
      if (mw.length > 0) {
        const result = HTTPRouter.runChain(ctx, mw, onError);
        if (result instanceof Promise) {
          return result.then(() =>
            HTTPRouter.respondUnmatched(ctx, match, pathname),
          );
        }
      }
      HTTPRouter.respondUnmatched(ctx, match, pathname);
      return;
    }

    // Middleware is baked into match.handlers at registration time
    // (registration-order semantics), so run the chain as-is.
    ctx.params = match.params;
    const result = HTTPRouter.runChain(ctx, match.handlers, onError);

    if (result instanceof Promise) {
      return this.handleAsyncFallback(ctx, match, pathname, result, onError);
    }

    if (ctx.hasResponded() || ctx.isStopped()) return;

    if (match.source === "specific") {
      const allMatch = this.resolveAll(pathname);
      if (!allMatch) {
        HTTPRouter.respondStaticMiss(ctx, match.handlers, pathname);
        return;
      }

      ctx.params = allMatch.params;
      return HTTPRouter.runChain(ctx, allMatch.handlers, onError);
    }
  }

  /** A static-file chain that found no file (and no `all` fallback): the normal 404. */
  private static respondStaticMiss(
    ctx: HttpContext,
    handlers: RouteHandler[],
    pathname: string,
  ): void {
    const last = handlers[handlers.length - 1];
    if (last && staticFileHandlers.has(last) && !ctx.hasResponded()) {
      HTTPRouter.respondUnmatched(ctx, null, pathname);
    }
  }

  /** Send the auto 404/405 response unless middleware already responded. */
  private static respondUnmatched(
    ctx: HttpContext,
    match: { type: "method-not-allowed"; allowed: SpecificMethod[] } | null,
    pathname: string,
  ): void {
    if (ctx.hasResponded()) return;

    // No route matched → auto 404
    if (!match) {
      ctx.json({ error: "Not Found", path: pathname }, 404);
      return;
    }

    // RFC 9110 §15.5.5: a 405 response MUST include an Allow header listing
    // the methods that have a handler for the matched path.
    if (match.allowed.length > 0) {
      ctx.setHeader("Allow", match.allowed.join(", "));
    }
    ctx.json({ error: "Method Not Allowed" }, 405);
  }

  private async handleAsyncFallback(
    ctx: HttpContext,
    match:
      | {
          type: "match";
          source: "specific" | "all";
          handlers: RouteHandler[];
          params: Record<string, string>;
        }
      | { type: "method-not-allowed"; allowed: SpecificMethod[] }
      | null,
    pathname: string,
    result: Promise<void>,
    onError?: (error: unknown) => Promise<void> | void,
  ): Promise<void> {
    await result;
    if (ctx.hasResponded() || ctx.isStopped()) return;
    if (match && match.type === "match" && match.source === "specific") {
      const allMatch = this.resolveAll(pathname);
      if (allMatch) {
        ctx.params = allMatch.params;
        await HTTPRouter.runChain(ctx, allMatch.handlers, onError);
      } else {
        HTTPRouter.respondStaticMiss(ctx, match.handlers, pathname);
      }
    }
  }
}
