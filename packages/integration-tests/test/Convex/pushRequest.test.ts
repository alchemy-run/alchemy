import { buildPushRequest } from "@alchemy.run/convex/internal/bundle/pushRequest";
import { resolveConvexPackage } from "@alchemy.run/convex/internal/bundle/toolchain";
import { planEnvSync } from "@alchemy.run/convex/internal/env";
import { pushCode } from "@alchemy.run/convex/internal/push";
import provider from "@alchemy.run/convex/package.json" with { type: "json" };
import { expect, layer } from "@alchemy.run/test";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import cli from "convex/package.json" with { type: "json" };
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpResponse from "effect/http/HttpClientResponse";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { ADMIN_KEY, requestFromCli } from "./requestFromCli.ts";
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

const build = Effect.fn(function* (appDir: string) {
  const request = yield* buildPushRequest({ appDir });
  return { request, text: JSON.stringify({ adminKey: ADMIN_KEY, ...request }) };
});

layer(PlatformServices)("convex push request", (it) => {
  it.effect(
    "a malformed schema evaluation stops before startPush and undoes variable writes",
    () =>
      Effect.gen(function* () {
        const request = yield* buildPushRequest({ spec: { modules: [], auth: { providers: [] } } });
        const prediction = (index: object) => ({
          componentSchemaEvaluations: {
            "": { definitionPath: "", schemaValidation: true, tables: [], indexes: [index] },
          },
          newComponentDefinitions: [],
        });
        const noRoot = { componentSchemaEvaluations: {}, newComponentDefinitions: [] };
        for (const [body, skipLargeIndexesCheck] of [
          [{}, false],
          [noRoot, false],
          [noRoot, true],
          [
            prediction({ name: "messages.by_user", change: "dropped", needsBackfill: false }),
            false,
          ],
          [prediction({ name: "messages.by_user", change: "added", numDocs: 200000 }), false],
        ] as const) {
          const calls: string[] = [];
          const client = HttpClient.make((req, url) =>
            Effect.sync(() => {
              calls.push(url.pathname);
              const response =
                url.pathname === "/api/v1/list_environment_variables"
                  ? { environmentVariables: { MODE: "new" } }
                  : url.pathname === "/api/v1/update_environment_variables"
                    ? {}
                    : body;
              return HttpResponse.fromWeb(req, Response.json(response));
            }),
          );
          const failure = yield* pushCode({
            request,
            target: { url: "http://localhost:3210", token: Redacted.make(ADMIN_KEY) },
            skipLargeIndexesCheck,
            allowUnstagingSchema: false,
            observed: { MODE: "old" },
            desired: { MODE: "new" },
            plan: planEnvSync({ MODE: "old" }, { MODE: "new" }, ["MODE"]),
          }).pipe(Effect.provideService(HttpClient.HttpClient, client), Effect.flip);
          expect(failure).toMatchObject({ _tag: "CodePushFailed", step: "evaluateSchema" });
          if (body === noRoot)
            expect(failure).toMatchObject({ code: "MissingRootSchemaEvaluation" });
          expect(calls).toEqual([
            "/api/v1/update_environment_variables",
            "/api/deploy2/evaluate_schema",
            "/api/v1/list_environment_variables",
            "/api/v1/update_environment_variables",
          ]);
        }
      }),
    unit,
  );
  it.effect(
    "the production build reproduces the CLI file byte for byte",
    () =>
      Effect.gen(function* () {
        // On upgrades, review the CLI rules mirrored in internal/bundle and extend the fixtures.
        expect(provider.devDependencies.convex).toBe(cli.version);
        expect(provider.dependencies.esbuild).toBe(cli.dependencies.esbuild);
        const appDir = yield* scratchApp("push-request", PUSH_REQUEST_FIXTURE_DIR);
        yield* addExternalPackage(appDir);
        const fromCli = yield* requestFromCli(appDir);
        const { request, text } = yield* build(appDir);
        expect(firstDifference(text, fromCli)).toBeUndefined();

        // The fixture still has every kind of content, so the comparison above covers each rule.
        expect(request.nodeVersion).toBe("22");
        expect(request.nodeDefaultMemoryMb).toBe(1024);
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
        const withSources = (sourceMap: string | null | undefined) =>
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
    "only schema.ts and schema.js define a schema and no other module can shadow it",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* scratchApp("push-request-schema");
        const schema = path.join(appDir, "convex/schema.ts");
        yield* fs.writeFileString(schema + "x", "export const value = 1;");
        const error = yield* buildPushRequest({ appDir }).pipe(Effect.flip);
        expect(error._tag).toBe("InvalidConvexProject");
        expect(error.message).toContain("schema");

        yield* fs.remove(schema + "x");
        yield* fs.rename(schema, path.join(appDir, "convex/schema.mts"));
        const { request, text } = yield* build(appDir);
        expect(request.appDefinition.schema).toBeNull();
        expect(firstDifference(text, yield* requestFromCli(appDir))).toBeUndefined();
      }),
    local,
  );

  it.effect(
    "a native dependency from a pnpm catalog is external just as in the CLI",
    () =>
      Effect.gen(function* () {
        const appDir = yield* scratchApp("push-request-catalog");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* addExternalPackage(appDir, "catalog:");
        yield* fs.writeFileString(
          path.join(appDir, "pnpm-workspace.yaml"),
          "catalog:\n  is-number: ^7.0.0\n",
        );
        const dir = path.join(appDir, "node_modules/is-number");
        yield* fs.writeFileString(
          path.join(dir, "index.js"),
          'module.exports = require("./addon.node");',
        );
        yield* fs.writeFileString(path.join(dir, "addon.node"), "");
        for (const name of ["is-number", "*"]) {
          yield* fs.writeFileString(
            path.join(appDir, "convex.json"),
            JSON.stringify({ node: { externalPackages: [name] } }),
          );
          const { request, text } = yield* build(appDir);
          expect(request.nodeDependencies).toEqual([{ name: "is-number", version: "7.0.0" }]);
          expect(firstDifference(text, yield* requestFromCli(appDir))).toBeUndefined();
        }
      }),
    local,
  );

  it.effect(
    "npm aliases stay bundled and a mismatched registry package stops the build",
    () =>
      Effect.gen(function* () {
        const appDir = yield* scratchApp("push-request-alias");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.writeFileString(
          path.join(appDir, "convex.json"),
          '{"node":{"externalPackages":["*"]}}',
        );
        yield* addExternalPackage(appDir, "npm:is-number@7.0.0", "my-number");
        const { request } = yield* build(appDir);
        expect(request.nodeDependencies).toEqual([]);
        const action = request.appDefinition.changedModules.find(
          (mod) => mod.path === "nodeTools.js",
        );
        expect(action?.sourceMap).toContain("node_modules/my-number/index.js");

        // A package manager override can also rename the install without an npm: spec.
        yield* addExternalPackage(appDir, "7.0.0", "my-number");
        const error = yield* buildPushRequest({ appDir }).pipe(Effect.flip);
        expect(error._tag).toBe("InvalidConvexProject");
        expect(error.message).toContain('Convex would install "my-number"');
      }),
    local,
  );

  it.effect(
    "forks, relative paths and patches keep their installed code with wildcard externals",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* scratchApp("push-request-non-registry");
        yield* fs.writeFileString(
          path.join(appDir, "convex.json"),
          '{"node":{"externalPackages":["*"]}}',
        );
        for (const spec of [
          "github:example/is-number#myfork",
          "example/is-number#myfork",
          "../is-number",
          "patch:is-number@npm%3A7.0.0#./my.patch",
        ]) {
          yield* addExternalPackage(appDir, spec);
          const { request } = yield* build(appDir);
          expect(request.nodeDependencies).toEqual([]);
          const action = request.appDefinition.changedModules.find(
            (mod) => mod.path === "nodeTools.js",
          );
          expect(action?.sourceMap).toContain("node_modules/is-number/index.js");
        }
      }),
    local,
  );

  it.effect(
    "local dependencies stay in the bundle even when all registry packages are external",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* scratchApp("push-request-local");
        yield* fs.writeFileString(
          path.join(appDir, "convex.json"),
          '{"node":{"externalPackages":["*"]}}',
        );
        for (const spec of ["workspace:*", "link:../local", "portal:../local"]) {
          yield* addExternalPackage(appDir, spec);
          const { request, text } = yield* build(appDir);
          expect(firstDifference(text, yield* requestFromCli(appDir))).toBeUndefined();
          expect(request.nodeDependencies).toEqual([]);
        }
      }),
    local,
  );

  it.effect(
    "builds concurrent plain and component projects byte for byte like the CLI",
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
    "matches the CLI when line breaks end a Node directive without a semicolon",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* scratchApp("push-request-directives");
        yield* fs.writeFileString(
          path.join(appDir, "counts.ts"),
          "export const counts = { seen: 0 };",
        );
        yield* fs.writeFileString(
          path.join(appDir, "convex/inc.ts"),
          '"use node"\n++counts.seen;\nimport { counts } from "../counts";\nexport const value = counts.seen;',
        );
        yield* fs.writeFileString(
          path.join(appDir, "convex/line.js"),
          '"use node"\u2028export const value = 1;',
        );
        const { request, text } = yield* build(appDir);
        const nodes = request.appDefinition.changedModules
          .filter((m) => m.environment === "node")
          .map((m) => m.path);
        expect(nodes).toContain("inc.js");
        expect(nodes).toContain("line.js");
        expect(firstDifference(text, yield* requestFromCli(appDir))).toBeUndefined();
      }),
    local,
  );

  it.effect(
    "rejects Node builtins required directly or through CommonJS in an isolate",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* scratchApp("push-request-commonjs");
        const builtin = 'require("node:path")';
        yield* fs.writeFileString(path.join(appDir, "helper.cjs"), "module.exports = " + builtin);
        for (const source of [builtin, 'require("../helper.cjs")']) {
          yield* fs.writeFileString(
            path.join(appDir, "convex/paths.ts"),
            "export const join = " + source + ".join;",
          );
          const error = yield* buildPushRequest({ appDir }).pipe(Effect.flip);
          expect(error._tag).toBe("BundleFailed");
          expect(error.message).toContain("node:path");
        }
      }),
    local,
  );

  it.effect(
    "transforms JSX in a Node dependency even when tsconfig preserves it",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* scratchApp("push-request-jsx");
        yield* fs.writeFileString(
          path.join(appDir, "tsconfig.json"),
          '{"compilerOptions":{"jsx":"preserve"}}',
        );
        yield* fs.writeFileString(
          path.join(appDir, "email.tsx"),
          "export const email = () => <p>Receipt</p>;",
        );
        yield* fs.writeFileString(
          path.join(appDir, "convex/send.ts"),
          '"use node";\nexport { email } from "../email";',
        );
        const { request, text } = yield* build(appDir);
        const send = request.appDefinition.changedModules.find((m) => m.path === "send.js");
        expect(send?.environment).toBe("node");
        expect(send?.source).toContain("Receipt");
        expect(send?.source).not.toContain("<p>");
        expect(firstDifference(text, yield* requestFromCli(appDir))).toBeUndefined();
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
    "a README alone cannot replace the deployed app, but a schema can stand alone",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* scratchApp("push-request-empty");
        const dir = path.join(appDir, "empty");
        yield* fs.makeDirectory(dir);
        yield* fs.writeFileString(path.join(appDir, "convex.json"), '{"functions":"empty/"}');
        yield* fs.writeFileString(path.join(dir, "README.md"), "Unused");
        const error = yield* buildPushRequest({ appDir }).pipe(Effect.flip);
        expect(error.message).toContain("No Convex entry points");
        yield* fs.copyFile(path.join(appDir, "convex/schema.ts"), path.join(dir, "schema.ts"));
        expect((yield* buildPushRequest({ appDir })).appDefinition.schema?.path).toBe("schema.js");
      }),
    local,
  );

  it.effect(
    "checks the Convex peer range before reading the app",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* fs.makeTempDirectoryScoped();
        const convexDir = path.join(appDir, "node_modules/convex");
        yield* fs.makeDirectory(convexDir, { recursive: true });
        const install = (version: string) =>
          fs.writeFileString(path.join(convexDir, "package.json"), JSON.stringify({ version }));
        for (const version of ["1.51.1", "1.52.0-rc.1", "2.0.0", "invalid"]) {
          yield* install(version);
          // The folder has no package.json and no functions folder: only the version check ran.
          expect(yield* buildPushRequest({ appDir }).pipe(Effect.flip)).toMatchObject({
            _tag: "UnsupportedConvexVersion",
            supported: "^1.51.2",
            version,
          });
        }
        for (const version of ["1.51.2", "1.61.2"]) {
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
