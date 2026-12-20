import { createHash } from "node:crypto";
import { builtinModules } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as Bundle from "alchemy/Bundle";
import * as Output from "alchemy/Output";
import { Self } from "alchemy/Self";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import type * as Redacted from "effect/Redacted";
import type * as rolldown from "rolldown";
import type { AnyComponent } from "../../Component.ts";
import type { HttpSource } from "../../Http.ts";
import { FunctionSource, isServedFunction, type ServedFunction } from "../../Serve.ts";
import { type Server, type ServerProps, ServerTarget } from "../../ServerResource.ts";
import { InvalidConvexProject } from "../bundle/errors.ts";
import { siteUrlOf } from "../deployment.ts";
import { mountPath } from "../layers/modules.ts";
import { push } from "../serverPush.ts";
import type {
  DefinitionProps,
  Registration,
  DeclaredFunction,
  ServerFunction,
} from "./definition.ts";

const isDeclaration = (fn: ServerFunction): fn is DeclaredFunction => !isServedFunction(fn);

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

// Each component is imported directly, even when two components use the same function paths.
const bundleOwner = Effect.fn(function* (
  dir: string,
  prefix: string,
  owner: DefinitionProps,
  live: Registration,
  rootExport?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const functions = owner.functions.filter(isServedFunction);
  const declarations = owner.functions.filter(isDeclaration);
  let http: HttpSource | undefined = owner.http && "main" in owner.http ? owner.http : undefined;
  const generateHttp = owner.http !== undefined && http === undefined;
  if (!declarations.length && !generateHttp) return { functions, http };
  const { source } = live;
  if (!source.main)
    return yield* Effect.die(new Error("A Convex component needs main: import.meta.url."));
  const fileName = fileURLToPath(source.main);
  // A component's mount name (e.g. "archive") need not be its export ("Archive").
  const declaration =
    source.exportName ??
    rootExport ??
    Object.entries(yield* Effect.promise(() => import(source.main))).find(
      ([, value]) => value === owner,
    )?.[0];
  if (!declaration)
    return yield* Effect.die(
      new Error(`Export the component declaration by name from ${fileName}.`),
    );
  for (const { name, node } of RUNTIMES) {
    const fns = declarations.filter((fn) => (fn.runtime === "node") === node);
    const includeHttp = !node && generateHttp;
    if (!fns.length && !includeHttp) continue;
    const lines = [
      `import live, { ${JSON.stringify(declaration)} as owner } from ${JSON.stringify(fileName)};`,
      'import { serverFunctions, serverHttp } from "@alchemy.run/convex/ServerRuntime";',
      ...(includeHttp ? ["export const http = serverHttp(owner, live);"] : []),
      ...(fns.length ? ["const register = serverFunctions(owner, live);"] : []),
      ...fns.map((fn, i) => `export const f${i} = register(${JSON.stringify(fn.path)});`),
    ];
    const entry = path.join(dir, `${prefix}-${name}.entry.ts`);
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
      { format: "esm", dir, entryFileNames: `${prefix}-${name}.js`, codeSplitting: false },
    );
    const file = path.resolve(dir, output.files[0].path);

    if (includeHttp) http = { main: file, exportName: "http", layer: live.handlers };
    for (const [i, fn] of fns.entries()) {
      functions.push({
        [FunctionSource]: {
          main: file,
          runtime: name,
          fn,
          exportName: `f${i}`,
          layer: live.handlers,
        },
      });
    }
  }

  return { functions, http };
});

/**
 * Bundle each implementation from its own module so a component never
 * has to load its parent to find its handlers.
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

    const pushed = yield* push(`${id}Push`, (build) =>
      Effect.gen(function* () {
        type Part = {
          functions: ServedFunction[];
          http: HttpSource | undefined;
          components: AnyComponent[];
        };
        // The module and its children are fixed by make(). The parent supplies
        // the mount name, route prefix and env separately for each installation.
        const prepared = new Map<Registration, Part>();
        const collect = (
          owner: DefinitionProps,
          live: Registration,
          mount?: string,
        ): Effect.Effect<Part, never, FileSystem.FileSystem | Path.Path> =>
          Effect.gen(function* () {
            const cached = prepared.get(live);
            if (cached) return cached;
            const components: AnyComponent[] = [];
            const context = yield* build(
              live.handlers,
              owner.functions.filter(isDeclaration).map((fn) => ({ fn, owner: mount })),
            );
            const prefix = mount
              ? createHash("sha256").update(mount).digest("hex").slice(0, 16)
              : "app";
            const { functions, http } = yield* bundleOwner(
              dir,
              prefix,
              owner,
              live,
              mount === undefined ? id : undefined,
            ).pipe(Effect.orDie);
            // Select a stable bundle path when several names use the same implementation.
            const children = (owner.components ?? []).toSorted((a, b) =>
              Order.String(a.name, b.name),
            );
            for (const child of children) {
              if ("from" in child) {
                components.push(child);
                continue;
              }
              const name = mountPath(mount, child.name);
              const declaration = "definition" in child ? child.definition : child;
              const implementation = Context.getOrUndefined(context, declaration.registration);
              if (!implementation)
                return yield* Effect.die(new Error(`Missing Layer for component "${name}".`));
              const part = yield* collect(declaration, implementation, name);
              components.push({
                name: child.name,
                schema: declaration.schema,
                crons: declaration.crons,
                httpPrefix: child.httpPrefix,
                env: child.env,
                ...part,
              });
            }
            const part = { functions, http, components };
            prepared.set(live, part);
            return part;
          });
        const { functions, http, components } = yield* collect(props, registration);
        return {
          ...target.value,
          functions,
          ...(props.auth !== undefined && { auth: props.auth }),
          ...(props.authKit !== undefined && { authKit: props.authKit }),
          ...(props.bundler !== undefined && { bundler: props.bundler }),
          ...(props.node !== undefined && { node: props.node }),
          ...(props.memo !== undefined && { memo: props.memo }),
          ...(props.skipLargeIndexesCheck !== undefined && {
            skipLargeIndexesCheck: props.skipLargeIndexesCheck,
          }),
          ...(props.allowUnstagingSchema !== undefined && {
            allowUnstagingSchema: props.allowUnstagingSchema,
          }),
          ...(props.schema === undefined ? {} : { schema: props.schema }),
          ...(props.crons === undefined ? {} : { crons: props.crons }),
          ...(http === undefined ? {} : { http }),
          components,
          env: { ...props.env, ...target.value.env, ...env },
        };
      }).pipe(Effect.orDie),
    );
    // The server's URLs depend on the push, so whatever reads them waits for it.
    const server = yield* Self<Server>("Convex.Server");
    yield* server.bind("Push", {
      url: pushed.url,
      siteUrl: Output.map(pushed.url, siteUrlOf),
    });
  }).pipe(Effect.orDie);
