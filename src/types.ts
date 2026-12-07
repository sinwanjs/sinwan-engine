/**
 * SinwanJS Core Runtime — Shared Type Definitions
 *
 * All public types consumed across the engine modules.
 * Concrete class references (Context, EventBus) are imported
 * directly since they are always co-present at runtime.
 */

import type { BunRequest } from "bun";
import type { BaseContext } from "./context/base-context";

/**
 * Union of all protocol-specific context types (rooted at BaseContext).
 */
export type AnyContext = BaseContext;

// ─── Lifecycle System ─────────────────────────────────────────

export enum LifecycleState {
  IDLE = "idle",
  INIT = "init",
  READY = "ready",
  SHUTDOWN = "shutdown",
  DESTROYED = "destroyed",
}

/** A lifecycle state as its string value: `"idle" | "init" | "ready" | "shutdown" | "destroyed"`. */
export type LifecycleStateName = `${LifecycleState}`;

export type LifecycleEvent = "init" | "ready" | "shutdown" | "destroy";

// ─── Event System ───────────────────────────────────────────

/** A single event handler function. */
export type EventSource =
  | "runtime"
  | "step-engine"
  | "context"
  | "app"
  | string;

export interface EventMeta {
  /** The listener channel that is being dispatched (can be a wildcard). */
  name: string;
  /** The original emitted event name. */
  event: string;
  /** Millisecond timestamp when the event was dispatched. */
  timestamp: number;
  /** Monotonic sequence number for this EventBus instance. */
  sequence: number;
  /** Request identifier if available on the Context. */
  requestId?: string;
  /** Who emitted the event (runtime, step-engine, context, etc.). */
  source?: EventSource;
}

export interface EmitOptions {
  source?: EventSource;
  requestId?: string;
  timestamp?: number;
  forceDelivery?: boolean;
}

export interface ListenerOptions {
  signal?: AbortSignal;
}

export type EventHandler<P = unknown> = (
  ctx: AnyContext,
  payload?: P,
  meta?: EventMeta,
) => Promise<unknown> | unknown;

/** Map of event names to their handler signatures. */
export type EventMap = Record<string, EventHandler<string>>;

export type EmitResult = "CONTINUE" | "STOP";

export interface EventTraceEntry {
  name: string;
  event: string;
  timestamp: number;
  sequence: number;
  requestId?: string;
  source?: EventSource;
  payload?: unknown;
}

export interface EventTraceOptions {
  enabled?: boolean;
  maxEntries?: number;
  includePayload?: boolean;
}

export interface SSEOptions {
  status?: number;
  retry?: number;
  timeout?: number;
}

export interface SSEController {
  send(
    data: string | object,
    event?: string,
    id?: string,
    retry?: number,
  ): void;
  comment(text: string): void;
  close(): void;
}

export interface SaveFileOptions {
  /** Maximum file size in bytes. */
  maxSize?: number;
  /** List of allowed MIME types (e.g. ['image/png', 'application/pdf']). */
  allowedTypes?: string[];
}

export type ResponseKind =
  | "json"
  | "text"
  | "redirect"
  | "stream"
  | "sse"
  | "file"
  | "buffer"
  | "iterator"
  | "unknown";

export interface GRPCCallPayload {
  name: string;
  package?: string;
  service: string;
  method: string;
  path: string;
  kind: "unary" | "serverStream" | "clientStream" | "bidi";
  request?: unknown;
  metadata: unknown;
  peer?: string;
  data: unknown;
}

export interface InternalEventPayloads {
  "request:start": { method: string; url: string };
  "request:end": { durationMs: number };
  "request:error": { error: unknown };
  "response:set": {
    kind:
      | "json"
      | "text"
      | "redirect"
      | "stream"
      | "buffer"
      | "sse"
      | "file"
      | "iterator";
    statusCode: number;
    contentType: string;
  };
  "header:set": { key: string; value: string };
  "cookie:set": { headers: string[] };
  "body:parsed": { kind: "json" | "form" | "text" };
  "body:parse:error": { error: unknown };
  "file:saved": {
    field: string;
    dest: string;
    size: number;
    name: string;
    type: string;
  };
  "context:stop": undefined;
  "context:dispose": undefined;
  "ws:open": { path: string };
  "ws:message": { path: string; message: string | ArrayBuffer | Uint8Array };
  "ws:close": { path: string; code: number; reason: string };
  "ws:error": { path: string; error: Error };
  "ws:drain": { path: string };
  "ws:ping": { path: string; data: Buffer };
  "ws:pong": { path: string; data: Buffer };
  "tcp:open": { name: string };
  "tcp:data": { name: string; data: Buffer };
  "tcp:close": { name: string; error?: Error };
  "tcp:drain": { name: string };
  "tcp:error": { name: string; error: Error };
  "tcp:connectError": { name: string; error: Error };
  "tcp:end": { name: string };
  "tcp:timeout": { name: string };
  "udp:open": { name: string };
  "udp:close": { name: string };
  "udp:data": { name: string; data: Buffer; port: number; addr: string };
  "udp:drain": { name: string };
  "udp:error": { name: string; error: Error };
  "grpc:call": GRPCCallPayload;
  "grpc:finish": GRPCCallPayload & {
    durationMs: number;
  };
  "grpc:error": GRPCCallPayload & {
    error: unknown;
  };
}

export type InternalEventHandler<P> = (
  ctx: AnyContext,
  payload: P,
  meta?: EventMeta,
) => Promise<unknown> | unknown;

export type InternalEventMap = {
  [K in keyof InternalEventPayloads]: InternalEventHandler<
    InternalEventPayloads[K]
  >;
};

// ─── Error System ───────────────────────────────────────────

/** Normalized error structure produced by ErrorHandler. */
export interface ErrorPayload {
  message: string;
  statusCode?: number;
  stack?: string;
}

// ─── Plugin System ──────────────────────────────────────────

import type { Runtime } from "./runtime";

/**
 * A plugin encapsulates a set of features (Steps, Event Listeners, Services).
 */
export interface Plugin {
  readonly name: string;
  install(runtime: Runtime): void;
}

export interface Request<T extends string = string> extends BunRequest<T> {}
