import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vitest";
import { toOutputFile, type BuildOutput } from "../index.ts";
import {
  NODE_BUNDLE_CONDITIONS,
  NODE_HEALTH_PATH,
  NODE_SERVE_ENTRY_FILE_NAME,
  type NodeServeEntryOptions,
  makeNodeServeEntrySource,
  pinNodeServeModule,
  writeNodeServeEntry,
  relativeClientDirExpression,
} from "../NodeServe.ts";

describe("NODE_BUNDLE_CONDITIONS", () => {
  it("is node-first and excludes workerd / aws-sdk", () => {
    expect(NODE_BUNDLE_CONDITIONS).toEqual(["node", "import", "module", "default"]);
    expect(NODE_BUNDLE_CONDITIONS).not.toContain("workerd");
  });
});

describe("relativeClientDirExpression", () => {
  it("emits an import.meta.url-relative file URL", () => {
    expect(
      relativeClientDirExpression("/project/dist/server/serve-node.mjs", "/project/dist/client"),
    ).toBe(`fileURLToPath(new URL("../client/", import.meta.url))`);
  });
});

/** Write `files` + a serve entry into a temp dir, start it, return its URL. */
const startServeEntry = (options: NodeServeEntryOptions, files: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "node-serve-" });
    for (const [name, content] of Object.entries(files)) {
      yield* fs.writeFileString(path.join(root, name), content);
    }
    const servePath = path.join(root, NODE_SERVE_ENTRY_FILE_NAME);
    yield* fs.writeFileString(servePath, makeNodeServeEntrySource({ ...options, printUrl: true }));
    const spawner = yield* ChildProcessSpawner;
    const node = yield* Effect.sync(() => process.execPath);
    const child = yield* spawner.spawn(
      ChildProcess.make(node, [servePath], {
        env: { PORT: "0", HOST: "127.0.0.1" },
        extendEnv: true,
        stderr: "inherit",
      }),
    );
    return Option.getOrThrow(
      yield* child.stdout.pipe(Stream.decodeText, Stream.splitLines, Stream.runHead),
    );
  });

const runScoped = <A, E>(effect: Effect.Effect<A, E, any>) =>
  Effect.runPromise(
    Effect.scoped(effect).pipe(Effect.provide(NodeServices.layer)) as Effect.Effect<A, E>,
  );

