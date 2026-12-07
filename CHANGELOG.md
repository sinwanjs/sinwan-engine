# Changelog

All notable changes to **Sinwan Engine** are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/) and Sinwan Engine adheres to [Semantic Versioning](https://semver.org/).

## [4.0.0] — 2026-12-02 — Production fixes from the agent-docs review; agent docs

Fixes the 19 issues found while writing the agent docs. Some fixes change public behaviour, listed under **Breaking**; nothing is deprecated, broken API is removed.

### Breaking

- **Removed `ctx.continue()`, `ctx.switchingProtocols()`, `ctx.processing()`, `ctx.earlyHints()`** (and on `ctx.httpRespond`): a `Response` cannot carry a 1xx status, so they always failed (Bun's 500 page).
- **3xx redirect helpers take the target**: `movedPermanently(location)`, `found(location)`, `seeOther(location)`, `temporaryRedirect(location)`, `permanentRedirect(location)` set `Location` (like `ctx.redirect`). Before, they took a message and redirected nowhere.
- **`noContent()`, `resetContent()`, `notModified()` take no argument and send no body** (and no `Content-Type`). New `ctx.empty(status = 204)` does the same for any status.
- **Route params are URL-decoded**: `/users/john%20doe` gives `ctx.params.name === "john doe"`; a malformed escape stays raw. `_wildcard` stays raw. Remove your own `decodeURIComponent(ctx.params…)`.
- **Registering the same param/wildcard route twice throws** `Duplicate route` (like static paths). Before, the handlers were silently merged.
- **WebSocket routes are patterns** (`/rooms/:id`, `/live/*`), and registering the same path twice throws `Duplicate WebSocket route` (it silently replaced the route). `WSSData` gains `route` and `params`.
- **`listenUDP` listens on `127.0.0.1` by default** (it was `0.0.0.0`, every interface). Pass `hostname: "0.0.0.0"` to receive from other machines.
- **`internalAssets.securityTxt` is `string | false`, default `false`**: the default `Contact: mailto:security@example.com` placeholder is gone.
- **A block/passthrough pattern without `*` is an exact path** (`"/admin"` blocked `/administrator` too); `"*"` alone now matches every path.

### Fixed

- **A second `app.listen()` leaked the first server**, which kept serving after `app.stop()`. It now throws `Already listening` before starting anything.
- **`app.listen()` after `listenTCP`/`listenUDP`/`listenGRPC` failed** with `Cannot transition to "ready" from "ready"`; any order works. `listen()` without `Sinwan.create()` fails before starting a server.
- **A scoped `ctx.once(event)` could be used up by another request's event** and then never ran for its own request.
- **A throwing `request:end` listener failed the request** (Bun's 500 page, context not pooled); it is logged and reported to `error.onError`. A response Bun cannot build (e.g. an invalid status) answers `500 { error: "Internal Server Error" }` the same way.
- **`app.static()` answered `500 "No response was produced."` for a missing file**: it answers the router's 404, or falls through to a matching `all()` route (SPA fallback).
- **Production masked client-error messages**: errors with a 4xx `statusCode` (including the engine's own 413/400/415 body errors) keep their message; other errors are still masked.
- **`redirectWith` data never expired**: entries live for `ttlMs` (new option, default 5 minutes), expired ones are dropped on every write, and the store keeps at most 10,000.
- **`internalAssets.passthrough` paths answered 500**: they are exempt from assets and block patterns and routed normally.
- **`app.internalAssets.register()` did nothing without the `internalAssets` option**; it works now (and no default asset is served without the option).
- **`EventBus.hasListeners()` stayed `true`** after a `once` listener fired or a signal removed the last listener.
- **`ctx.skip()` after the chain halted raised an error** reported to `onError`; it is a `console.warn` outside production, as documented.
- `LifecycleManager.can("shutdown")` is `true` in `init` (as `shutdown()` allows).
- Docs: `idleTimeout` is in seconds (0–255); the `install()` example used a bus `init` event that never fires; `use()` mentioned a non-existent `Sinwan.add`; the lifecycle claimed SIGTERM handling (there is none: call `app.stop()` from your handler); the missing-gRPC-provider error names `app.register(sinwanGRPC)`.

### Added

- **`LifecycleState` is exported as a value**, and `is`/`can`/`assert` accept state names (`app.lifecycle.is("ready")`); new type `LifecycleStateName`.
- `ws.params` / `WSSData.params` (and `ctx.params` in `upgrade`) for WebSocket route params.
- `ctx.empty(status)`; `redirectWith(…, { ttlMs })`.
- `file:saved` in `InternalEventPayloads`.
- `app.listenTCP` overloads: `TCPSocketListener` (with `.port`) for host/port, `UnixSocketListener` with `unix`.
- **Agent docs** in `agents/` (shipped in the package): one `llms.<file>.txt` per source file plus a rules-first `agents/llms.txt`, every example run against the built package and type-checked. Each `dist/*.d.ts` names its doc in its first line. `bun run check:agents` (also in CI and `prepublishOnly`, which now also runs the tests) fails when a source file has no doc or a doc misses an export.

## [3.2.1] — 2026-10-31 — `app.request()` without a server

### Fixed

- **`ctx.clientIP` threw in `app.request()`** — without a `server` argument, `app.request()` handed the pipeline an empty object as the Bun server, so `ctx.clientIP` failed with `this.server?.requestIP is not a function` (a `500`) and `ctx.setTimeout()` likewise, although both are typed and documented to handle a missing server. `app.request()` now passes the server through unchanged: without one, `ctx.server` and `ctx.clientIP` are `undefined` and `ctx.setTimeout()` does nothing, as on any context without a server. Apps no longer need to guard these calls for in-process tests.

### Changed

- **WebSocket routes in `app.request()` without a server** — a request to a `app.ws()` path is no longer offered to the upgrade hook when no server is given (there is nothing to upgrade with; an accepted upgrade used to fail on the empty server object). It goes to HTTP routing instead. To test an upgrade hook in-process, pass a server (or a mock with `upgrade`) as the third argument.

## [3.2.0] — 2026-10-30 — Raw errors in `formatResponse`, consistent error events, production error masking

### Added

- **`formatResponse` receives the raw error and can set the status** — `ErrorResponseFormatter` is now `(payload, ctx, error) => { body, type?, status? }`. Apps can map their own error types (validation errors, domain errors) to a status and body in one place, even in production where `payload.message` is masked. `status` overrides `payload.statusCode` (default `500`) for JSON and HTML responses. Existing two-argument formatters keep working unchanged.

### Fixed

- **`request:error` and `error` events were skipped for errors caught inside the router** — once a route's handler chain went async (an `async` handler, or async middleware such as `cors()`), or a handler called `ctx.fail()`, the router passed the error straight to the `ErrorHandler` without emitting the events. Whether a listener ran therefore depended on whether an earlier middleware happened to be async. `Runtime` now routes those errors through the same path as errors that escape the router, so both events fire exactly once per error, before the `ErrorHandler` responds.

### Security

- **Production error masking was compiled out of `dist/`** — `Bun.build` inlines `process.env.NODE_ENV` (as `"development"`) by default, so the published bundle (3.1.0 and earlier) never treated a process as production: error responses carried the raw `error.message` and the stack trace even with `NODE_ENV=production`. The build now keeps `process.env.NODE_ENV` a runtime read (`define` in `build.ts`) and fails if the bundle stops reading it. With `NODE_ENV=production`, unexpected errors respond `{ "error": "Internal Server Error" }` again, without a stack. Upgrade if you run sinwan-engine in production.

## [3.1.0] — 2026-10-29 — App-level middleware on unmatched requests

### Fixed

- **`app.use(cors())` never handled preflight requests** — app-level middleware was only run as part of a matched route's chain, so an `OPTIONS` preflight to a route without an `OPTIONS` handler got `405` (and an unknown path `404`) before `cors()` ever ran, with no CORS headers. Browsers then reported a CORS error instead of the real status. `HTTPRouter.handle()` now runs the router's app-level middleware before its 404/405 fallback: if middleware responds (e.g. `cors()` short-circuiting a preflight with `204`) that response is sent, otherwise the 404/405 (including the `Allow` header) is sent as before, carrying any headers the middleware set. The `app.options("*", cors.preflight(...))` workaround is no longer needed but still works.

### Changed

- **Unmatched requests now run app-level middleware** — every `app.use()` / root `router.use()` handler runs for 404/405 requests, including middleware registered after the last route. Middleware that responds to every request (auth guards, rate limiters) now answers unknown paths too, for example a `401` instead of a `404`. Middleware registered inside HTTP modules, `group()` or mounted routers still runs only for its own matched routes. Apps with no app-level middleware are unaffected.

## [3.0.3] — 2026-10-28 — Optional TypeScript peer

### Fixed

- **`typescript` peer dependency** — it was a required `^6.0.3`, so apps on TypeScript 7 (such as the `create-sinwan` `bun-sinwan-engine` template) failed `npm install` with `ERESOLVE`, and JavaScript apps installed TypeScript for nothing. sinwan-engine never loads TypeScript at runtime; the peer is now optional and accepts `>=5.0.0 <8.0.0`.

## [3.0.2] — 2026-10-28 — WebSocket error handler argument order

### Fixed

- **WebSocket `error` handler argument order** — the Bun `websocket.error` handler built by `WSRouter` declared `(ws, error)`, but Bun calls it as `(error, ws)`. On Bun 1.4.x a throwing WS hook would make the handler read `ws.data.path` off the `Error` instead of dispatching `ws:error`. It now follows Bun's `(error, ws)` contract, which also fixes the `tsc` build against `@types/bun` 1.4.4. The public `WSErrorHook` signature `(ws, error)` is unchanged.

## [3.0.1] — 2026-09-06 — Module description field fix

### Fixed

- **Module `name` vs `description` separation** — all module factories (`createHttpModule`, `createWSModule`, `createTCPModule`, `createUDPModule`, `createGRPCModule`) were using `config.description` as the module `name` when provided. Now `name` is always the generated identifier (e.g. `http:/api`, `ws:/chat`, `tcp:my-tcp`) and `description` is stored as a separate `description` field on the module.

### Added

- **`SinwanModule.description`** — the `SinwanModule` interface now includes an optional `description?: string` field, allowing modules to carry a human-readable description for debugging/logging without overwriting the module name.

## [3.0.0] — 2026-08-06 — Cookie Support, HttpRespond Helpers & Flexible Error Formatting

### Added

- **Cookie support** — `ctx.cookies` is now a Bun `CookieMap` parsed lazily from the `Cookie` header. Supports `get`, `set`, `delete`, iteration, and `toSetCookieHeaders()`. The response builder applies pending cookie mutations as `Set-Cookie` headers automatically.
- **`ctx.cookieHeaders()`** — returns accumulated `Set-Cookie` values from `ctx.cookies` mutations.
- **`buildResponse()` cookie handling** — appends `Set-Cookie` headers before finalizing the response.
- **`cookie:set` event** — new built-in event emitted during response finalization when cookie mutations are applied as `Set-Cookie` headers. Payload: `{ headers: string[] }`. Useful for logging, auditing, or tracing cookie changes. Emitted with `forceDelivery: true` so listeners fire even after the context is stopped.
- **`src/context/helpers/http-respond.ts`** — new `HttpRespondApi` bundling all HTTP status-code helpers (`ok`, `notFound`, `badRequest`, `continue`, …). Exposed as `ctx.httpRespond` and merged into `Context` so `ctx.ok()` still works.
- **`ErrorResponseFormatter` flexibility** — `body` is now `unknown` (return objects/arrays directly for JSON) and `type` is optional (defaults to the configured `responseType`).
- **Protocol-specific context classes** — the monolithic all-in-one `Context` class has been split into a protocol-rooted hierarchy:
  - `BaseContext` (`src/context/base-context.ts`) — shared state (status, headers, body, event bus, error handler, pool lifecycle, flow control, cookies, scoped listeners, disposal, event trace).
  - `HttpContext` (`src/context/http-context.ts`) — HTTP-specific methods (`json`, `text`, `html`, `redirect`, `stream`, `sse`, `file`, `buffer`, `parseBody`, `formData`, `saveFile`, `saveFiles`, status-code helpers via `httpRespond`).
  - `WsContext` (`src/context/ws-context.ts`) — WebSocket methods (`send`, `publish`, `subscribe`, `unsubscribe`, `close`, `ping`, `cork`, `pendingWebSockets`, `publishToTopic`).
  - `TcpContext` (`src/context/tcp-context.ts`) — TCP socket methods (`write`, `end`, `destroy`, `setTimeout`, `flush`).
  - `UdpContext` (`src/context/udp-context.ts`) — UDP socket methods (`send`, `close`, `address`).
  - `GrpcContext` (`src/context/grpc-context.ts`) — gRPC call methods (`sendMetadata`, `sendMessage`, `end`, `status`).
- **Per-protocol context pools** — `Runtime` now maintains separate pools (`httpPool`, `wsPool`, `tcpPool`, `udpPool`, `grpcPool`) for each protocol context. `acquireHttpContext()`, `acquireWsContext()`, `acquireTcpContext()`, `acquireUdpContext()`, `acquireGrpcContext()` return the appropriate typed context. `releaseContext()` routes each context back to its per-protocol pool.
- **`AnyContext` type** — simplified to `BaseContext` (the union with the legacy `Context` is no longer needed).

### Changed

- `ctx.cookies` is constructed from the `Cookie` header and cached per request instead of relying on `Request.prototype.cookies`.
- HTTP status helpers moved from inline `Context` methods to `HttpRespondApi`.
- **`Runtime.fetch()`** now uses `HttpContext` (acquired via `acquireHttpContext()`) for the HTTP request path instead of the legacy all-in-one `Context`.
- **`Runtime.acquireContext()`** now delegates to `acquireHttpContext()` and returns `HttpContext`.
- **`Runtime.releaseContext()`** accepts `BaseContext` and routes to the matching per-protocol pool (no more legacy pool fallback).
- **`src/context/index.ts`** barrel now exports the protocol-specific classes and their data types (`WSSData`, `TCPData`, `UDPData`, `GRPCData`) from their respective modules.
- **`src/index.ts`** public exports updated — `Context`/`ContextOptions`/`GRPCData`/`TCPData`/`WSSData`/`UDPData` are now sourced from the protocol-specific context modules instead of the deleted `context.ts`.

### Removed

- **`ctx.respondContinue()`** — replaced by `ctx.httpRespond.continue()` and `ctx.continue()`. With the helper clearly scoped under the response API, the `respondContinue` name is no longer needed.
- **`src/context/context.ts`** — the monolithic all-in-one `Context` class has been deleted. All functionality is now split across `BaseContext` and the protocol-specific context classes.
- **`src/context/helpers/socket-helper.ts`** — the `SocketHelper` mixin (WS/TCP/UDP delegation on a single class) has been deleted. Socket delegation now lives on the respective `WsContext`, `TcpContext`, and `UdpContext` classes.
- **Legacy `contextPool`** — the single all-in-one context pool on `Runtime` has been removed in favor of per-protocol pools.

## [2.0.0] — 2026-08-04 — Breaking API Cleanup & Control-Flow Fixes

### Breaking Changes

- **`Sinwan` methods no longer return `this`** — `use()`, `get()`, `post()`, `put()`, `patch()`, `delete()`, `options()`, `head()`, `query()`, `all()`, `ws()`, `tcp()`, `udp()`, `grpc()`, `static()`, `install()`, and `register()` now return `void`. This prevents the `.get().use()` footgun at the type level (TypeScript compile error). **Migration:** replace `app.get("/a", h1).get("/b", h2)` and `app.install(p).register(m)` with standalone statements.
- **`ctx.continue()` removed** — `continue()` was an HTTP `100 Continue` response helper, NOT flow control. The name was a trap for Express/Koa users. Calling `ctx.continue()` now **throws**. **Migration:** replace `ctx.continue()` with `ctx.respondContinue()`.
- **`ctx.skip()` after response throws** — calling `skip()` when the chain has already halted (`ctx.json()`, `ctx.stop()`, `ctx.respond()`) now **throws** instead of being silently ignored.
- **Duplicate route registration throws** — registering the same `method + path` twice now **throws** instead of silently concatenating handlers.

### Added

- **`ctx.skip(count)` overload** — `skip()` now accepts an optional `count` parameter to skip multiple handlers: `ctx.skip(2)` skips the next 2 handlers. Default is `1` (backward-compatible). Calling `skip()` multiple times overwrites the count (last call wins).
- **`ctx.skipCount` getter** — returns the number of handlers to skip.
- **`ctx.respondContinue()`** — replaces the removed `ctx.continue()`. Sets an HTTP `100 Continue` response.
- **JSDoc warning on `HTTPRouterFluent.use()`** — clarifies that `use()` applies to subsequent routes only (registration-order semantics), not to a preceding route.

## [1.2.1] — 2026-08-04 — HTTP `QUERY` Method Support

### Added

- **HTTP `QUERY` method** ([draft-ietf-httpbis-safe-method-w-body](https://datatracker.ietf.org/doc/draft-ietf-httpbis-safe-method-w-body/)) — a safe, idempotent HTTP method that, unlike `GET`, carries a request body, intended for complex queries that don't fit in the URL query string. `QUERY` is now a first-class specific method in the radix router.
- **`Sinwan.prototype.query()`** — registers a `QUERY` route handler, mirroring `get`/`post`/…​ and returning `this` for fluent chaining.
- **`HTTPRouter.prototype.query()`** — underlying router registrar for `QUERY`.
- **`HTTPRouterFluent.query()`** — fluent module router registrar for `QUERY` (`createHttpModule` routes callback).
- **`Allow` header on `405 Method Not Allowed`** — `405` responses now include an RFC 9110 §15.5.5 `Allow` header listing the methods that have a handler for the matched path. `HTTPRouter.resolve()`'s `method-not-allowed` variant now carries an `allowed: SpecificMethod[]` field.

### Changed

- **CORS default `methods`** — `cors()` now advertises `GET,HEAD,PUT,PATCH,POST,DELETE,QUERY` in preflight `Access-Control-Allow-Methods` responses (previously `GET,HEAD,PUT,PATCH,POST,DELETE`). Users with an explicit `methods` config are unaffected.

## [1.2.0] — 2026-08-03 — Built-in CORS Middleware

### Added

- **Built-in CORS middleware** — port of the express `cors` package adapted to Sinwan's `ctx`-only handler model. Supports static/dynamic options, static/dynamic/regex/array origins, credentials, allowed/exposed headers, max-age, preflight short-circuit, and proper `Vary` header de-duplication. Includes `cors.preflight()` helper for explicit OPTIONS routes. No external dependencies.
  - `src/middleware/cors.ts`: middleware + types + helpers
  - `src/index.ts`: export `cors`, `CorsOptions`, `CorsOptionsDelegate`, `OriginOption`, `OriginDelegate`, `StaticOrigin`
  - `__test__/middleware/cors.test.ts`: 32 tests, 100% line coverage
  - `README.md`: CORS usage section + options table + Features bullet

## [1.1.1] — 2026-08-03 — Middleware Registration-Order Semantics

### Changed

- **`HTTPRouter` middleware** — middleware registered via `use()` now only applies to routes registered **after** the call, matching the `Sinwan.use` JSDoc. Previously, all router-level middleware was prepended to every matched route at resolve time, regardless of registration order, so middleware registered after a route still ran for it.

### Fixed

- **Middleware registration order** — `HTTPRouter.handle()` no longer re-concatenates `middlewares` + `match.handlers` per request. Each route now bakes the middleware snapshot into its handler chain once at `add()` time. This also corrects the mismatch between the `Sinwan.use` JSDoc ("applied to all routes registered after the call") and the actual order-independent behavior.
- **`HTTPRouter.mount()`** — no longer double-prepends child-router middleware. Child middleware travels with the child route's `handlers` (baked at child registration), and the parent's middleware is baked at mount time, yielding `parent mw → child mw → handlers`.

### Optimized

- **Per-request allocation** — `handle()` no longer allocates a new `[...middlewares, ...match.handlers]` array on every request (and again in the ALL-fallback branch). The chain is built once at startup, eliminating per-request array allocation and reducing GC pressure under load.

## [1.1.0] — 2026-08-03 — Architecture Cleanup & Async Refactor

### Removed

- **`step-engine.ts`** and its test file — eliminated the entire step-engine module and all references. The runtime now drives the middleware chain directly without the `StepEngine` abstraction layer.
- **`never`-typed overload stubs** for `beforeGRPC` — removed the `beforeGRPC(event: never, handler: never)` placeholder overload. The method now has a single concrete signature.

### Changed

- **`listenTCP`** and **`listenUDP`** — refactored from `.then()` chains to `async/await` for readability and error handling clarity.
- **`listenGRPC`** — refactored from `.then()` chains to `async/await`. The `never`-typed overload stub remains as a placeholder for the `sinwan-grpc` augmentation.
- **`package.json`** — moved `author`, `license`, `repository`, `bugs`, and `homepage` fields to the top of the file alongside `version` and `description` for better metadata visibility.

### Fixed

- **`middleware-patterns.ts`** example — removed invalid generic type argument `<{ durationMs: number }>` from `bus.on()` (the `E` type param is constrained to `string`, not payload shape) and completed the broken `as { durationMs: number }` cast on the payload.

## [1.0.5] — 2026-07-10 — Performance Optimizations

### Optimized

- **HTTPRouter.resolve()** — eliminated redundant URL parsing on every request. Changed signature from `resolve(method, url, start, end)` to `resolve(method, pathname)`. The router step now uses `ctx.pathname` (already parsed in `Context.setReq()`) instead of calling `getPathnameIndices()` + `url.slice()` per request. Removed dead functions `getPathnameIndices` and `segmentPathRaw`.
- **Context.setReq()** — consolidated URL parsing into a single-pass scan for `?` and `#` delimiters, with trailing-slash stripping to match route normalization. Previously, pathname parsing was split across `setReq` and `getPathnameIndices`.
- **Runtime.finalizeResponse()** — added fast-path for non-object bodies (`string`, `null`, `undefined`, `number`, `boolean`). Skips `instanceof ReadableStream`, `Symbol.asyncIterator`, and `_isSSE` checks when the body is not an object, reducing overhead on the most common response path.

### Benchmark Impact

- Reduced per-request overhead by eliminating duplicate URL parsing and short-circuiting persistent-body checks for simple responses.

## [1.0.4] — 2026-07-10 - Production Ready

### Fixed

- Fixed JSDoc import path in `modules.ts` — `from "./src/modules"` → `from "sinwan-engine"`

## [1.0.3] — 2026-07-10 — Production Ready (unpublished)

### Fixed

- Fixed JSDoc example in `register()` — `new Sinwan()` → `await Sinwan.create()`

## [1.0.2] — 2026-07-10 — Production Ready (unpublished)

### Fixed

- Fixed JSDoc example in `Sinwan.create()` — `app.listen(3000)` → `await app.listen(3000)`

## [1.0.1] — 2026-07-10 — Production Ready (unpublished)

### Changed

- Removed unused `happy-dom` devDependency
- Excluded `bench.ts` from `tsconfig.json` (imports from `./dist`, not available in CI before build)
- Switched release workflow to OIDC trusted publishing (`npm publish --provenance`)

## [1.0.0] — 2026-07-08 — Production Ready (unpublished)

### Fixed

- Fixed `StepEngine.run(ctx, bus)` signature mismatch in `internal-assets.test.ts` — all mock runtime calls now pass `runtime.bus` as second argument (29 typecheck errors resolved)
- Fixed TypeScript type inference errors in `context.test.ts` — added explicit type parameters to generic `get<T>()`, `getOnce<T>()`, `getGlobal<V>()`, `getGlobalOnce<V>()`, `update<T>()`, `updateGlobal<V>()` calls (17 typecheck errors resolved)
- Fixed `listenGRPC` overload resolution in `sinwan.test.ts` — added `as never` casts to match externally visible overload signature (2 typecheck errors resolved)
- Fixed `eventTrace[0]` possibly-undefined access with non-null assertions
- Fixed `GRPCData` type annotation on gRPC test object (widened `kind: "unary"` to `string`)
- Fixed `let received` implicit `undefined` type in event emit tests — typed as `unknown`
- Fixed `callbackInfo` null narrowing in `listen` callback test — non-null assertion added
- Fixed `HTTPRouterFluent` test assertions — captured actual router from `app.mount` call args instead of using separate router variable
- Fixed `can()` method test in `lifecycle-manager.test.ts` to reflect actual allowed state transitions
- Fixed `SinwanOptions` test payload — removed invalid `port` property, used empty object `{}`

### Added — Tests

- **`modules.test.ts`** (33 tests) — comprehensive coverage for `createStep`, `createPlugin`, `createHttpModule`, `createWSModule`, `createTCPModule`, `createUDPModule`, `createGRPCModule`, `HTTPRouterFluent` chaining (get/post/put/patch/delete/options/head/all/use/group/mount/static), and `SinwanModule` interface conformance
- **`lifecycle-manager.test.ts`** (comprehensive) — event subscription methods (`on`, `off`, `once`), lifecycle state transitions (`init`, `ready`, `shutdown`, `destroy`), error cases, state query methods (`getState`, `is`), transition validation (`can`), state assertion (`assert`), event emission payloads, and multiple listeners
- **`error-handler-integration.test.ts`** (34 tests) — real-world integration tests using `Sinwan.request()` through the full runtime pipeline:
  - Synchronous and async error propagation with correct status codes
  - Stack trace integrity (function names, actual `Error.stack`, custom error subclasses)
  - Non-Error throws (string, error-like objects, null, undefined, numbers)
  - Event bus integration (`request:error`, `error` events, listener errors, `onError` hook)
  - HTML error responses with XSS escaping and custom formatters
  - Production safety (message masking, stack stripping, status code preservation)
  - Error after partial response (no override of existing response)
  - Multiple errors in sequence with context pool reuse (no state leakage)
  - Step error propagation (sync and async)

### Added — CI/CD

- **`.github/workflows/ci.yml`** — CI pipeline with 3 parallel jobs (typecheck, test + coverage, build) triggered on push/PR to `main` and `develop`. Includes concurrency cancellation, frozen lockfile, artifact uploads (coverage + dist)
- **`.github/workflows/release.yml`** — Release pipeline triggered on `v*` tags. Two-stage: verify (typecheck + test + build) then publish to npm + create GitHub Release with auto-generated notes. Supports pre-release detection from tag name

### Coverage

- All 20 source files at **100% line coverage**
- 1027 tests passing across 18 test files
- `tsc --noEmit` passes with zero errors

## [0.1.0] — 2026-07-06 — Open Source Release

Sinwan Engine 0.1.0 is the first public release. It provides a unified server runtime for HTTP, WebSocket, TCP, UDP, and gRPC — with a step-based middleware pipeline, a typed event bus, a deterministic lifecycle manager, context pooling, and a modular route factory system, all built on Bun.
