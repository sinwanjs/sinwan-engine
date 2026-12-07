/**
 * SinwanJS Core Runtime — WSRouter Plugin
 *
 * Handles WebSocket route registration, HTTP-to-WS upgrade dispatch,
 * and Bun WebSocket lifecycle hook wiring.
 *
 * Design:
 *  - Route patterns ("/chat", "/rooms/:id", "/live/*") are matched by an
 *    internal HTTPRouter (static segments before params, decoded params);
 *    hooks are looked up by the matched pattern stored on the socket.
 *  - Upgrade interception runs before HTTP route resolution. If the upgrade hook
 *    calls ctx.json() / ctx.text(), the upgrade is rejected and a normal HTTP
 *    response is returned. Otherwise server.upgrade() is called and Bun handles 101.
 *  - WebSocket hooks use the protocol-specific WsContext (pooled per-protocol
 *    by the Runtime); the upgrade hook still runs on the HttpContext.
 */

import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import type { WsContext, WSSData } from "../context/ws-context";
import type { HttpContext } from "../context/http-context";
import type { Runtime } from "../runtime";
import { HTTPRouter, type RouteHandler } from "./http-router";

// ─── Public Types ──────────────────────────────────────────

export type Compressor =
  | "disable"
  | "shared"
  | "dedicated"
  | "3KB"
  | "4KB"
  | "8KB"
  | "16KB"
  | "32KB"
  | "64KB"
  | "128KB"
  | "256KB";

/** Handler called before upgrading — runs inside the normal HTTP pipeline. */
export type WSUpgradeHandler = (ctx: HttpContext) => Promise<void> | void;

/** Handler called on WS lifecycle events. */
export type WSHook = (
  ws: WsContext,
  ...args: unknown[]
) => Promise<void> | void;

export type WSMessageHook = (
  ws: WsContext,
  message: string | ArrayBuffer | Uint8Array,
) => Promise<void> | void;

export type WSCloseHook = (
  ws: WsContext,
  code: number,
  reason: string,
) => Promise<void> | void;

export type WSPingPongHook = (
  ws: WsContext,
  data: Buffer,
) => Promise<void> | void;

export type WSErrorHook = (ws: WsContext, error: Error) => Promise<void> | void;

/** Configuration object for a WebSocket route. */
export interface WSRouteConfig {
  /** Called before the upgrade. Use ctx.set('ws:data', value) to attach typed data. */
  upgrade?: WSUpgradeHandler;
  /** Called when a socket connection is established. */
  open?: WSHook;
  /** Called when a message is received. */
  message?: WSMessageHook;
  /** Called when a socket is closed. */
  close?: WSCloseHook;
  /** Called when a WebSocket error occurs. */
  error?: WSErrorHook;
  /** Called when the socket is ready to receive more data after backpressure. */
  drain?: WSHook;
  /** Called when a ping is received. */
  ping?: WSPingPongHook;
  /** Called when a pong is received. */
  pong?: WSPingPongHook;
  /**
   * Keys allowed from the upgrade context state into the WS context.
   * Prevents arbitrary key injection from client-controlled data.
   * @default ["userId", "role", "sessionId"]
   */
  allowedStateKeys?: string[];
}

/** Options forwarded to Bun's websocket configuration. */
export interface WSOptions {
  /** Enable per-message deflate compression. Default: false. */
  perMessageDeflate?:
    | boolean
    | {
        compress?: boolean | Compressor;
        decompress?: boolean | Compressor;
      };
  /** Idle timeout in seconds. Default: 120. */
  idleTimeout?: number;
  /** Maximum payload length in bytes. Default: 16MB. */
  maxPayloadLength?: number;
  /** Maximum buffered backpressure in bytes. Default: 1MB. */
  backpressureLimit?: number;
  /** Close connection when backpressure limit is reached. Default: false. */
  closeOnBackpressureLimit?: boolean;
  /** Send pings. Default: true. */
  sendPings?: boolean;
  /** Publish messages to self. Default: false. */
  publishToSelf?: boolean;
}

// ─── Internal ─────────────────────────────────────────────

/** Internal stored route entry. */
interface WSRouteEntry {
  path: string;
  config: WSRouteConfig;
}

type BunWSMessage = string | ArrayBuffer | Uint8Array;

/** Upgrade-context state key the matched route's handler writes its entry to (not exported to the socket). */
const MATCHED_ROUTE_KEY = "_sinwan:ws-route";

