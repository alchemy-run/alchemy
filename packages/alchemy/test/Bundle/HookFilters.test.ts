import { describe, expect, it } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import picomatch from "picomatch";
import type * as rolldown from "rolldown";
import * as Bundle from "@/Bundle/Bundle";
import { namespaceImportPlugin, packagePrefixes } from "@/Bundle/NamespaceImportPlugin";

// Every hook call goes through the one JavaScript thread, and a `transform`
// call copies the module's source there. These tests bundle a project and look
// at the calls that rolldown's native filters let through.

/**
 * Bundles `entry.js` of a project with `files` and returns the calls of the
 * plugin's `hook`, as `args` with the project's directory removed.
 */
const hookCalls = (
  plugin: rolldown.Plugin,
  hook: "transform" | "resolveId",
  args: readonly [number, ...number[]],
  files: Record<string, string>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-hook-filters-" }),
    );
    for (const [name, source] of Object.entries(files)) {
      const file = path.join(root, name);
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file, source);
    }
    const calls: string[] = [];
    const { filter, handler } = plugin[hook] as {
      filter: any;
      handler: (this: unknown, ...args: unknown[]) => any;
    };
    yield* Bundle.build({
      input: path.join(root, "entry.js"),
      cwd: root,
      plugins: {
        ...plugin,
        [hook]: {
          filter,
          handler(this: unknown, ...called: unknown[]) {
            calls.push(
              args
                .map((index) => `${called[index]}`.replaceAll("\\", "/").replace(`${root}/`, ""))
                .join(" from "),
            );
            return handler.apply(this, called);
          },
        },
      },
    });
    return calls.sort();
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("hook filters", { tags: ["unit", "local"] }, () => {
  it.effect("only modules that namespace-import a listed package are parsed for the rewrite", () =>
    Effect.gen(function* () {
      const dependency = `export const value = 1;\n`;
      const calls = yield* hookCalls(namespaceImportPlugin(), "transform", [1], {
        "node_modules/alchemy/index.js": dependency,
        "node_modules/@alchemy.run/aws/index.js": dependency,
        "node_modules/effect/index.js": dependency,
        "entry.js": ["root", "scoped", "minified", "other", "relative"]
          .map((name) => `export * from "./${name}.js";\n`)
          .join(""),
        "root.js": `import * as A from "alchemy";\nexport const root = A.value;\n`,
        "scoped.js": `import * as AWS from '@alchemy.run/aws';\nexport const scoped = AWS.value;\n`,
        "minified.js": `import*as e from"alchemy";export const minified=e.value;`,
        "other.js": [
          `import * as E from "effect";`,
          `import { value } from "alchemy";`,
          `export const other = [E.value, value];`,
        ].join("\n"),
        "relative.js": `import * as R from "./other.js";\nexport const relative = R.other;\n`,
      });
      expect(calls).toEqual(["minified.js", "root.js", "scoped.js"]);
    }),
  );

  it.effect("only the generated entry's own imports are checked", () =>
    Effect.gen(function* () {
      const virtualEntryPlugin = yield* Bundle.virtualEntryPlugin.pipe(
        Effect.provide(NodeServices.layer),
      );
      const calls = yield* hookCalls(
        virtualEntryPlugin(
          (entry) => `import "bootstrap";\nexport * from ${JSON.stringify(entry)};\n`,
        ),
        "resolveId",
        [0, 1],
        {
          "node_modules/bootstrap/index.js": `import "library";\nconsole.log("bootstrap");\n`,
          "node_modules/library/index.js": `console.log("library");\n`,
          "entry.js": `import "library";\nexport const value = 1;\n`,
        },
      );
      expect(calls).toEqual([
        "\0virtual:alchemy-entry:entry from undefined",
        "bootstrap from \0virtual:alchemy-entry:entry",
      ]);
    }),
  );

  it("package prefixes let every name through that the pattern matches", () => {
    const names = ["effect", "effect.js", "my.lib", "my-lib", "@my/lib", "@my/lib-a"];
    for (const [pattern, matching] of [
      ["effect", ["effect"]],
      ["effect.js", ["effect.js"]],
      ["my\\.lib", ["my.lib"]],
      ["@my/*", ["@my/lib", "@my/lib-a"]],
      ["@my/lib-*", ["@my/lib-a"]],
      ["my-*", ["my-lib"]],
      ["{effect,my-lib}", ["effect", "my-lib"]],
      ["@(effect|my-lib)", ["effect", "my-lib"]],
      ["!effect", ["effect.js", "my.lib", "my-lib", "@my/lib", "@my/lib-a"]],
    ] as const) {
      const prefix = new RegExp(`^(?:${packagePrefixes([pattern])})`);
      expect(names.filter((name) => picomatch(pattern)(name))).toEqual([...matching]);
      expect(matching.filter((name) => !prefix.test(name))).toEqual([]);
    }
  });
});