describe("makeNodeServeEntrySource", () => {
  it("leaves /health to the app's handler and answers /__alchemy/health itself", () =>
    runScoped(
      Effect.gen(function* () {
        const url = yield* startServeEntry(
          {
            handler: {
              kind: "fetch",
              imports: `import { handler } from "./handler.mjs";`,
              expr: "handler",
            },
          },
          {
            "handler.mjs": `export const handler = (request) =>
  new URL(request.url).pathname === "/health"
    ? new Response("database down", { status: 503 })
    : new Response("app", { status: 200 });`,
          },
        );
        const health = yield* Effect.tryPromise(() => fetch(`${url}/health`));
        expect(health.status).toBe(503);
        expect(yield* Effect.tryPromise(() => health.text())).toBe("database down");
        const probe = yield* Effect.tryPromise(() => fetch(`${url}${NODE_HEALTH_PATH}`));
        expect(probe.status).toBe(200);
        expect(yield* Effect.tryPromise(() => probe.text())).toBe("ok");
      }),
    ));

  it("answers /health and /__alchemy/health for assets-only sites", () =>
    runScoped(
      Effect.gen(function* () {
        const url = yield* startServeEntry({
          clientDirExpression: `fileURLToPath(new URL("./", import.meta.url))`,
        });
        for (const pathname of ["/health", NODE_HEALTH_PATH]) {
          const response = yield* Effect.tryPromise(() => fetch(`${url}${pathname}`));
          expect(response.status).toBe(200);
          expect(yield* Effect.tryPromise(() => response.text())).toBe("ok");
        }
      }),
    ));

  it("listens on PORT, answers the health path, serves static files, then the fetch handler", () => {
    const source = makeNodeServeEntrySource({
      clientDirExpression: `fileURLToPath(new URL("../client/", import.meta.url))`,
      handler: {
        kind: "fetch",
        imports: `import { handler } from "./index.mjs";`,
        expr: "handler",
      },
    });
    expect(source).toContain(NODE_HEALTH_PATH);
    expect(source).not.toContain('"/health"');
    expect(source).toContain("process.env.PORT");
    expect(source).toContain("http.createServer(async (req, res) => {");
    expect(source).toContain("server.listen");
    expect(source).toContain("lookupStatic");
    expect(source).toContain('const cacheControlFor = () => "no-cache";');
    expect(source).not.toContain("max-age=31536000");
    expect(source).toContain(`import { handler } from "./index.mjs";`);
    expect(source).not.toContain("aws-lambda");
    expect(source).not.toContain("cloudflare:");
    expect(source).not.toContain("streamifyResponse");
  });

  it("falls back to index.html for SPA not-found handling", () => {
    const source = makeNodeServeEntrySource({
      clientDirExpression: `" /assets "`,
      handler: {
        kind: "fetch",
        imports: "",
        expr: "handler",
      },
      notFoundHandling: "spa",
    });
    expect(source).toContain('lookupStatic("/index.html")');
  });

  it("serves 404.html with status 404", () => {
    const source = makeNodeServeEntrySource({
      clientDirExpression: `" /assets "`,
      handler: {
        kind: "fetch",
        imports: "",
        expr: "handler",
      },
      notFoundHandling: "404-page",
    });
    expect(source).toContain('lookupStatic("/404.html")');
    expect(source).toContain("sendFile(res, notFound, 404)");
  });

  it("looks up about.html for drop-trailing-slash", () => {
    const source = makeNodeServeEntrySource({
      clientDirExpression: `" /assets "`,
      handler: {
        kind: "fetch",
        imports: "",
        expr: "handler",
      },
      htmlHandling: "drop-trailing-slash",
    });
    expect(source).toContain('base + ".html"');
  });

  it("awaits a Node (req, res) listener from an async createServer callback", () => {
    const source = makeNodeServeEntrySource({
      clientDirExpression: `" /assets "`,
      handler: {
        kind: "node",
        imports: `import { handler } from "./index.mjs";`,
        expr: "handler",
      },
    });
    expect(source).toContain("http.createServer(async (req, res) => {");
    expect(source).toContain("endedGet(req)");
    expect(source).toContain('delete headers["content-length"]');
    expect(source).toContain("new http.IncomingMessage(req.socket)");
    expect(source).toContain("fake.push(null)");
    expect(source).not.toContain("void (async () => {");
    expect(source).not.toContain("fetchFromNode");
    expect(source).not.toContain("PassThrough");
  });

  it("omits a handler for assets-only sites and 404s after static lookup", () => {
    const source = makeNodeServeEntrySource({
      clientDirExpression: `fileURLToPath(new URL("./", import.meta.url))`,
      notFoundHandling: "spa",
    });
    expect(source).toContain(NODE_HEALTH_PATH);
    expect(source).toContain('"/health"');
    expect(source).toContain("lookupStatic");
    expect(source).toContain('lookupStatic("/index.html")');
    expect(source).toContain('res.end("Not Found")');
    expect(source).not.toContain("toRequest");
    expect(source).not.toContain("endedGet");
    expect(source).not.toContain('from "node:stream"');
    expect(source).toContain("const isRoot = false");
  });

  it("does not map GET / onto public/index.html (SSR home stays on the handler)", () => {
    const source = makeNodeServeEntrySource({
      clientDirExpression: `fileURLToPath(new URL("../client/", import.meta.url))`,
      handler: {
        kind: "node",
        imports: `import { handler } from "./index.mjs";`,
        expr: "handler",
      },
    });
    expect(source).toContain('const isRoot = (urlPath === "/" || urlPath === "")');
    expect(source).toContain("existingFile(base, !isRoot)");
  });

  it("sends every Set-Cookie header of a fetch handler's response", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "node-serve-" });
          yield* fs.writeFileString(
            path.join(root, "handler.mjs"),
            `export const handler = () => {
  const headers = new Headers({ location: "/" });
  headers.append("set-cookie", "session=abc; Path=/");
  headers.append("set-cookie", "state=; Max-Age=0; Path=/callback");
  return new Response(null, { status: 302, headers });
};`,
          );
          const servePath = path.join(root, NODE_SERVE_ENTRY_FILE_NAME);
          yield* fs.writeFileString(
            servePath,
            makeNodeServeEntrySource({
              handler: {
                kind: "fetch",
                imports: `import { handler } from "./handler.mjs";`,
                expr: "handler",
              },
              printUrl: true,
            }),
          );
          const spawner = yield* ChildProcessSpawner;
          const node = yield* Effect.sync(() => process.execPath);
          const child = yield* spawner.spawn(
            ChildProcess.make(node, [servePath], {
              env: { PORT: "0", HOST: "127.0.0.1" },
              extendEnv: true,
              stderr: "inherit",
            }),
          );
          const url = Option.getOrThrow(
            yield* child.stdout.pipe(Stream.decodeText, Stream.splitLines, Stream.runHead),
          );
          const response = yield* Effect.tryPromise(() =>
            fetch(`${url}/callback`, { redirect: "manual" }),
          );
          expect(response.headers.getSetCookie()).toEqual([
            "session=abc; Path=/",
            "state=; Max-Age=0; Path=/callback",
          ]);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    ));

  it("caches nothing forever when hashed assets share the client root", () => {
    for (const immutableDirectory of ["", ".", "/", "../outside", "C:\\outside"]) {
      const source = makeNodeServeEntrySource({
        clientDirExpression: `"/srv/client/"`,
        immutableDirectory,
      });
      expect(source).toContain('const cacheControlFor = () => "no-cache";');
      expect(source).not.toContain("max-age=31536000");
    }
  });

  it("caches only the content-hashed assets directory forever", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "node-serve-" });
          yield* fs.makeDirectory(path.join(root, "assets"));
          yield* fs.writeFileString(path.join(root, "index.html"), "<html></html>");
          yield* fs.writeFileString(path.join(root, "sw.js"), "self.version = 1;");
          yield* fs.writeFileString(path.join(root, "assets", "index-DjElJsl_.js"), "1;");
          yield* fs.writeFileString(path.join(root, "assets", "page.html"), "<html></html>");
          const servePath = path.join(root, NODE_SERVE_ENTRY_FILE_NAME);
          yield* fs.writeFileString(
            servePath,
            makeNodeServeEntrySource({
              clientDirExpression: `fileURLToPath(new URL("./", import.meta.url))`,
              notFoundHandling: "spa",
              immutableDirectory: "assets",
              printUrl: true,
            }),
          );
          const spawner = yield* ChildProcessSpawner;
          const node = yield* Effect.sync(() => process.execPath);
          const child = yield* spawner.spawn(
            ChildProcess.make(node, [servePath], {
              env: { PORT: "0", HOST: "127.0.0.1" },
              extendEnv: true,
              stderr: "inherit",
            }),
          );
          const url = Option.getOrThrow(
            yield* child.stdout.pipe(Stream.decodeText, Stream.splitLines, Stream.runHead),
          );
          const cacheControl = (pathname: string) =>
            Effect.tryPromise(() => fetch(`${url}${pathname}`)).pipe(
              Effect.map((response) => response.headers.get("cache-control")),
            );
          expect(yield* cacheControl("/assets/index-DjElJsl_.js")).toBe(
            "public, max-age=31536000, immutable",
          );
          expect(yield* cacheControl("/sw.js")).toBe("no-cache");
          expect(yield* cacheControl("/assets/page.html")).toBe("no-cache");
          expect(yield* cacheControl("/")).toBe("no-cache");
          // A missing hashed file falls back to the SPA shell, never cached.
          expect(yield* cacheControl("/assets/missing-AAAAAAAA.js")).toBe("no-cache");
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    ));
});