// ─── WSRouter ─────────────────────────────────────────────

export class WSRouter {
  public readonly name = "sinwan:ws-router";

  /** Hook table, keyed by the normalized route pattern. */
  private readonly routes = new Map<string, WSRouteEntry>();

  /** Matches request paths to patterns; a route's handler names its entry. */
  private readonly matcher = new HTTPRouter();

  /** WS server options forwarded to Bun.serve. */
  private wsOptions: WSOptions = {};

  /**
   * Register a WebSocket route.
   * @param path URL pattern to match for the upgrade request: a static path,
   *   `:params` (`/rooms/:id`, read with `ctx.params` / `ws.params`) or a
   *   trailing `*`. Registering the same pattern twice throws.
   * @param config Lifecycle hooks for this route.
   */
  ws(path: string, config: WSRouteConfig): void {
    const normalized = this.normalizePath(path);
    if (this.routes.has(normalized)) {
      throw new Error(
        `[sinwan] Duplicate WebSocket route: "${normalized}" is already registered.`,
      );
    }
    const entry: WSRouteEntry = { path: normalized, config };
    const nameRoute: RouteHandler = (ctx) => {
      ctx.set(MATCHED_ROUTE_KEY, entry);
    };
    this.matcher.get(normalized, nameRoute);
    this.routes.set(normalized, entry);
  }

  /**
   * Match the request path: sets `ctx.params` and returns the route, or
   * `undefined` when no WS pattern matches.
   */
  private match(ctx: HttpContext, pathname: string): WSRouteEntry | undefined {
    const found = this.matcher.resolve("GET", pathname);
    if (!found || found.type !== "match") return undefined;
    ctx.params = found.params;
    for (const handler of found.handlers) void handler(ctx);
    return ctx.getOnce<WSRouteEntry>(MATCHED_ROUTE_KEY);
  }

  /**
   * Set Bun WebSocket server-level options.
   * Called by Sinwan before building the Bun.serve config.
   */
  setOptions(opts: WSOptions): void {
    this.wsOptions = opts;
  }

  /**
   * Returns true if at least one WS route is registered.
   */
  hasRoutes(): boolean {
    return this.routes.size > 0;
  }

  /**
   * Build the websocket handler block for Bun.serve.
   * Returns undefined if no routes are registered.
   */
  buildWebSocketHandlers(
    runtime: Runtime,
  ): WebSocketHandler<WSSData> | undefined {
    if (this.routes.size === 0) return undefined;

    const routes = this.routes;

    return {
      ...this.wsOptions,

      open: (ws: ServerWebSocket<WSSData>) => {
        const entry = routes.get(ws.data.route);
        this.runWSHook(
          runtime,
          ws,
          "ws:open",
          { path: ws.data.path },
          entry?.config,
          entry?.config.open,
        );
      },

      message: (ws: ServerWebSocket<WSSData>, message: BunWSMessage) => {
        const entry = routes.get(ws.data.route);
        this.runWSHook(
          runtime,
          ws,
          "ws:message",
          { path: ws.data.path, message },
          entry?.config,
          entry?.config.message,
          message,
        );
      },

      close: (ws: ServerWebSocket<WSSData>, code: number, reason: string) => {
        const entry = routes.get(ws.data.route);
        this.runWSHook(
          runtime,
          ws,
          "ws:close",
          { path: ws.data.path, code, reason },
          entry?.config,
          entry?.config.close,
          code,
          reason,
        );
      },

      error: (error: Error, ws: ServerWebSocket<WSSData>) => {
        const entry = routes.get(ws.data.route);
        this.runWSHook(
          runtime,
          ws,
          "ws:error",
          { path: ws.data.path, error },
          entry?.config,
          entry?.config.error,
          error,
        );
      },

      drain: (ws: ServerWebSocket<WSSData>) => {
        const entry = routes.get(ws.data.route);
        this.runWSHook(
          runtime,
          ws,
          "ws:drain",
          { path: ws.data.path },
          entry?.config,
          entry?.config.drain,
        );
      },

      ping: (ws: ServerWebSocket<WSSData>, data: Buffer) => {
        const entry = routes.get(ws.data.route);
        this.runWSHook(
          runtime,
          ws,
          "ws:ping",
          { path: ws.data.path, data },
          entry?.config,
          entry?.config.ping,
          data,
        );
      },

      pong: (ws: ServerWebSocket<WSSData>, data: Buffer) => {
        const entry = routes.get(ws.data.route);
        this.runWSHook(
          runtime,
          ws,
          "ws:pong",
          { path: ws.data.path, data },
          entry?.config,
          entry?.config.pong,
          data,
        );
      },
    };
  }

