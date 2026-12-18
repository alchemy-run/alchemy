import { builtinModules } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as Bundle from "alchemy/Bundle";
import type * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Redacted from "effect/Redacted";
import type * as rolldown from "rolldown";
import { Functions } from "../../Functions.ts";
import { isServedFunction, type ServedFunction } from "../../Serve.ts";
import { ServerTarget } from "../../ServerResource.ts";
import { InvalidConvexProject } from "../bundle/errors.ts";
import { servers } from "./registry.ts";

const NODE_FILE = /\.node\.[cm]?[jt]sx?$/;
const LEFT_OUT = "\0convex-node-file:";

/**
 * In the bundle for the default runtime, a `*.node.ts` file becomes a module
 * whose every export is an empty Layer. Its Node.js code stays out.
 */
const nodeFilesLeftOut = (): rolldown.Plugin => ({
  name: "convex-node-files",
  async resolveId(source, importer, options) {
    if (importer === undefined || importer.startsWith(LEFT_OUT)) return null;
    const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
    if (resolved === null || !NODE_FILE.test(resolved.id)) return null;
    return { id: LEFT_OUT + resolved.id };
  },
  async load(id) {
    if (!id.startsWith(LEFT_OUT)) return null;
    const file = id.slice(LEFT_OUT.length);
    const layer = await this.resolve("effect/Layer", file);
    // The deploy already imported the file through the server, so this is cheap.
    const names = Object.keys(await import(pathToFileURL(file).href));
    return [
      `import { empty } from ${JSON.stringify(layer?.id ?? "effect/Layer")};`,
      ...names.map((name) =>
        name === "default" ? "export default empty;" : `export const ${name} = empty;`,
      ),
    ].join("\n");
  },
});

/** The nearest folder above `dir` with a `package.json`: Convex's packages resolve from it. */
const packageRoot = Effect.fn(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let current = dir;
  while (!(yield* fs.exists(path.join(current, "package.json")))) {
    const parent = path.dirname(current);
    if (parent === current) return dir;
    current = parent;
  }
  return current;
});

const RUNTIMES = [
  { name: "default", node: false },
  { name: "node", node: true },
] as const;

/**
 * Bundle the server's file once for each runtime it uses, then push the
 * functions that the bundles serve with `Convex.Functions`.
 */
export const deploy = (
  id: string,
  env: Record<string, Output.Output<string | Redacted.Redacted<string>>>,
): Effect.Effect<void, never, any> =>
  Effect.gen(function* () {
    const props = servers.get(id);
    const target = yield* Effect.serviceOption(ServerTarget);
    if (props === undefined || Option.isNone(target)) {
      return yield* Effect.die(
        new InvalidConvexProject({
          path: "target",
          message: `The Convex.Server "${id}" has nowhere to deploy. Yield it with \`.pipe(Convex.deployTo({ deployment }))\`.`,
        }),
      );
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const main = fileURLToPath(props.main);
    const dir = path.join(yield* packageRoot(path.dirname(main)), ".alchemy", "convex", id);
    yield* fs.remove(dir, { recursive: true, force: true });
    yield* fs.makeDirectory(dir, { recursive: true });

    const functions: ServedFunction[] = [];
    for (const { name, node } of RUNTIMES) {
      const listed = props.functions.filter((fn) => (fn.runtime === "node") === node);
      if (listed.length === 0) continue;
      const entry = path.join(dir, `${name}.entry.ts`);
      yield* fs.writeFileString(
        entry,
        [
          `import server from ${JSON.stringify(main)};`,
          `import { serverFunction } from "@alchemy.run/convex/ServerRuntime";`,
          ...listed.map(
            (fn, index) =>
              `export const f${index} = serverFunction(server, ${JSON.stringify(id)}, ${JSON.stringify(fn.path)}, import.meta.url);`,
          ),
          "",
        ].join("\n"),
      );
      const output = yield* Bundle.build(
        {
          input: entry,
          platform: node ? "node" : "browser",
          // Node.js modules stay imports: Convex refuses them in the default runtime.
          external: [/^convex(\/|$)/, /^node:/, ...builtinModules],
          plugins: node ? [] : [nodeFilesLeftOut()],
          // Convex's default runtime has no `import.meta`. The push replaces `import.meta.url`.
          transform: { define: { "import.meta.env": "undefined" } },
          resolve: {
            conditionNames: ["convex", node ? "node" : "browser", "module", "import", "default"],
          },
        },
        { format: "esm", dir, entryFileNames: `${name}-[hash].js`, codeSplitting: false },
      );
      const file = path.resolve(dir, output.files[0].path);
      const exports: Record<string, unknown> = yield* Effect.promise(
        () => import(pathToFileURL(file).href),
      );
      functions.push(...Object.values(exports).filter(isServedFunction));
    }

    yield* Functions(`${id}Functions`, {
      ...target.value,
      functions,
      ...(props.schema === undefined ? {} : { schema: props.schema }),
      ...(props.crons === undefined ? {} : { crons: props.crons }),
      ...(props.http === undefined ? {} : { http: props.http }),
      ...(props.components === undefined ? {} : { components: props.components }),
      env: { ...props.env, ...env },
    });
  }).pipe(Effect.orDie);