describe("writeNodeServeEntry", () => {
  it("takes the immutable directory from the build output", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "node-serve-" });
          const servePath = path.join(root, NODE_SERVE_ENTRY_FILE_NAME);
          const output = yield* writeNodeServeEntry({
            output: {
              clientDirectory: root,
              immutableDirectory: "static",
              serverModules: undefined,
              externalWorkspaces: new Set(),
            },
            servePath,
            serveModuleName: NODE_SERVE_ENTRY_FILE_NAME,
            clientDirExpression: `fileURLToPath(new URL("./", import.meta.url))`,
          });
          expect(output.nodeServe?.immutableDirectory).toBe("static");
          expect(yield* fs.readFileString(servePath)).toContain(
            'path.resolve(CLIENT_DIR, "static")',
          );
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    ));
});

describe("pinNodeServeModule", () => {
  it("places the serve entry first", async () => {
    const serve = await Effect.runPromise(
      toOutputFile(`server/${NODE_SERVE_ENTRY_FILE_NAME}`, "serve"),
    );
    const other = await Effect.runPromise(toOutputFile("server/index.mjs", "index"));
    const output: BuildOutput = {
      clientDirectory: "/dist/client",
      serverModules: [other],
      externalWorkspaces: new Set(),
    };
    const pinned = pinNodeServeModule(output, serve);
    expect(pinned.serverModules?.map((module_) => module_.name)).toEqual([
      `server/${NODE_SERVE_ENTRY_FILE_NAME}`,
      "server/index.mjs",
    ]);
  });
});