  // ─── HTTP Upgrade Handling ───────────────────────────────

  /**
   * Attempt a WebSocket upgrade for the given HTTP request context.
   * Called by the Runtime before HTTP route resolution.
   *
   * @param ctx    The request context (must have `req` set; HTTP only).
   * @param server The Bun server, used to perform the protocol upgrade.
   * @returns `true` if a WS route matched and the request was consumed
   *          (either upgraded, rejected with a response, or failed with 500);
   *          `false` if no WS route matched and the request should fall
   *          through to the HTTP router. A Promise is returned when the
   *          upgrade hook is async.
   */
  tryUpgrade(
    ctx: HttpContext,
    server: Server<unknown> | undefined,
  ): boolean | Promise<boolean> {
    if (!server) return false;

    const pathname = this.extractPathname(ctx.req.url);
    const entry = this.match(ctx, pathname);
    if (!entry) return false;
    const params = ctx.params;

    return (async () => {
      // Run optional upgrade hook — it may reject the connection
      if (entry.config.upgrade) {
        await entry.config.upgrade(ctx);
        // If the upgrade hook set a response, bail out (rejection path)
        if (ctx.hasResponded()) return true;
      }

      // Retrieve any user data set in the upgrade hook
      const userData = ctx.get("ws:data");

      const success = (server as Server<WSSData>).upgrade(ctx.req, {
        data: {
          path: pathname,
          route: entry.path,
          params,
          data: userData ?? null,
          state: ctx.exportState(),
        },
      });

      if (!success) {
        ctx.json({ error: "WebSocket upgrade failed" }, 500);
      }
      // On success Bun sends 101 automatically — no response needed.
      // Either way the request is consumed by this WS route.
      return true;
    })();
  }

  // ─── Helpers ──────────────────────────────────────────────

  private wsHookError(err: unknown): void {
    console.error("[sinwan:ws] Unhandled hook error:", err);
  }

  private runWSHook<A extends unknown[]>(
    runtime: Runtime,
    ws: ServerWebSocket<WSSData>,
    event: string,
    payload: unknown,
    config: WSRouteConfig | undefined,
    hook: ((ctx: WsContext, ...args: A) => Promise<void> | void) | undefined,
    ...args: A
  ): void {
    if (!hook && !runtime.bus.hasListeners(event)) return;

    const ctx = runtime.acquireWsContext();
    ctx.setWS(ws);
    if (ws.data.state && config) {
      // Prevent arbitrary key injection — whitelist only allowed keys
      const allowedKeys = new Set(
        config.allowedStateKeys ?? ["userId", "role", "sessionId"],
      );
      for (const [key, value] of Object.entries(ws.data.state)) {
        if (allowedKeys.has(key)) {
          ctx.set(key, value);
        }
      }
    }

    const finalize = () => {
      ctx.dispose();
      runtime.releaseContext(ctx);
    };

    try {
      const emitResult = runtime.bus.hasListeners(event)
        ? runtime.bus.emitAsync(event, ctx, payload, { source: "ws-router" })
        : undefined;

      const runHook = async () => {
        if (emitResult) await emitResult;
        if (!ctx.isStopped() && hook) await hook(ctx, ...args);
      };

      const result = runHook();
      result.catch(this.wsHookError).finally(finalize);
    } catch (err) {
      finalize();
      this.wsHookError(err);
    }
  }

  private normalizePath(p: string): string {
    if (p === "") return "/";
    if (p.length > 1 && p.charCodeAt(p.length - 1) === 47) {
      return p.slice(0, -1);
    }
    return p;
  }

  private extractPathname(url: string): string {
    const protoIdx = url.indexOf("://");
    let start = 0;
    if (protoIdx !== -1) {
      start = url.indexOf("/", protoIdx + 3);
      if (start === -1) return "/";
    }
    let end = url.length;
    for (let i = start; i < url.length; i++) {
      const cc = url.charCodeAt(i);
      if (cc === 63 || cc === 35) {
        end = i;
        break;
      }
    }
    if (end - start > 1 && url.charCodeAt(end - 1) === 47) end--;
    const pathname = url.slice(start, end);
    return pathname || "/";
  }
}
