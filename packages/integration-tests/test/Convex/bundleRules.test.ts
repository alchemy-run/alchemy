import { directoryEntries } from "@alchemy.run/convex/internal/bundle/components";
import {
  environmentOf,
  findEntryPoints,
  isEntryPointPath,
  isTypeScriptModule,
} from "@alchemy.run/convex/internal/bundle/entryPoints";
import {
  externalPackageVersions,
  findExternalPackages,
  isExternalPackage,
  resolveNodeModule,
} from "@alchemy.run/convex/internal/bundle/externalPackages";
import { readProjectConfig } from "@alchemy.run/convex/internal/bundle/projectConfig";
import { buildPushRequest } from "@alchemy.run/convex/internal/bundle/pushRequest";
import { expect, layer } from "@alchemy.run/test";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";

const tags = ["unit", "provider:convex", "local"];

/** Writes `files` (relative path to text) below a new temporary folder and returns its real path. */
const tree = Effect.fn(function* (files: Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
  for (const [file, text] of Object.entries(files)) {
    yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
    yield* fs.writeFileString(path.join(root, file), text);
  }
  return root;
});

const project = (files: Record<string, string>) =>
  tree({ "package.json": '{"dependencies":{"convex":"1.51.2"}}', ...files });

layer(PlatformServices)("convex bundle rules", (it) => {
  it.effect(
    "a file is a module by its extension, unless its name or folder excludes it",
    () =>
      Effect.sync(() => {
        const modules = [
          "notes.ts",
          "deep/nested/things.tsx",
          "plain.js",
          "extra.mjs",
          "old.cjs",
          "typed.mts",
          "typed.cts",
          "view.jsx",
          "http.ts",
          "crons.ts",
        ];
        const skipped = [
          "notes.txt",
          "data.json",
          "NOTES.TS",
          "_generated/api.js",
          ".hidden.ts",
          "deep/.hidden.ts",
          "#draft.ts",
          "schema.ts",
          "schema.js",
          "auth.config.ts",
          "convex.config.ts",
          "helpers.test.ts",
          "with space.ts",
          "with space/inside.ts",
        ];
        expect(modules.filter((file) => !isEntryPointPath(file))).toEqual([]);
        expect(skipped.filter(isEntryPointPath)).toEqual([]);
        // Only `schema.ts` and `schema.js` at any depth are schemas, and `_generated` only at the top.
        expect(isEntryPointPath("schema.mjs")).toBe(true);
        expect(isEntryPointPath("lib/_generated/api.js")).toBe(true);
      }),
    { tags },
  );

  it.effect(
    "a TypeScript file needs an import or an export near the start of a line",
    () =>
      Effect.sync(() => {
        expect(isTypeScriptModule("empty.ts", "// nothing yet\n")).toBe(false);
        expect(isTypeScriptModule("empty.tsx", "const x = 1;\n")).toBe(false);
        expect(isTypeScriptModule("a.ts", "const x = 1;\n  export { x };\n")).toBe(true);
        expect(isTypeScriptModule("a.ts", `${" ".repeat(101)}export const x = 1;\n`)).toBe(false);
        expect(isTypeScriptModule("empty.js", "// nothing yet\n")).toBe(true);
        expect(isTypeScriptModule("empty.mts", "// nothing yet\n")).toBe(true);
      }),
    { tags },
  );

  it.effect(
    '"use node" counts only as a directive before the first statement',
    () =>
      Effect.gen(function* () {
        const node = [
          `"use node";\nimport x from "y";`,
          `'use node'\nimport x from "y";`,
          `#!/usr/bin/env node\n// comment\n/* block\n comment */ "use node";`,
          `"use strict";\n"use node";\nexport const a = 1;`,
          `"use node"`,
          `"use node"\n++counts.seen;`,
          `"use node"\u2028export const value = 1;`,
          `"use node" // why\nexport const a = 1;`,
        ];
        const isolate = [
          `import x from "y";\n"use node";`,
          `// "use node";\nexport const a = 1;`,
          `const directive = "use node";`,
          `("use node");\nexport const a = 1;`,
          `"use node".length;\nexport const a = 1;`,
          `"use node"\n.length;\nexport const a = 1;`,
          `"use node" + 1;`,
          `"use  node";`,
          `export const a = 1;`,
        ];
        for (const source of node) expect(yield* environmentOf("tools.ts", source)).toBe("node");
        for (const source of isolate)
          expect(yield* environmentOf("tools.ts", source)).toBe("isolate");
        expect(
          yield* environmentOf("tools.ts", '"use node"; export const value = <number>1;'),
        ).toBe("node");
        expect(yield* environmentOf("tools.tsx", '"use node"; export const value = <p />;')).toBe(
          "node",
        );
      }),
    { tags },
  );

  it.effect(
    "http, crons, schema and the auth config cannot run in Node.js, and actions/ must",
    () =>
      Effect.gen(function* () {
        const useNode = `"use node";\nexport const a = 1;`;
        const plain = `export const a = 1;`;
        expect(yield* environmentOf("tools.ts", useNode)).toBe("node");
        expect(yield* environmentOf("tools.ts", plain)).toBe("isolate");
        expect(yield* environmentOf("deep/http.ts", useNode)).toBe("node");
        expect(yield* environmentOf("actions/send.ts", useNode)).toBe("node");
        for (const file of ["http.ts", "crons.js", "schema.ts", "auth.config.ts"]) {
          expect((yield* environmentOf(file, useNode).pipe(Effect.flip))._tag).toBe(
            "InvalidConvexProject",
          );
        }
        expect((yield* environmentOf("actions/send.ts", plain).pipe(Effect.flip))._tag).toBe(
          "InvalidConvexProject",
        );
        expect(yield* environmentOf("lib/actions/send.ts", plain)).toBe("isolate");
      }),
    { tags },
  );

  it.effect(
    "entry points come in character code order, without component folders and symbolic links",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tree({
          "b.ts": `export const b = 1;`,
          "Z.ts": `export const upper = 1;`,
          "a/z.ts": `export const z = 1;`,
          "a.ts": `export const a = 1;`,
          "_private.ts": `export const p = 1;`,
          "node.ts": `"use node";\nexport const n = 1;`,
          "empty.ts": `// nothing yet`,
          "notes.txt": `text`,
          "widget/convex.config.ts": `export default {};`,
          "widget/inside.ts": `export const inside = 1;`,
          "jsWidget/convex.config.js": `export default {};`,
          "jsWidget/inside.ts": `export const inside = 1;`,
        });
        yield* fs.symlink(path.join(dir, "a.ts"), path.join(dir, "link.ts"));
        const { isolate, node } = yield* findEntryPoints(dir);
        const relative = (file: string) => path.relative(dir, file).split(path.sep).join("/");
        // Both definition extensions must keep component functions out of the parent app.
        expect(isolate.map(relative)).toEqual(["Z.ts", "_private.ts", "a/z.ts", "a.ts", "b.ts"]);
        expect(node.map(relative)).toEqual(["node.ts"]);
      }),
    { tags },
  );

  it.effect(
    "a _deps folder and a misplaced directive fail with InvalidConvexProject",
    () =>
      Effect.gen(function* () {
        const reserved = yield* tree({ "_deps/chunk.txt": `text` });
        expect((yield* findEntryPoints(reserved).pipe(Effect.flip))._tag).toBe(
          "InvalidConvexProject",
        );
        const broken = yield* tree({ "broken.ts": '"use node";\nexport const x = ;' });
        const error = yield* findEntryPoints(broken).pipe(Effect.flip);
        expect(error._tag).toBe("InvalidConvexProject");
        expect(error.message).toContain("broken.ts");
        // The deploy supplies a generated file: its stale copy on disk is not read.
        const path = yield* Path.Path;
        const stale = new Set([path.join(broken, "broken.ts")]);
        expect(yield* findEntryPoints(broken, stale)).toEqual({ isolate: [], node: [] });
        const nodeHttp = yield* tree({ "http.ts": `"use node";\nexport default {};` });
        expect((yield* findEntryPoints(nodeHttp).pipe(Effect.flip))._tag).toBe(
          "InvalidConvexProject",
        );
      }),
    { tags },
  );

  it.effect(
    "convex, local packages and dependencies from git or HTTP are always bundled",
    () =>
      Effect.gen(function* () {
        const dependencies = {
          convex: "1.51.2",
          ms: "^2.0.0",
          file: "file:../local",
          localGit: "git+file:///repo",
          tarball: "https://example.com/pkg.tgz",
          git: "git+ssh://git@example.com/pkg.git",
          workspace: "workspace:*",
          link: "link:../local",
          portal: "portal:../local",
          fork: "github:example/is-number#myfork",
          shorthand: "example/is-number#myfork",
          relative: "../is-number",
          patched: "patch:is-number@npm%3A7.0.0#./my.patch",
        };
        const app = yield* tree({
          "package.json": JSON.stringify({ dependencies }),
          ...Object.fromEntries(
            Object.keys(dependencies).map((name) => [`node_modules/${name}/package.json`, "{}"]),
          ),
        });
        expect([...(yield* findExternalPackages(app, ["*"])).keys()]).toEqual(["ms"]);
        expect([...(yield* findExternalPackages(app, Object.keys(dependencies))).keys()]).toEqual([
          "ms",
        ]);
      }),
    { tags },
  );

  it.effect(
    "declared Node actions resolve named Bun catalogs without externalizing forks or aliases",
    () =>
      Effect.gen(function* () {
        const app = yield* tree({
          "package.json": JSON.stringify({
            catalogs: {
              native: { socket: "^1", fork: "github:example/fork", alias: "npm:socket@1" },
            },
            dependencies: {
              socket: "catalog:native",
              fork: "catalog:native",
              alias: "catalog:native",
            },
          }),
          "node_modules/socket/package.json": "{}",
          "node_modules/fork/package.json": "{}",
          "node_modules/alias/package.json": "{}",
        });
        expect([...(yield* findExternalPackages([app], ["socket"])).keys()]).toEqual(["socket"]);
        expect([...(yield* findExternalPackages([app], ["*"])).keys()]).toEqual(["socket"]);
      }),
    { tags },
  );

  it.effect(
    "a registry range cannot override a fork declared under the same name",
    () =>
      Effect.gen(function* () {
        const app = yield* tree({
          "package.json": JSON.stringify({
            devDependencies: { socket: "github:example/socket" },
            peerDependencies: { socket: "^1" },
            dependencies: { native: "2.0.0" },
            optionalDependencies: { native: "github:example/native" },
          }),
          "node_modules/socket/package.json": "{}",
          "node_modules/native/package.json": "{}",
        });
        const external = yield* findExternalPackages(app, ["*"]);
        expect([...external.keys()]).toEqual([]);
      }),
    { tags },
  );

  it.effect(
    "only the copy next to the app's package.json is external, and its peers follow",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const app = yield* tree({
          "package.json": JSON.stringify({
            dependencies: { convex: "1.51.2", socket: "1.0.0", local: "file:../local" },
            devDependencies: { native: "2.0.0", missing: "1.0.0" },
            optionalDependencies: { unused: "3.0.0" },
          }),
          "node_modules/socket/package.json": JSON.stringify({
            name: "socket",
            version: "1.0.5",
            peerDependencies: { native: ">=2", absent: "*" },
            optionalDependencies: { convex: "*" },
          }),
          "node_modules/native/package.json": JSON.stringify({ name: "native", version: "2.3.4" }),
          "node_modules/unused/package.json": JSON.stringify({ version: "3.0.0" }),
          "node_modules/local/package.json": JSON.stringify({ version: "0.0.0" }),
          "node_modules/convex/package.json": JSON.stringify({ version: "1.51.2" }),
          // A second copy of `socket`, installed for another package.
          "node_modules/wrapper/node_modules/socket/package.json": JSON.stringify({
            version: "0.9.0",
          }),
          "node_modules/wrapper/index.js": ``,
          "convex/tools.ts": ``,
        });
        const all = yield* findExternalPackages(path.join(app, "convex"), ["*"]);
        expect([...all.keys()]).toEqual(["socket", "native", "unused"]);
        expect(all.get("socket")).toBe(path.join(app, "node_modules/socket"));
        expect([...(yield* findExternalPackages(app, ["native"])).keys()]).toEqual(["native"]);
        expect((yield* findExternalPackages(app, [])).size).toBe(0);

        expect(yield* resolveNodeModule("socket", path.join(app, "convex"))).toBe(
          all.get("socket"),
        );
        // The import from `wrapper` finds the nested copy, so the CLI bundles it.
        expect(yield* resolveNodeModule("socket", path.join(app, "node_modules/wrapper"))).toBe(
          path.join(app, "node_modules/wrapper/node_modules/socket"),
        );
        expect(yield* resolveNodeModule("nowhere", path.join(app, "convex"))).toBeUndefined();

        expect(yield* externalPackageVersions(all, new Set(["socket"]))).toEqual([
          { name: "socket", version: "1.0.5" },
          { name: "native", version: "2.3.4" },
        ]);
        expect(yield* externalPackageVersions(all, new Set())).toEqual([]);
      }),
    { tags },
  );

  it.effect(
    "Node actions in separate packages contribute their own externals and cannot pick conflicting installs",
    () =>
      Effect.gen(function* () {
        const a = yield* tree({
          "package.json": JSON.stringify({ dependencies: { socket: "1.0.0" } }),
          "node_modules/socket/package.json": JSON.stringify({ name: "socket", version: "1.0.0" }),
        });
        const b = yield* tree({
          "package.json": JSON.stringify({ dependencies: { socket: "2.0.0", client: "1.0.0" } }),
          "node_modules/socket/package.json": JSON.stringify({ name: "socket", version: "2.0.0" }),
          "node_modules/client/package.json": JSON.stringify({ name: "client", version: "1.0.0" }),
          "entry.ts": 'import "socket"; import "client"; export const send = () => 1;',
        });
        const allowed = yield* findExternalPackages([a, b], ["client"]);
        expect([...allowed.keys()]).toEqual(["client"]);
        const error = yield* findExternalPackages([a, b], ["socket"]).pipe(Effect.flip);
        expect(error.message).toContain('different installations of "socket"');
        // Match by name regardless of which import esbuild resolves first.
        const main = (yield* Path.Path).join(b, "entry.ts");
        const request = yield* buildPushRequest({
          spec: {
            modules: [
              {
                module: "mail",
                node: true,
                functions: [{ path: "mail:send", name: "send", kind: "action", main }],
              },
            ],
            node: { externalPackages: ["*"] },
          },
        });
        expect(request.nodeDependencies.map((d) => d.name)).toEqual(["client", "socket"]);
      }),
    { tags },
  );

  it.effect(
    "a served file that imports the package root fails and names the import to use",
    () =>
      Effect.gen(function* () {
        const root = yield* project({
          "notes.ts": 'import * as Convex from "@alchemy.run/convex"; export const list = Convex;',
        });
        const main = (yield* Path.Path).join(root, "notes.ts");
        const error = yield* buildPushRequest({
          spec: {
            modules: [
              {
                module: "notes",
                node: false,
                functions: [{ path: "notes:list", name: "list", kind: "query", main }],
              },
            ],
          },
        }).pipe(Effect.flip);
        expect(error._tag).toBe("BundleError");
        expect(error.message).toContain("notes.ts:1:");
        expect(error.message).toContain('Import "@alchemy.run/convex/Server" there');
      }),
    { tags },
  );

  it.effect(
    "convex.json gives the options, and the CLI's defaults when it is absent",
    () =>
      Effect.gen(function* () {
        const plain = yield* project({});
        expect(yield* readProjectConfig(plain)).toEqual({
          functions: "convex/",
        });
        const reactScripts = yield* project({
          "package.json": `{"devDependencies":{"react-scripts":"5.0.1","convex":"^1.51.2"}}`,
        });
        expect((yield* readProjectConfig(reactScripts)).functions).toBe("src/convex/");
        const configured = yield* project({
          "convex.json": JSON.stringify({
            functions: "backend/fns/",
            node: { externalPackages: ["*"], nodeVersion: "22" },
            bundler: { includeSourcesContent: true },
          }),
        });
        expect(yield* readProjectConfig(configured)).toEqual({
          functions: "backend/fns/",
          node: { externalPackages: ["*"], nodeVersion: "22" },
          bundler: { includeSourcesContent: true },
        });
        const invalid: ReadonlyArray<Record<string, string>> = [
          { "convex.json": `{"functions": 5}` },
          { "convex.json": `not json` },
          { "convex.json": `{}`, "src/convex.json": `{}` },
        ];
        for (const files of invalid) {
          const root = yield* project(files);
          const error = yield* readProjectConfig(root).pipe(Effect.flip);
          expect(error._tag).toBe("InvalidConvexProject");
        }
      }),
    { tags },
  );

  it.effect(
    "a folder project must declare convex even when convex.json sets the functions path",
    () =>
      Effect.gen(function* () {
        const config = { "convex.json": '{"functions":"backend/"}' };
        const peer = yield* tree({
          ...config,
          "package.json": '{"peerDependencies":{"convex":""}}',
        });
        expect((yield* readProjectConfig(peer)).functions).toBe("backend/");
        const other = yield* tree({ ...config, "package.json": '{"private":true}' });
        const error = yield* readProjectConfig(other).pipe(Effect.flip);
        expect(error.message).toContain("must declare convex");
      }),
    { tags },
  );

  it.effect(
    "a key of convex.json that the builder does not know gives a warning",
    () =>
      Effect.gen(function* () {
        const messages: string[] = [];
        const logger = Logger.make(({ message }) => {
          messages.push(String(message));
        });
        const root = yield* project({
          "convex.json": `{"codegen":{"fileType":"ts"},"futureOption":true,"node":{"nodeVersion":"22","futureNode":1}}`,
        });
        const config = yield* readProjectConfig(root).pipe(
          Effect.provideService(Logger.CurrentLoggers, new Set([logger])),
        );
        expect(config.node).toEqual({ nodeVersion: "22" });
        const warnings = messages.join("\n");
        expect(warnings).toContain("futureOption");
        expect(warnings).toContain("futureNode");
        expect(warnings).not.toContain("codegen");
      }),
    { tags },
  );

  it.effect(
    "node.defaultMemoryMb must be an integer when set",
    () =>
      Effect.gen(function* () {
        const set = yield* project({ "convex.json": `{"node":{"defaultMemoryMb":1024}}` });
        expect((yield* readProjectConfig(set)).node?.defaultMemoryMb).toBe(1024);
        const unset = yield* project({ "convex.json": `{"node":{}}` });
        expect((yield* readProjectConfig(unset)).node?.defaultMemoryMb).toBeUndefined();
        for (const value of [`"1024"`, `512.5`, `null`]) {
          const wrong = yield* project({ "convex.json": `{"node":{"defaultMemoryMb":${value}}}` });
          expect((yield* readProjectConfig(wrong).pipe(Effect.flip))._tag).toBe(
            "InvalidConvexProject",
          );
        }
      }),
    { tags },
  );

  it.effect(
    "a link to the external package is the external package",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tree({ "store/ms/package.json": `{"version":"2.1.3"}` });
        const [store, link] = [path.join(root, "store/ms"), path.join(root, "ms")];
        yield* fs.symlink(store, link);
        expect(yield* isExternalPackage(link, store)).toBe(true);
        expect(yield* isExternalPackage(link, path.join(root, "store"))).toBe(false);
        // If a package disappeared after discovery, its identity is unknown.
        const gone = path.join(root, "gone");
        const error = yield* isExternalPackage(gone, gone).pipe(Effect.flip);
        expect(error.reason._tag).toBe("NotFound");
      }),
    { tags },
  );

  it.effect(
    "a component folder prefers convex.config.ts, and can have no definition file",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* tree({
          "both/convex.config.ts": ``,
          "both/convex.config.js": ``,
          "js/convex.config.js": ``,
          "none/notes.ts": ``,
          "file.txt": ``,
        });
        const entries = (name: string) => directoryEntries(path.join(root, name), true);
        const config = (name: string) =>
          entries(name).pipe(
            Effect.map((files) => files.find((f) => f.module === "convex.config")),
          );
        expect(yield* config("both")).toMatchObject({
          file: path.join(root, "both/convex.config.ts"),
        });
        expect(yield* config("js")).toMatchObject({ file: path.join(root, "js/convex.config.js") });
        expect(yield* config("none")).toBeUndefined();
        for (const invalid of ["absent", "file.txt"])
          expect((yield* entries(invalid).pipe(Effect.flip))._tag).toBe("InvalidConvexProject");
      }),
    { tags },
  );
});
