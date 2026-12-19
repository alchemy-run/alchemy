import { createHash } from "node:crypto";
import { builtinModules } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as Bundle from "alchemy/Bundle";
import * as Output from "alchemy/Output";
import { Self } from "alchemy/Self";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Redacted from "effect/Redacted";
import type * as rolldown from "rolldown";
import type { AnyComponent } from "../../Component.ts";
import { Functions } from "../../Functions.ts";
import { FunctionSource, type ServedFunction } from "../../Serve.ts";
import { type Server, type ServerProps, ServerTarget } from "../../ServerResource.ts";
import { InvalidConvexProject } from "../bundle/errors.ts";
import { siteUrlOf } from "../deployment.ts";
import type { DefinitionProps, Registration } from "./definition.ts";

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
  props: ServerProps,
  registration: Registration,
  env: Record<string, Output.Output<string | Redacted.Redacted<string>>>,
): Effect.Effect<void, never, any> =>
  Effect.gen(function* () {
    const target = yield* Effect.serviceOption(ServerTarget);
    if (Option.isNone(target)) {
      return yield* Effect.die(
        new InvalidConvexProject({
          path: "target",
          message: `The Convex.Server "${id}" has nowhere to deploy. Use \`server.deploy({ deployment })\` or provide the target with \`Convex.deployTo\`.`,
        }),
      );
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const source = registration.source;
    if (!source?.main) return yield* Effect.die(new Error(`Missing main for "${id}".`));
    const main = fileURLToPath(source.main);
    // The id names the folder only in part: it may hold any character, and two namespaces may share it.
    const folder = `${id.replace(/[^A-Za-z0-9_-]/g, "_")}-${createHash("sha256").update(main).digest("hex").slice(0, 8)}`;
    const dir = path.join(yield* packageRoot(path.dirname(main)), ".alchemy", "convex", folder);
    yield* fs.remove(dir, { recursive: true, force: true });
    yield* fs.makeDirectory(dir, { recursive: true });

    // Each part has its own module paths and its own unbuilt handler Layer.
    // Keep the declarations together in one bundle per runtime.
    const parts: {
      owner: DefinitionProps;
      mount: string[];
      live: Registration;
      functions: ServedFunction[];
    }[] = [];
    const collect = (owner: DefinitionProps, live: Registration, mount: string[]) => {
      const functions: ServedFunction[] = [];
      parts.push({ owner, mount, live, functions });
      const components: AnyComponent[] = [];
      for (const child of owner.components ?? []) {
        if ("from" in child) {
          components.push(child);
          continue;
        }
        const implementation = live.children.get(child.name);
        if (!implementation) throw new Error(`Missing Layer for component "${child.name}".`);
        const part = collect(child, implementation, [...mount, child.name]);
        components.push({
          name: child.name,
          schema: child.schema,
          crons: child.crons,
          http: child.http,
          httpPrefix: child.httpPrefix,
          env: child.env,
          ...part,
        });
      }
      return { functions, components };
    };
    const { functions, components } = collect(props, registration, []);
    for (const { name, node } of RUNTIMES) {
      const lines = [
        `import live, { ${JSON.stringify(source.exportName ?? id)} as server } from ${JSON.stringify(main)};`,
        'import { serverFunctions } from "@alchemy.run/convex/ServerRuntime";',
      ];
      const listed = [];
      for (const [index, part] of parts.entries()) {
        const fns = part.owner.functions.filter((fn) => (fn.runtime === "node") === node);
        if (!fns.length) continue;
        lines.push(
          `const register${index} = serverFunctions(server, live, ${JSON.stringify(part.mount)});`,
        );
        for (const fn of fns) {
          const exportName: string = `f${listed.length}`;
          listed.push({ part, fn, exportName });
          lines.push(`export const ${exportName} = register${index}(${JSON.stringify(fn.path)});`);
        }
      }
      if (!listed.length) continue;
      const entry = path.join(dir, `${name}.entry.ts`);
      yield* fs.writeFileString(entry, lines.join("\n"));
      const output = yield* Bundle.build(
        {
          input: entry,
          platform: node ? "node" : "browser",
          // Node.js modules stay imports: Convex refuses them in the default runtime.
          external: [/^convex(\/|$)/, /^node:/, ...builtinModules],
          plugins: node ? [] : [nodeFilesLeftOut()],
          // Convex's default runtime has no `import.meta`.
          transform: { define: { "import.meta.env": "undefined" } },
          resolve: {
            conditionNames: ["convex", node ? "node" : "browser", "module", "import", "default"],
          },
        },
        { format: "esm", dir, entryFileNames: `${name}.js`, codeSplitting: false },
      );
      const file = path.resolve(dir, output.files[0].path);
      // The push takes each function by its export, with the stack's own declaration.
      for (const { part, fn, exportName } of listed) {
        part.functions.push({
          [FunctionSource]: {
            main: file,
            runtime: node ? "node" : "default",
            fn,
            exportName,
            layer: part.live.handlers,
          },
        });
      }
    }

    const pushed = yield* Functions(`${id}Functions`, {
      ...target.value,
      functions,
      ...(props.schema === undefined ? {} : { schema: props.schema }),
      ...(props.crons === undefined ? {} : { crons: props.crons }),
      ...(props.http === undefined ? {} : { http: props.http }),
      components,
      env: { ...props.env, ...env },
    });
    // The server's URLs depend on the push, so whatever reads them waits for it.
    const server = yield* Self<Server>("Convex.Server");
    yield* server.bind("Push", {
      url: pushed.url,
      siteUrl: Output.map(pushed.url, siteUrlOf),
    });
  }).pipe(Effect.orDie);
