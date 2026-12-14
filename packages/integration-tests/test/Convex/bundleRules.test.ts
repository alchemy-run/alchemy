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
  packageNameOf,
  resolveNodeModule,
  shouldMarkExternal,
} from "@alchemy.run/convex/internal/bundle/externalPackages";
import { readProjectConfig } from "@alchemy.run/convex/internal/bundle/projectConfig";
import { cliRulesOf } from "@alchemy.run/convex/internal/bundle/toolchain";
import { hasUseNodeDirective } from "@alchemy.run/convex/internal/bundle/useNode";
import { checkNodeOptions } from "@alchemy.run/convex/internal/layers/folder";
import { expect, layer } from "@alchemy.run/test";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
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
      Effect.sync(() => {
        const node = [
          `"use node";\nimport x from "y";`,
          `'use node'\nimport x from "y";`,
          `#!/usr/bin/env node\n// comment\n/* block\n comment */ "use node";`,
          `"use strict";\n"use node";\nexport const a = 1;`,
          `"use node"`,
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
        expect(node.filter((source) => !hasUseNodeDirective(source))).toEqual([]);
        expect(isolate.filter(hasUseNodeDirective)).toEqual([]);
      }),
    { tags },
  );

  it.effect(
    "http, crons, schema and the auth config cannot run in Node.js, and actions/ must",
    () =>
      Effect.sync(() => {
        const useNode = `"use node";\nexport const a = 1;`;
        const plain = `export const a = 1;`;
        expect(environmentOf("tools.ts", useNode)).toEqual({ environment: "node" });
        expect(environmentOf("tools.ts", plain)).toEqual({ environment: "isolate" });
        expect(environmentOf("deep/http.ts", useNode)).toEqual({ environment: "node" });
        expect(environmentOf("actions/send.ts", useNode)).toEqual({ environment: "node" });
        for (const file of ["http.ts", "crons.js", "schema.ts", "auth.config.ts"]) {
          expect(environmentOf(file, useNode)).toHaveProperty("error");
        }
        expect(environmentOf("actions/send.ts", plain)).toHaveProperty("error");
        expect(environmentOf("lib/actions/send.ts", plain)).toEqual({ environment: "isolate" });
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
        const nodeHttp = yield* tree({ "http.ts": `"use node";\nexport default {};` });
        expect((yield* findEntryPoints(nodeHttp).pipe(Effect.flip))._tag).toBe(
          "InvalidConvexProject",
        );
      }),
    { tags },
  );

  it.effect(
    "the package of an import path keeps the scope",
    () =>
      Effect.sync(() => {
        expect(packageNameOf("ms")).toBe("ms");
        expect(packageNameOf("lodash/fp/get")).toBe("lodash");
        expect(packageNameOf("@scope/name")).toBe("@scope/name");
        expect(packageNameOf("@scope/name/deep/file.js")).toBe("@scope/name");
      }),
    { tags },
  );

  it.effect(
    "convex and packages from a file, git or http address are always bundled",
    () =>
      Effect.sync(() => {
        expect(shouldMarkExternal("ms", "2.1.3", ["ms"])).toBe(true);
        expect(shouldMarkExternal("ms", "^2.0.0", ["*"])).toBe(true);
        expect(shouldMarkExternal("ms", "2.1.3", ["other"])).toBe(false);
        expect(shouldMarkExternal("ms", "2.1.3", [])).toBe(false);
        expect(shouldMarkExternal("convex", "1.49.0", ["*"])).toBe(false);
        for (const version of [
          "file:../local",
          "git+file:///repo",
          "https://example.com/pkg.tgz",
          "git+ssh://git@example.com/pkg.git",
        ]) {
          expect(shouldMarkExternal("local", version, ["*"])).toBe(false);
        }
        // A workspace package has no special case in the CLI.
        expect(shouldMarkExternal("local", "workspace:*", ["*"])).toBe(true);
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
            dependencies: { convex: "1.49.0", socket: "1.0.0", local: "file:../local" },
            devDependencies: { native: "2.0.0", missing: "1.0.0" },
            optionalDependencies: { unused: "3.0.0" },
          }),
          "node_modules/socket/package.json": JSON.stringify({
            version: "1.0.5",
            peerDependencies: { native: ">=2", absent: "*" },
            optionalDependencies: { convex: "*" },
          }),
          "node_modules/native/package.json": JSON.stringify({ version: "2.3.4" }),
          "node_modules/unused/package.json": JSON.stringify({ version: "3.0.0" }),
          "node_modules/local/package.json": JSON.stringify({ version: "0.0.0" }),
          "node_modules/convex/package.json": JSON.stringify({ version: "1.49.0" }),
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
    "convex.json gives the options, and the CLI's defaults when it is absent",
    () =>
      Effect.gen(function* () {
        const rules = cliRulesOf("1.49.0");
        const plain = yield* tree({ "package.json": `{"dependencies":{"convex":"1.49.0"}}` });
        expect(yield* readProjectConfig(plain, rules)).toEqual({
          functions: "convex/",
          externalPackages: [],
          nodeVersion: undefined,
          includeSourcesContent: false,
        });
        const reactScripts = yield* tree({
          "package.json": `{"devDependencies":{"react-scripts":"5.0.1"}}`,
        });
        expect((yield* readProjectConfig(reactScripts, rules)).functions).toBe("src/convex/");
        const configured = yield* tree({
          "convex.json": JSON.stringify({
            functions: "backend/fns/",
            node: { externalPackages: ["*"], nodeVersion: "22" },
            bundler: { includeSourcesContent: true },
          }),
        });
        expect(yield* readProjectConfig(configured, rules)).toEqual({
          functions: "backend/fns/",
          externalPackages: ["*"],
          nodeVersion: "22",
          includeSourcesContent: true,
        });
        const invalid: ReadonlyArray<Record<string, string>> = [
          { "convex.json": `{"functions": 5}` },
          { "convex.json": `not json` },
          { "convex.json": `{}`, "src/convex.json": `{}` },
        ];
        for (const files of invalid) {
          const error = yield* readProjectConfig(yield* tree(files), rules).pipe(Effect.flip);
          expect(error._tag).toBe("InvalidConvexProject");
        }
      }),
    { tags },
  );

  it.effect(
    "a key of convex.json that the builder does not know stops the build",
    () =>
      Effect.gen(function* () {
        const rules = cliRulesOf("1.51.1");
        for (const [text, key] of [
          [`{"futureOption":true}`, "`futureOption`"],
          [`{"node":{"nodeVersion":"22","futureOption":1}}`, "`node.futureOption`"],
          [`{"bundler":{"minify":true}}`, "`bundler.minify`"],
        ] as const) {
          const error = yield* readProjectConfig(yield* tree({ "convex.json": text }), rules).pipe(
            Effect.flip,
          );
          expect(error._tag).toBe("InvalidConvexProject");
          expect(error.message).toContain(key);
        }
      }),
    { tags },
  );

  it.effect(
    "the keys of convex.json for steps that a push does not do are left alone",
    () =>
      Effect.gen(function* () {
        const app = yield* tree({
          "convex.json": JSON.stringify({
            $schema: "./node_modules/convex/schemas/convex.schema.json",
            functions: "fns/",
            codegen: { fileType: "ts", staticApi: true },
            generateCommonJSApi: false,
            typescriptCompiler: "tsgo",
            aiFiles: { enabled: false },
            authKit: { dev: { configure: false } },
          }),
        });
        expect((yield* readProjectConfig(app, cliRulesOf("1.51.1"))).functions).toBe("fns/");
      }),
    { tags },
  );

  it.effect(
    "the rules of the CLI follow the app's convex version",
    () =>
      Effect.sync(() => {
        expect(cliRulesOf("1.48.0")).toEqual({
          nodeDefaultMemory: false,
          externalByRealPath: false,
        });
        expect(cliRulesOf("1.50.9")).toEqual({
          nodeDefaultMemory: false,
          externalByRealPath: false,
        });
        expect(cliRulesOf("1.51.0")).toEqual({
          nodeDefaultMemory: true,
          externalByRealPath: false,
        });
        for (const version of ["1.51.1", "1.100.0"]) {
          expect(cliRulesOf(version)).toEqual({
            nodeDefaultMemory: true,
            externalByRealPath: true,
          });
        }
      }),
    { tags },
  );

  it.effect(
    "node.defaultMemoryMb is read from convex 1.51.0, and ignored before it",
    () =>
      Effect.gen(function* () {
        const [before, from] = [cliRulesOf("1.50.0"), cliRulesOf("1.51.0")];
        const error = yield* checkNodeOptions({ defaultMemoryMb: 1024 }, "1.50.0").pipe(
          Effect.flip,
        );
        expect(error.message).toContain("needs convex 1.51.0 or later");
        const set = yield* tree({ "convex.json": `{"node":{"defaultMemoryMb":1024}}` });
        expect((yield* readProjectConfig(set, from)).nodeDefaultMemoryMb).toBe(1024);
        expect((yield* readProjectConfig(set, before)).nodeDefaultMemoryMb).toBeUndefined();
        const unset = yield* tree({ "convex.json": `{"node":{}}` });
        expect((yield* readProjectConfig(unset, from)).nodeDefaultMemoryMb).toBeUndefined();
        // The older CLI takes the key as an unknown one, whatever it holds.
        for (const value of [`"1024"`, `512.5`, `null`]) {
          const wrong = yield* tree({ "convex.json": `{"node":{"defaultMemoryMb":${value}}}` });
          expect((yield* readProjectConfig(wrong, from).pipe(Effect.flip))._tag).toBe(
            "InvalidConvexProject",
          );
          expect((yield* readProjectConfig(wrong, before)).nodeDefaultMemoryMb).toBeUndefined();
        }
      }),
    { tags },
  );

  it.effect(
    "from convex 1.51.1 a link to the external package is the external package",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tree({ "store/ms/package.json": `{"version":"2.1.3"}` });
        const [store, link] = [path.join(root, "store/ms"), path.join(root, "ms")];
        yield* fs.symlink(store, link);
        expect(yield* isExternalPackage(link, store, false)).toBe(false);
        expect(yield* isExternalPackage(link, store, true)).toBe(true);
        expect(yield* isExternalPackage(link, path.join(root, "store"), true)).toBe(false);
        // If a package disappeared after discovery, its identity is unknown.
        const gone = path.join(root, "gone");
        const error = yield* isExternalPackage(gone, gone, true).pipe(Effect.flip);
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
