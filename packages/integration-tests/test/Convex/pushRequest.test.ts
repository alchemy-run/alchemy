import {
  buildPushRequest,
  type PushRequest,
} from "@alchemy.run/convex/internal/bundle/pushRequest";
import { resolveConvexPackage } from "@alchemy.run/convex/internal/bundle/toolchain";
import { pushCode } from "@alchemy.run/convex/internal/push";
import { expect, layer } from "@alchemy.run/test";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { buildPushRequest as reference } from "./cli-reference/pushRequest.ts";
import { ADMIN_KEY, requestFromCli } from "./cli-reference/requestFromCli.ts";
import { addExternalPackage, PUSH_REQUEST_FIXTURE_DIR, scratchApp } from "./support.ts";

const unit = { tags: ["unit", "provider:convex", "local"] };
const local = { tags: ["provider:convex", "local"], timeout: 120_000 };

/** `undefined` for equal texts, or where they first differ. A whole request is too long to print. */
const firstDifference = (ours: string, theirs: string): string | undefined => {
  if (ours === theirs) return undefined;
  let offset = 0;
  while (ours.charAt(offset) === theirs.charAt(offset)) offset += 1;
  const around = (text: string) =>
    JSON.stringify(text.slice(Math.max(0, offset - 60), offset + 60));
  return `lengths ${ours.length} and ${theirs.length}, first difference at ${offset}: builder ${around(ours)}, CLI ${around(theirs)}`;
};

// Byte equality applies to the esbuild reference. Different bundlers can split
// shared chunks differently. Compare all public module paths and runtime choices.
const layout = ({ appDefinition, componentDefinitions, ...rest }: PushRequest) => {
  const entry = ({ path, environment }: { path: string; environment: string }) =>
    environment + " " + path;
  const entries = (list: PushRequest["appDefinition"]["changedModules"]) =>
    list
      .filter((m) => !m.path.startsWith("_deps/"))
      .map(entry)
      .sort();
  return {
    functions: rest.functions,
    dryRun: rest.dryRun,
    forCodegen: rest.forCodegen,
    nodeVersion: rest.nodeVersion,
    nodeDefaultMemoryMb: rest.nodeDefaultMemoryMb,
    nodeDependencies: rest.nodeDependencies,
    definition: entry(appDefinition.definition),
    schema: appDefinition.schema && entry(appDefinition.schema),
    udfServerVersion: appDefinition.udfServerVersion,
    dependencies: appDefinition.dependencies,
    modules: entries(appDefinition.changedModules),
    components: Object.fromEntries(
      componentDefinitions.map((c) => [
        c.definitionPath,
        {
          definition: entry(c.definition),
          dependencies: c.dependencies,
          schema: c.schema && entry(c.schema),
          modules: entries(c.functions),
          udfServerVersion: c.udfServerVersion,
        },
      ]),
    ),
  };
};
const build = Effect.fn(function* (appDir: string) {
  const request = yield* reference({ appDir });
  return { request, text: JSON.stringify({ adminKey: ADMIN_KEY, ...request }) };
});

