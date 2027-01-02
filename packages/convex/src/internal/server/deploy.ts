import { createHash } from "node:crypto";
import { builtinModules } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as Bundle from "alchemy/Bundle";
import { resolveMainPath } from "alchemy/Bundle/TempRoot";
import * as Output from "alchemy/Output";
import { Self } from "alchemy/Self";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import type * as Redacted from "effect/Redacted";
import type * as rolldown from "rolldown";
import type { AnyComponent } from "../../Component.ts";
import { isNodeHandler } from "../../Function.ts";
import type { HttpSource } from "../../Http.ts";
import { FunctionSource, isServedFunction, type ServedFunction } from "../../Serve.ts";
import { type Server, type ServerProps, ServerTarget } from "../../ServerResource.ts";
import { InvalidConvexProject } from "../bundle/errors.ts";
import { readDeclarationKey } from "../declare.ts";
import { siteUrlOf } from "../deployment.ts";
import { mountPath } from "../layers/modules.ts";
import { push } from "../serverPush.ts";
import type {
  DeclaredFunction,
  Definition,
  Owner,
  Registration,
  ServerFunction,
} from "./definition.ts";

const isDeclaration = (fn: ServerFunction): fn is DeclaredFunction => !isServedFunction(fn);

const LEFT_OUT = "\0convex-node-file:";

/**
 * In the bundle for the default runtime, a file with a Node.js handler becomes
 * a module whose every export is an empty Layer. Its Node.js code stays out.
 */
const nodeFilesLeftOut = (
  nodeFiles: ReadonlyMap<string, string>,
  path: Path.Path,
): rolldown.Plugin => ({
  name: "convex-node-files",
  async resolveId(source, importer, options) {
    if (importer === undefined || importer.startsWith(LEFT_OUT)) return null;
    const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
    // The bundler can give a Windows path with forward slashes.
    const file = resolved === null ? "" : path.normalize(resolved.id);
    return nodeFiles.has(file) ? { id: LEFT_OUT + file } : null;
  },
  async load(id) {
    if (!id.startsWith(LEFT_OUT)) return null;
    const file = id.slice(LEFT_OUT.length);
    const layer = await this.resolve("effect/Layer", file);
    // The deploy already imported the file through the server, so this is cheap.
    const exports = Object.entries(await import(pathToFileURL(file).href));
    const other = exports.find(([, value]) => !Layer.isLayer(value));
    if (other)
      throw new InvalidConvexProject({
        path: "main",
        message: `${file} runs in Node.js, because it implements "${nodeFiles.get(file)}". Such a file can export only Layers. Move "${other[0]}" to another file.`,
      });
    return [
      `import { empty } from ${JSON.stringify(layer?.id ?? "effect/Layer")};`,
      ...exports.map(([name]) =>
        name === "default" ? "export default empty;" : `export const ${name} = empty;`,
      ),
    ].join("\n");
  },
});

/** Convex's default runtime has `AsyncLocalStorage`, and its bundler supplies the module. */
const NODE_MODULE = /^node:(?!async_hooks$)/;

/** Convex's bundler sees only the generated file, so name the file that imports a Node.js module. */
const nodeImportsRefused = (): rolldown.Plugin => {
  const importers = new Map<string, string>();
  return {
    name: "convex-node-imports",
    async resolveId(source, importer, options) {
      const id = builtinModules.includes(source) ? `node:${source}` : source;
      if (importer === undefined || !NODE_MODULE.test(id)) return null;
      // A package such as `events` can take the place of the module.
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (resolved !== null && !resolved.external) return resolved;
      importers.set(id, importer);
      return { id, external: true };
    },
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        const id = output.type === "chunk" && output.imports.find((name) => importers.has(name));
        if (id)
          throw new InvalidConvexProject({
            path: "main",
            message: `${importers.get(id)} imports "${id}", which Convex's default runtime does not have. To run an action in Node.js, provide \`{ main: import.meta.url, runtime: "node", handler }\` from a file that holds only its Layer. If this file already does, the app imports it but uses another implementation of that action: remove the import.`,
          });
      }
    },
  };
};

/** What one of the plugins above threw, without the bundler's report around it. */
const refusalIn = (error: Bundle.BundleError) => {
  const { cause } = error;
  const errors: readonly unknown[] =
    Predicate.hasProperty(cause, "errors") && Array.isArray(cause.errors) ? cause.errors : [];
  return errors.find((reason) => reason instanceof InvalidConvexProject) ?? error;
};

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

