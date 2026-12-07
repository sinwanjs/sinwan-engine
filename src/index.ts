/**
 * SinwanJS Core Runtime — Public API
 *
 * Barrel export for all public classes, functions, and types.
 */

// ─── Classes ──────────────────────────────────────────────

export { BaseContext, type ContextProtocol } from "./context/base-context";
export type { ContextOptions } from "./context/base-context";
export { HttpContext } from "./context/http-context";
export { WsContext, type WSSData } from "./context/ws-context";
export { TcpContext, type TCPData } from "./context/tcp-context";
export { UdpContext, type UDPData } from "./context/udp-context";
export { GrpcContext, type GRPCData } from "./context/grpc-context";
export { EventBus, type EventBusOptions } from "./event-bus";
export { ErrorHandler, type ErrorHandlerOptions } from "./error-handler";
export type {
  ErrorHook,
  ErrorResponseType,
  ErrorResponseFormatter,
} from "./error-handler";
export {
  ErrorNormalizer,
  type ErrorNormalizerOptions,
} from "./error-normalizer";
export { Runtime, type RuntimeConfig } from "./runtime";
export { Sinwan, type SinwanOptions } from "./sinwan";
export {
  LifecycleManager,
  type LifecyclePayloads,
  type LifecycleEventName,
} from "./lifecycle-manager";
// ─── Functions ────────────────────────────────────────────

export {
  InternalAssets,
  type InternalAssetsOptions,
  type AssetHandler,
  type AssetEntry,
} from "./internal-assets";

export {
  createPlugin,
  createHttpModule,
  createWSModule,
  createTCPModule,
  createUDPModule,
  createGRPCModule,
} from "./modules";
export type {
  PluginConfig,
  SinwanModule,
  HTTPModule,
  HTTPModuleConfig,
  HTTPRouterFluent,
  WSModule,
  WSModuleConfig,
  TCPModule,
  TCPModuleConfig,
  UDPModule,
  UDPModuleConfig,
  GRPCModule,
  GRPCModuleConfig,
} from "./modules";

export { HTTPRouter, type RouteHandler } from "./routers/http-router";

// ─── Middleware ───────────────────────────────────────────
export { cors } from "./middleware/cors";
export type {
  CorsOptions,
  CorsOptionsDelegate,
  OriginOption,
  OriginDelegate,
  StaticOrigin,
} from "./middleware/cors";

export { WSRouter } from "./routers/ws-router";
export type {
  WSRouteConfig,
  WSOptions,
  Compressor,
  WSUpgradeHandler,
  WSHook,
  WSMessageHook,
  WSCloseHook,
  WSErrorHook,
  WSPingPongHook,
} from "./routers/ws-router";

export { TCPRouter } from "./routers/tcp-router";
export type {
  TCPClientConfig,
  TCPConnectOptions,
  TCPCloseHook,
  TCPDataHook,
  TCPErrorHook,
  TCPHook,
  TCPListenOptions,
  TCPRouteConfig,
} from "./routers/tcp-router";

export { UDPRouter } from "./routers/udp-router";
export type {
  UDPConnectOptions,
  UDPListenOptions,
  UDPRouteConfig,
  UDPHook,
  UDPDataHook,
  UDPErrorHook,
  SinwanUDPSocket,
} from "./routers/udp-router";

export {
  type GRPCProvider,
  registerGRPCProvider,
  getGRPCProvider,
  hasGRPCProvider,
} from "./context/helpers/grpc-provider";

// ─── Types ────────────────────────────────────────────────

export type {
  EventHandler,
  EventMap,
  EventSource,
  EventMeta,
  EmitOptions,
  EmitResult,
  ListenerOptions,
  EventTraceEntry,
  EventTraceOptions,
  SSEOptions,
  SSEController,
  InternalEventPayloads,
  InternalEventMap,
  ErrorPayload,
  Plugin,
  LifecycleEvent,
  LifecycleStateName,
  ResponseKind,
  Request,
  SaveFileOptions,
  GRPCCallPayload,
} from "./types";
export { LifecycleState } from "./types";