layer(PlatformServices)("convex push request", (it) => {
  it.effect(
    "the test-only esbuild reference reproduces the CLI file byte for byte",
    () =>
      Effect.gen(function* () {
        const appDir = yield* scratchApp("push-request", PUSH_REQUEST_FIXTURE_DIR);
        yield* addExternalPackage(appDir);
        const fromCli = yield* requestFromCli(appDir);
        const { request, text } = yield* build(appDir);
        expect(firstDifference(text, fromCli)).toBeUndefined();

        // The fixture still has every kind of content, so the comparison above covers each rule.
        expect(request.nodeVersion).toBe("22");
        expect(request.nodeDependencies).toEqual([{ name: "is-number", version: "7.0.0" }]);
        expect(request.appDefinition.schema?.path).toBe("schema.js");
        expect(request.appDefinition.dependencies).toEqual(["counter"]);
        const modules = request.appDefinition.changedModules.map(
          (module) => `${module.environment} ${module.path}`,
        );
        const chunks = modules.filter((module) => module.startsWith("isolate _deps/"));
        expect(chunks.length).toBeGreaterThan(0);
        expect(
          modules
            .filter((module) => !chunks.includes(module))
            .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
        ).toEqual([
          "isolate auth.config.js",
          "isolate crons.js",
          "isolate http.js",
          "isolate notes.js",
          "isolate shared/text.js",
          "node nodeTools.js",
        ]);
        // The order of the components is esbuild's, so they are compared by path.
        expect(
          Object.fromEntries(
            request.componentDefinitions.map((component) => [
              component.definitionPath,
              {
                dependencies: component.dependencies,
                schema: component.schema?.path,
                functions: component.functions.map((module) => module.path),
              },
            ]),
          ),
        ).toEqual({
          counter: {
            dependencies: ["../components/ledger"],
            schema: "schema.js",
            functions: ["counts.js"],
          },
          "../components/ledger": {
            dependencies: [],
            schema: undefined,
            functions: ["entries.js"],
          },
        });
        // `bundler.includeSourcesContent` reaches the functions, but not the schema or the auth config.
        const withSources = (sourceMap: string | undefined) =>
          sourceMap?.includes('"sourcesContent"') ?? false;
        const sourceMapOf = (modulePath: string) =>
          request.appDefinition.changedModules.find((module) => module.path === modulePath)
            ?.sourceMap;
        expect(withSources(sourceMapOf("notes.js"))).toBe(true);
        expect(withSources(sourceMapOf("auth.config.js"))).toBe(false);
        expect(withSources(request.appDefinition.schema?.sourceMap)).toBe(false);
      }),
    local,
  );

  it.effect(
    "preserves the Rolldown output through start_push serialization and matches the CLI layout",
    () =>
      Effect.gen(function* () {
        const rootDir = yield* scratchApp("push-request-http", PUSH_REQUEST_FIXTURE_DIR);
        yield* addExternalPackage(rootDir);
        const fromCli = yield* requestFromCli(rootDir);
        const built = yield* buildPushRequest({ appDir: rootDir });
        expect(layout(built)).toEqual(layout(JSON.parse(fromCli)));
        let sent: string | undefined;
        const http = HttpClient.make((request) => {
          if (request.url.endsWith("/start_push") && request.body._tag === "Uint8Array") {
            sent = new TextDecoder().decode(request.body.body);
          }
          const response = Response.json(
            { code: "InvalidConfig", message: "stop here" },
            { status: 400 },
          );
          return Effect.succeed(HttpClientResponse.fromWeb(request, response));
        });
        yield* pushCode({
          rootDir,
          target: {
            kind: "selfHosted",
            url: "http://127.0.0.1:9",
            adminKey: Redacted.make(ADMIN_KEY),
          },
          secrets: [],
          skipLargeIndexesCheck: true,
          allowUnstagingSchema: true,
          undo: Effect.void,
        }).pipe(Effect.provideService(HttpClient.HttpClient, http), Effect.flip);
        // The SDK writes fields in schema order. Only the JSON key order may differ.
        expect(sent).toBeDefined();
        expect(JSON.parse(sent ?? "null")).toEqual(
          JSON.parse(JSON.stringify({ adminKey: ADMIN_KEY, ...built })),
        );
      }),
    local,
  );

  it.effect(
    "builds concurrent plain and component projects with the CLI entry layout",
    () =>
      Effect.gen(function* () {
        const plain = yield* scratchApp("push-request-plain");
        const components = yield* scratchApp("push-request-pair", PUSH_REQUEST_FIXTURE_DIR);
        const [plainFromCli, componentsFromCli] = [
          yield* requestFromCli(plain),
          yield* requestFromCli(components),
        ];
        // No build changes the working directory, so two can run in one process.
        const [plainBuilt, componentsBuilt] = yield* Effect.all([build(plain), build(components)], {
          concurrency: 2,
        });
        const [plainOutput, componentsOutput] = yield* Effect.all(
          [buildPushRequest({ appDir: plain }), buildPushRequest({ appDir: components })],
          { concurrency: 2 },
        );
        expect(layout(plainOutput)).toEqual(layout(plainBuilt.request));
        expect(layout(componentsOutput)).toEqual(layout(componentsBuilt.request));
        expect(firstDifference(plainBuilt.text, plainFromCli)).toBeUndefined();
        expect(firstDifference(componentsBuilt.text, componentsFromCli)).toBeUndefined();
        expect(plainBuilt.request.functions).toBe("convex/");
        expect(plainBuilt.request.componentDefinitions).toEqual([]);
        expect(plainBuilt.request.appDefinition.definition.path).toBe("convex.config.js");
        expect("nodeVersion" in plainBuilt.request).toBe(false);
      }),
    local,
  );

  it.effect(
    "fails before push on an unresolved package",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* scratchApp("push-request-unresolved");
        yield* fs.writeFileString(
          path.join(appDir, "convex/missing.ts"),
          'export { query } from "missing-convex-test-package";',
        );
        const error = yield* buildPushRequest({ appDir }).pipe(Effect.flip);
        expect(error._tag).toBe("BundleFailed");
        expect(error.message).toContain("missing-convex-test-package");
      }),
    local,
  );
  it.effect(
    "fails with GeneratedCodeMissing when a module imports a _generated file that is absent",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* scratchApp("push-request-generated");
        yield* fs.writeFileString(
          path.join(appDir, "convex/typed.ts"),
          `import { query } from "./_generated/server";\nexport const get = query({ args: {}, handler: async () => 1 });\n`,
        );
        const error = yield* buildPushRequest({ appDir }).pipe(Effect.flip);
        expect(error._tag).toBe("GeneratedCodeMissing");
        expect(error.message).toContain("convex codegen");
      }),
    local,
  );

  it.effect(
    "fails with BundleFailed on an unresolved import",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* scratchApp("push-request-broken");
        yield* fs.writeFileString(
          path.join(appDir, "convex/broken.ts"),
          `import "./does-not-exist";\nexport const a = 1;\n`,
        );
        const error = yield* buildPushRequest({ appDir }).pipe(Effect.flip);
        expect(error._tag).toBe("BundleFailed");
        expect(error.message).toContain("does-not-exist");
      }),
    local,
  );

  it.effect(
    "fails with InvalidConvexProject for two auth configs, and for a missing functions folder",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* scratchApp("push-request-invalid");
        yield* fs.writeFileString(path.join(appDir, "convex/auth.config.ts"), `export default {};`);
        yield* fs.writeFileString(path.join(appDir, "convex/auth.config.js"), `export default {};`);
        expect((yield* buildPushRequest({ appDir }).pipe(Effect.flip))._tag).toBe(
          "InvalidConvexProject",
        );
        yield* fs.writeFileString(path.join(appDir, "convex.json"), `{"functions":"absent/"}`);
        expect((yield* buildPushRequest({ appDir }).pipe(Effect.flip))._tag).toBe(
          "InvalidConvexProject",
        );
      }),
    local,
  );

  it.effect(
    "takes convex 1.x from 1.48.0, and refuses another version before it reads the app",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* fs.makeTempDirectoryScoped();
        const convexDir = path.join(appDir, "node_modules/convex");
        yield* fs.makeDirectory(convexDir, { recursive: true });
        const install = (version: string) =>
          fs.writeFileString(path.join(convexDir, "package.json"), JSON.stringify({ version }));
        for (const version of ["1.47.9", "2.0.0", "0.19.0"]) {
          yield* install(version);
          // The folder has no package.json and no functions folder: only the version check ran.
          expect(yield* buildPushRequest({ appDir }).pipe(Effect.flip)).toMatchObject({
            _tag: "UnsupportedConvexVersion",
            version,
          });
        }
        for (const version of ["1.48.0", "1.61.2"]) {
          yield* install(version);
          expect((yield* resolveConvexPackage(appDir)).version).toBe(version);
        }
      }),
    unit,
  );

  it.effect(
    "fails with ConvexPackageNotFound when convex is not installed",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const appDir = yield* fs.makeTempDirectoryScoped();
        expect((yield* resolveConvexPackage(appDir).pipe(Effect.flip))._tag).toBe(
          "ConvexPackageNotFound",
        );
      }),
    unit,
  );
});
