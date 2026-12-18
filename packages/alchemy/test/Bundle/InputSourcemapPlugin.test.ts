import { expect, layer } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Bundle from "@/Bundle/Bundle";
import { inputSourcemapPlugin } from "@/Bundle/InputSourcemapPlugin";

const ORIGINAL = "export const greet = (name: string): string => `hello ${name}`;\n";

/**
 * A project whose entry imports the output of an earlier build (a
 * framework's server build) that links its map, and a dependency that links
 * a map of its own.
 */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-input-sourcemaps-" }),
  );
  const write = (file: string, text: string) =>
    Effect.andThen(
      fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true }),
      fs.writeFileString(path.join(root, file), text),
    );
  yield* write("src/greet.ts", ORIGINAL);
  yield* write(
    "build/server/greet.js",
    "const greet = (name) => `hello ${name}`;\nexport { greet };\n//# sourceMappingURL=greet.js.map\n",
  );
  yield* write(
    "build/server/greet.js.map",
    JSON.stringify({
      version: 3,
      file: "greet.js",
      sources: ["../../src/greet.ts"],
      sourcesContent: [ORIGINAL],
      names: [],
      mappings: "AAAO,MAAM",
    }),
  );
  yield* write(
    "node_modules/dep/index.js",
    "export const shout = (text) => text.toUpperCase();\n//# sourceMappingURL=index.js.map\n",
  );
  yield* write(
    "node_modules/dep/index.js.map",
    JSON.stringify({ version: 3, sources: ["../src/index.ts"], names: [], mappings: "AAAA" }),
  );
  yield* write("node_modules/dep/package.json", JSON.stringify({ name: "dep", main: "index.js" }));
  yield* write(
    "entry.js",
    'import { greet } from "./build/server/greet.js";\nimport { shout } from "dep";\nexport default { fetch: () => new Response(shout(greet("x"))) };\n',
  );
  return root;
});

const sourcesOf = (output: Bundle.BundleOutput): string[] => {
  const map = output.files.find((file) => file.path.endsWith(".map"));
  expect(map).toBeDefined();
  const text =
    typeof map!.content === "string" ? map!.content : new TextDecoder().decode(map!.content);
  return JSON.parse(text).sources;
};

layer(NodeServices.layer)("inputSourcemapPlugin", (it) => {
  it.effect(
    "chains the bundle's map through a linked map of an earlier build",
    () =>
      Effect.gen(function* () {
        const root = yield* makeProject;
        const build = (plugins: Array<ReturnType<typeof inputSourcemapPlugin>>) =>
          Bundle.build({ input: `${root}/entry.js`, cwd: root, plugins }, { sourcemap: "hidden" });

        const plain = sourcesOf(yield* build([]));
        expect(plain.some((source) => source.endsWith("build/server/greet.js"))).toBe(true);

        const chained = sourcesOf(yield* build([inputSourcemapPlugin()]));
        expect(chained.some((source) => source.endsWith("src/greet.ts"))).toBe(true);
        expect(chained.some((source) => source.endsWith("build/server/greet.js"))).toBe(false);
        // Dependencies keep their own files as sources.
        expect(chained.some((source) => source.endsWith("node_modules/dep/index.js"))).toBe(true);
      }).pipe(Effect.scoped),
    { tags: ["unit"] },
  );
});