/** TypeScript accepts a Layer that implements more than the lists have, and Convex would never get the rest. */
const refuseUnlisted = (owner: Definition, context: Context.Context<unknown>) => {
  const listed = [
    ...owner.functions.map((fn) => (isServedFunction(fn) ? fn[FunctionSource].fn : fn)),
    ...(Array.isArray(owner.http) ? owner.http : []),
    ...(owner.components ?? []).map((child) =>
      "from" in child ? undefined : ("definition" in child ? child.definition : child).registration,
    ),
  ];
  const keys = new Set(listed.map((entry) => (Context.isKey(entry) ? entry.key : undefined)));
  const missing = [...context.mapUnsafe.keys()].flatMap((key) => {
    const declaration = keys.has(key) ? undefined : readDeclarationKey(key);
    return declaration ? [`"${declaration.name}" to \`${declaration.list}\``] : [];
  });
  return missing.length === 0
    ? Effect.void
    : Effect.die(
        new InvalidConvexProject({
          path: "make",
          message: `"${owner.name}" does not list everything that its Layers implement. Add ${new Intl.ListFormat("en").format(missing)}, or remove the extra Layers.`,
        }),
      );
};

// Each component is imported directly, even when two components use the same function paths.
const bundleOwner = Effect.fn(function* (
  dir: string,
  prefix: string,
  owner: Definition,
  live: Registration,
  context: Context.Context<unknown>,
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
  const exports = yield* Effect.promise(() => import(source.main));
  // A name (e.g. "archive") need not be the name of the export ("Archive").
  const declaration = Object.entries(exports).find(
    ([, value]) =>
      Predicate.hasProperty(value, "registration") && value.registration === owner.registration,
  )?.[0];
  if (!declaration)
    return yield* Effect.die(
      new InvalidConvexProject({
        path: "make",
        message: `${fileName} does not export "${owner.name}". Export the server or component by name from the file that calls its \`make\`.`,
      }),
    );
  // Convex loads the file, so it runs the default export whatever the stack provides.
  const served: Layer.Layer<Owner<string, readonly ServerFunction[]>> | undefined = exports.default;
  if (!served)
    return yield* Effect.die(
      new InvalidConvexProject({
        path: "make",
        message: `${fileName} has no default export. Export the Layer that \`make\` returns for "${owner.name}" as the default.`,
      }),
    );
  if ((yield* Effect.provide(owner.registration, served)) !== live)
    return yield* Effect.die(
      new InvalidConvexProject({
        path: "make",
        message: `${fileName} has another Layer for "${owner.name}" as its default export, and Convex would run that one. Provide the default export, or make this Layer the default export of its own file.`,
      }),
    );
  const nodeFiles = new Map<string, string>();
  const inNode = new Set<DeclaredFunction>();
  for (const fn of declarations) {
    const service = Context.getOrUndefined(context, fn);
    if (!isNodeHandler(service)) continue;
    nodeFiles.set(yield* resolveMainPath(service.main), fn.path);
    inNode.add(fn);
  }
  for (const { name, node } of RUNTIMES) {
    const fns = declarations.filter((fn) => inNode.has(fn) === node);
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
        external: node
          ? [/^convex(\/|$)/, /^node:/, ...builtinModules]
          : [/^convex(\/|$)/, /^(node:)?async_hooks$/],
        plugins: node ? [] : [nodeFilesLeftOut(nodeFiles, path), nodeImportsRefused()],
        // Convex's default runtime has no `import.meta`.
        transform: { define: { "import.meta.env": "undefined" } },
        resolve: {
          conditionNames: ["convex", node ? "node" : "browser", "module", "import", "default"],
        },
      },
      { format: "esm", dir, entryFileNames: `${prefix}-${name}.js`, codeSplitting: false },
    ).pipe(Effect.mapError(refusalIn));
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
  props: ServerProps & Definition,
  registration: Registration,
  env: Record<string, Output.Output<string | Redacted.Redacted<string>>>,
): Effect.Effect<void, never, any> =>
  Effect.gen(function* () {
    const id = props.name;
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
          owner: Definition,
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
            yield* refuseUnlisted(owner, context);
            const prefix = mount
              ? createHash("sha256").update(mount).digest("hex").slice(0, 16)
              : "app";
            const { functions, http } = yield* bundleOwner(dir, prefix, owner, live, context).pipe(
              Effect.orDie,
            );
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
