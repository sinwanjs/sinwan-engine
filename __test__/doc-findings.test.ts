/**
 * Regressions for the issues found while writing the agent docs
 * (sinwan-agent/sinwan-engine/engine-doc-findings.md), one block per finding.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EventBus,
  HttpContext,
  ErrorHandler,
  InternalAssets,
  LifecycleState,
  Sinwan,
  registerGRPCProvider,
  getGRPCProvider,
  type InternalEventPayloads,
} from "../src/index";
import { resetGRPCProvider } from "../src/context/helpers/grpc-provider";

const originalEnv = process.env.NODE_ENV;
afterEach(() => {
  process.env.NODE_ENV = originalEnv;
});

async function body(res: Response | Promise<Response>): Promise<string> {
  return (await res).text();
}

describe("1. a second listen() does not leak a server", () => {
  test("throws before starting a server; stop() stops the only one", async () => {
    const app = await Sinwan.create();
    app.get("/", (ctx) => ctx.text("hi"));
    const first = await app.listen(0);
    const port = first.port;
    await expect(app.listen(0)).rejects.toThrow("Already listening");
    await app.stop(true);
    const after = await fetch(`http://localhost:${port}/`).then(
      () => "served",
      () => "refused",
    );
    expect(after).toBe("refused");
  });

  test("listen() without Sinwan.create() fails before starting a server", async () => {
    const app = new Sinwan();
    const serve = spyOn(Bun, "serve");
    await expect(app.listen(0)).rejects.toThrow('Call "await Sinwan.create()"');
    expect(serve).not.toHaveBeenCalled();
    serve.mockRestore();
  });
});

describe("2. HTTP listen() after another listener", () => {
  test("listenTCP then listen both work; ready fires once", async () => {
    const app = await Sinwan.create();
    const ready: string[] = [];
    app.lifecycle.on("ready", ({ protocol }) => {
      ready.push(String(protocol));
    });
    app.tcp("echo", { data: (tcp, data) => void tcp.write(data) });
    app.get("/", (ctx) => ctx.text("http"));
    await app.listenTCP("echo", { port: 0 });
    const server = await app.listen(0);
    expect(await body(fetch(`http://localhost:${server.port}/`))).toBe("http");
    expect(ready).toEqual(["tcp"]);
    await app.stop(true);
  });
});

describe("3. LifecycleState is a value; is/can/assert take names", () => {
  test("enum value and string names", async () => {
    const app = await Sinwan.create();
    expect(app.lifecycle.is(LifecycleState.INIT)).toBe(true);
    expect(app.lifecycle.is("init")).toBe(true);
    expect(app.lifecycle.can("shutdown")).toBe(true);
    expect(() => app.lifecycle.assert("init", "ready")).not.toThrow();
  });
});

describe("4. scoped ctx.once() belongs to its own request", () => {
  test("another request's event does not use it up", async () => {
    const app = await Sinwan.create();
    const seen: string[] = [];
    app.get("/slow", async (ctx) => {
      ctx.once("response:set", () => {
        seen.push("slow");
      });
      await Bun.sleep(20);
      ctx.text("slow");
    });
    app.get("/fast", (ctx) => ctx.text("fast"));
    const slow = app.request("/slow");
    await Bun.sleep(5);
    await app.request("/fast");
    await slow;
    expect(seen).toEqual(["slow"]);
    expect(app.bus.listenerCount("response:set")).toBe(0);
  });
});

describe("5. finalizeResponse survives listener and builder errors", () => {
  test("a throwing request:end listener does not change the response", async () => {
    const app = await Sinwan.create();
    const logged = spyOn(console, "error").mockImplementation(() => {});
    app.get("/", (ctx) => ctx.text("ok"));
    app.bus.on("request:end", () => {
      throw new Error("metrics down");
    });
    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  test("a response Bun cannot build becomes a 500", async () => {
    const app = await Sinwan.create();
    const logged = spyOn(console, "error").mockImplementation(() => {});
    app.get("/", (ctx) => ctx.json({ ok: true }, 99));
    const res = await app.request("/");
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Internal Server Error" });
    logged.mockRestore();
  });
});

describe("6. static files: a miss is a 404", () => {
  const dir = mkdtempSync(join(tmpdir(), "sinwan-static-"));
  writeFileSync(join(dir, "a.txt"), "hello");

  test("missing file → 404, present file → 200", async () => {
    const app = await Sinwan.create();
    app.static("/pub", dir);
    expect((await app.request("/pub/a.txt")).status).toBe(200);
    const miss = await app.request("/pub/missing.txt");
    expect(miss.status).toBe(404);
    expect(await miss.json()).toEqual({ error: "Not Found", path: "/pub/missing.txt" });
  });

  test("an all() fallback still answers misses", async () => {
    const app = await Sinwan.create();
    app.static("/", dir);
    app.all("/*", (ctx) => ctx.text("spa"));
    expect(await body(app.request("/a.txt"))).toBe("hello");
    expect(await body(app.request("/some/page"))).toBe("spa");
  });
});

describe("7. route params are URL-decoded", () => {
  test("decoded; malformed escapes stay raw", async () => {
    const app = await Sinwan.create();
    app.get("/users/:name", (ctx) => ctx.text(ctx.params.name ?? ""));
    expect(await body(app.request("/users/john%20doe"))).toBe("john doe");
    expect(await body(app.request("/users/caf%C3%A9"))).toBe("café");
    expect(await body(app.request("/users/bad%E0%A4"))).toBe("bad%E0%A4");
  });
});

describe("8. duplicate param and wildcard routes throw", () => {
  test("param", async () => {
    const app = await Sinwan.create();
    app.get("/dup/:id", (ctx) => ctx.text("a"));
    expect(() => app.get("/dup/:id", (ctx) => ctx.text("b"))).toThrow("Duplicate route");
  });

  test("wildcard and all", async () => {
    const app = await Sinwan.create();
    app.get("/files/*", (ctx) => ctx.text("a"));
    expect(() => app.get("/files/*", (ctx) => ctx.text("b"))).toThrow("Duplicate route");
    app.all("/x/:id", (ctx) => ctx.text("a"));
    expect(() => app.all("/x/:id", (ctx) => ctx.text("b"))).toThrow("Duplicate route");
  });

  test("other methods on the same path are fine", async () => {
    const app = await Sinwan.create();
    app.get("/u/:id", (ctx) => ctx.text("get"));
    app.post("/u/:id", (ctx) => ctx.text("post"));
    expect(await body(app.request("/u/1", { method: "POST" }))).toBe("post");
  });
});

describe("9. status helpers", () => {
  test("1xx helpers are gone", async () => {
    const ctx = new HttpContext({ errorHandler: new ErrorHandler() });
    for (const name of ["continue", "switchingProtocols", "processing", "earlyHints"]) {
      expect(name in ctx).toBe(false);
      expect(name in ctx.httpRespond).toBe(false);
    }
  });

  test("3xx redirects set Location", async () => {
    const app = await Sinwan.create();
    app.get("/old", (ctx) => ctx.movedPermanently("/new"));
    app.get("/tmp", (ctx) => ctx.temporaryRedirect("https://example.com/x"));
    const moved = await app.request("/old");
    expect(moved.status).toBe(301);
    expect(moved.headers.get("location")).toBe("http://localhost/new");
    const tmp = await app.request("/tmp");
    expect(tmp.status).toBe(307);
    expect(tmp.headers.get("location")).toBe("https://example.com/x");
  });

  test("204/205/304 have no body", async () => {
    const app = await Sinwan.create();
    const kinds: string[] = [];
    app.bus.on("response:set", (_ctx, payload) => {
      kinds.push(`${payload.statusCode}`);
    });
    app.get("/nc", (ctx) => ctx.noContent());
    app.get("/rc", (ctx) => ctx.resetContent());
    app.get("/nm", (ctx) => ctx.notModified());
    for (const [path, status] of [["/nc", 204], ["/rc", 205], ["/nm", 304]] as const) {
      const res = await app.request(path);
      expect(res.status).toBe(status);
      expect(await res.text()).toBe("");
      expect(res.headers.get("content-type")).toBeNull();
    }
    expect(kinds).toEqual(["204", "205", "304"]);
  });
});

describe("10. production keeps client-error messages", () => {
  test("4xx messages kept, 5xx masked", async () => {
    const app = await Sinwan.create();
    app.get("/todo", () => {
      throw Object.assign(new Error("Todo not found"), { statusCode: 404 });
    });
    app.get("/crash", () => {
      throw new Error("db password");
    });
    app.post("/big", async (ctx) => {
      ctx.maxBodySize = 4;
      await ctx.parseBody();
      ctx.text("ok");
    });
    process.env.NODE_ENV = "production";
    const todo = await app.request("/todo");
    expect([todo.status, await todo.json()]).toEqual([404, { error: "Todo not found" }]);
    const crash = await app.request("/crash");
    expect([crash.status, await crash.json()]).toEqual([500, { error: "Internal Server Error" }]);
    const big = await app.request("/big", { method: "POST", body: "123456789", headers: { "content-type": "text/plain" } });
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ error: "Payload too large (limit: 4 bytes)" });
  });
});

describe("11. redirectWith data expires", () => {
  test("expired data is gone and dropped from global state", async () => {
    const app = await Sinwan.create();
    const read: unknown[] = [];
    app.get("/go", (ctx) => ctx.redirectWith("/done", { n: 1 }, { ttlMs: 1 }));
    app.get("/done", (ctx) => {
      read.push(ctx.redirectData());
      ctx.text("ok");
    });
    const res = await app.request("/go");
    const location = res.headers.get("location") ?? "";
    await Bun.sleep(5);
    await app.request(new URL(location).pathname + new URL(location).search);
    expect(read).toEqual([undefined]);
  });

  test("fresh data is read once", async () => {
    const app = await Sinwan.create();
    const read: unknown[] = [];
    app.get("/go", (ctx) => ctx.redirectWith("/done", { n: 2 }));
    app.get("/done", (ctx) => {
      read.push(ctx.redirectData());
      ctx.text("ok");
    });
    const location = new URL((await app.request("/go")).headers.get("location") ?? "");
    await app.request(location.pathname + location.search);
    await app.request(location.pathname + location.search);
    expect(read).toEqual([{ n: 2 }, undefined]);
  });
});

describe("12–15. internal assets", () => {
  test("12. passthrough paths reach the router and skip block patterns", async () => {
    const app = await Sinwan.create({
      internalAssets: { passthrough: ["/.well-known/acme/*"], blockPatterns: ["/.well-known/*"] },
    });
    app.get("/.well-known/acme/:token", (ctx) => ctx.text(`token ${ctx.params.token}`));
    expect(await body(app.request("/.well-known/acme/abc"))).toBe("token abc");
    expect((await app.request("/.well-known/other")).status).toBe(404);
  });

  test("13. a pattern without * matches exactly", async () => {
    const app = await Sinwan.create({ internalAssets: { blockPatterns: ["/admin"] } });
    app.get("/administrator", (ctx) => ctx.text("page"));
    app.get("/admin", (ctx) => ctx.text("admin"));
    expect(await body(app.request("/administrator"))).toBe("page");
    expect((await app.request("/admin")).status).toBe(404);
  });

  test("14. register() works without the option, no defaults served", async () => {
    const app = await Sinwan.create();
    app.internalAssets.register("/hello.txt", (ctx) => ctx.text("asset"));
    expect(await body(app.request("/hello.txt"))).toBe("asset");
    expect((await app.request("/robots.txt")).status).toBe(404);
  });

  test("15. security.txt is off by default", () => {
    expect(new InternalAssets().has("/.well-known/security.txt")).toBe(false);
    expect(new InternalAssets({ securityTxt: "Contact: mailto:a@b.c\n" }).has("/.well-known/security.txt")).toBe(true);
  });
});

describe("16. hasListeners() after once and abort", () => {
  test("false once the last listener is gone", () => {
    const bus = new EventBus();
    const ctx = new HttpContext({ bus, errorHandler: new ErrorHandler() });
    bus.once("x:y", () => {});
    expect(bus.hasListeners("x:y")).toBe(true);
    bus.emitSync("x:y", ctx);
    expect(bus.hasListeners("x:y")).toBe(false);
    const controller = new AbortController();
    bus.on("a:b", () => {}, { signal: controller.signal });
    expect(bus.hasListeners("a:b")).toBe(true);
    controller.abort();
    expect(bus.hasListeners("a:b")).toBe(false);
  });

  test("still tracked after removeAllListeners()", () => {
    const bus = new EventBus();
    const ctx = new HttpContext({ bus, errorHandler: new ErrorHandler() });
    bus.removeAllListeners();
    bus.once("x:y", () => {});
    expect(bus.hasListeners("x:y")).toBe(true);
    bus.emitSync("x:y", ctx);
    expect(bus.hasListeners("x:y")).toBe(false);
  });
});

describe("17. WebSocket routes with params", () => {
  test("/rooms/:id upgrades and hooks see the params", async () => {
    const app = await Sinwan.create();
    const seen: string[] = [];
    app.ws("/rooms/:id", {
      upgrade(ctx) {
        seen.push(`upgrade ${ctx.params.id}`);
      },
      open(ws) {
        seen.push(`open ${ws.params.id} ${ws.path}`);
        ws.send("joined");
      },
    });
    const server = await app.listen(0);
    const socket = new WebSocket(`ws://localhost:${server.port}/rooms/a%20b`);
    const first = await new Promise<string>((resolve, reject) => {
      socket.onmessage = (event) => resolve(String(event.data));
      socket.onerror = () => reject(new Error("no upgrade"));
    });
    expect(first).toBe("joined");
    expect(seen).toEqual(["upgrade a b", "open a b /rooms/a%20b"]);
    socket.close();
    await app.stop(true);
  });

  test("duplicate WS paths throw", async () => {
    const app = await Sinwan.create();
    app.ws("/chat", {});
    expect(() => app.ws("/chat", {})).toThrow("Duplicate");
  });
});

describe("18. UDP listens on 127.0.0.1 by default", () => {
  test("default hostname", async () => {
    const app = await Sinwan.create();
    app.udp("u", {});
    const socket = await app.listenUDP("u", { port: 0 });
    expect(socket.address.address).toBe("127.0.0.1");
    await app.stop(true);
  });
});

describe("19. docs and types", () => {
  test("skip() after a response warns in development instead of reporting an error", async () => {
    const reported: unknown[] = [];
    const app = await Sinwan.create({ error: { onError: (error) => void reported.push(error) } });
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    app.get(
      "/",
      (ctx) => {
        ctx.text("done");
        ctx.skip();
      },
      () => {},
    );
    const res = await app.request("/");
    expect(await res.text()).toBe("done");
    expect(reported).toEqual([]);
    expect(warned).toHaveBeenCalledTimes(1);
    warned.mockRestore();
  });

  test("listenTCP returns a TCP listener with a port", async () => {
    const app = await Sinwan.create();
    app.tcp("t", {});
    const listener = await app.listenTCP("t", { port: 0 });
    const port: number = listener.port;
    expect(port).toBeGreaterThan(0);
    await app.stop(true);
  });

  test("file:saved is a typed event", () => {
    const payload: InternalEventPayloads["file:saved"] = { field: "f", dest: "/tmp/x", size: 1, name: "x", type: "text/plain" };
    expect(payload.size).toBe(1);
  });

  test("the missing-provider error names the sinwan-grpc API", () => {
    resetGRPCProvider();
    expect(() => getGRPCProvider()).toThrow("app.register(sinwanGRPC)");
    registerGRPCProvider({ registerService() {}, listen: async () => ({}), connect: () => ({}), stop: async () => {} });
    resetGRPCProvider();
  });
});

describe("11. redirectWith store bounds", () => {
  test("expired entries are swept on the next write; the store is capped", async () => {
    const app = await Sinwan.create();
    let store: Map<string, unknown> | undefined;
    app.get("/go/:ttl", (ctx) => {
      ctx.redirectWith("/done", { at: Date.now() }, { ttlMs: Number(ctx.params.ttl) });
      store = ctx.getGlobal<Map<string, unknown>>("sinwan:redirect-data");
    });
    await app.request("/go/1");
    await Bun.sleep(5);
    await app.request("/go/60000");
    expect(store?.size).toBe(1);
    for (let i = 0; i < 10_001; i++) store?.set(`id_fill${i}`, { data: i, expiresAt: Date.now() + 60_000 });
    await app.request("/go/60000");
    expect(store?.size).toBe(10_000);
    expect(store?.has("id_fill0")).toBe(false);
  });
});
