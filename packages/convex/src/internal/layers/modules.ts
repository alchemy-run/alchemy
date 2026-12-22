/**
 * Build the Convex entry points for a list of served functions. A function's
 * path determines its Convex module. Its source export determines what to
 * bundle. Components have their own paths, tables and schedules.
 */
import { resolveMainPath } from "alchemy/Bundle/TempRoot";
import type { AuthConfig } from "convex/server";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as FileSystem from "effect/FileSystem";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import type {
  AnyComponent,
  ComponentProps,
  LocalComponentProps,
  MountProps,
} from "../../Component.ts";
import { type CronJobSpec, cronJobSpecs } from "../../CronJob.ts";
import type { FunctionKind } from "../../Function.ts";
import type { HttpSource } from "../../Http.ts";
import {
  type FunctionEntry,
  FunctionSource,
  isServedFunction,
  type ServedFunction,
} from "../../Serve.ts";
import { schema as schemaOf, type SchemaInput } from "../../Table.ts";
import { InvalidConvexProject } from "../bundle/errors.ts";
import type { BuildOptions } from "../bundle/projectConfig.ts";
import { type GlueModule, IDENTIFIER, isModuleName, RESERVED_MODULES, splitPath } from "./glue.ts";

/** The source file and the export of a served function or HTTP router. */
interface SourceExport {
  readonly main: string;
  readonly name: string;
}

export interface FunctionSpec extends SourceExport {
  readonly path: string;
  readonly kind: FunctionKind;
}

interface ModuleSpec {
  /** The prefix before the colon, such as `stats/channels`. */
  readonly module: string;
  readonly node: boolean;
  readonly functions: ReadonlyArray<FunctionSpec>;
}

/**
 * What the app and a component that the app defines both hold: files of
 * functions, tables, jobs, routes and components.
 */
interface PartSpec {
  readonly modules: ReadonlyArray<ModuleSpec>;
  readonly schema?: {
    readonly tables: ReadonlyArray<string>;
    /** The schema as Convex exports it: the text that the backend reads from a schema module. */
    readonly exported: string;
  };
  readonly crons?: { readonly jobs: ReadonlyArray<CronJobSpec> };
  readonly http?: SourceExport;
  readonly components?: ReadonlyArray<ComponentSpec>;
}

/** A component from a package: its name and the import specifier of its definition. */
interface PackageComponentSpec extends ComponentProps {
  readonly name: string;
}

/** A component that the app defines: its name and what it holds. */
interface LocalComponentSpec extends PartSpec, MountProps {
  readonly name: string;
}

/** A component that the app mounts. */
export type ComponentSpec = PackageComponentSpec | LocalComponentSpec;

/** Whether the app defines the component, and Alchemy writes its modules. */
const isLocalSpec = (component: ComponentSpec): component is LocalComponentSpec =>
  "modules" in component;

/**
 * The folder of a component that the app defines, seen from the functions
 * folder of the app. Convex names a component definition in a push by this
 * path. `mount` has the names of the components around it, such as
 * `shop/audit`.
 */
const localDefinitionPath = (mount: string) => `../components/${mount}`;

/** The mount path of the component `name` inside `owner`, or inside the app. */
export const mountPath = (owner: string | undefined, name: string) =>
  owner === undefined ? name : `${owner}/${name}`;

/** What a deploy learns about the app. Plain data, so it can be a resource prop. */
export interface AppSpec extends PartSpec, BuildOptions {
  readonly auth?: AuthConfig;
}

/** What the app and a local component have in common. */
type PartInput = Omit<LocalComponentProps<ReadonlyArray<ServedFunction>>, keyof MountProps>;

/** A component can hold components, so the type of this function cannot come from its body. */
type DescribePart = (
  part: PartInput,
  component?: string,
) => Effect.Effect<PartSpec, InvalidConvexProject, FileSystem.FileSystem | Path.Path>;

/** The app as `Convex.Server` gets it. */
export interface AppInput extends PartInput, BuildOptions {
  /** The auth config, whose values can still be outputs of other resources. Only its presence is read here. */
  readonly auth?: unknown;
}

/**
 * The schema as Convex exports it: the JSON text that the
 * backend reads from a schema module, by a call of `export` on its default
 * export. Convex's types hide that method, so it is looked up here.
 */
const exportedSchema = (definition: object): string => {
  const exported: unknown =
    "export" in definition && typeof definition.export === "function"
      ? definition.export()
      : undefined;
  if (typeof exported !== "string") {
    throw new Error(
      "This version of `convex` gives no exported schema: `defineSchema(...).export()` is not a function that returns text.",
    );
  }
  return exported;
};

const tableNames = (schema: SchemaInput): ReadonlyArray<string> =>
  "tables" in schema ? Object.keys(schema.tables) : schema.map((table) => table.name);

/** The variables that `components` read from the app or component that mounts them. */
const variablesFor = (components: ReadonlyArray<ComponentSpec> = []): ReadonlyArray<string> =>
  [...new Set(components.flatMap(({ env }) => Object.values(env ?? {})))].sort();

/**
 * Check paths and implementations, locate their exports, and keep only plain
 * data in state. `boundTo` names the variables a handler Layer read at deploy.
 */
export const describeModules = Effect.fn(function* (
  app: AppInput,
  boundTo: (served: ServedFunction | HttpSource) => ReadonlyArray<string> = () => [],
) {
  const invalid = (path: string, message: string) => new InvalidConvexProject({ path, message });
  if (
    app.functions.length === 0 &&
    !(app.schema && tableNames(app.schema).length) &&
    !app.crons?.length &&
    !app.components?.length &&
    app.http === undefined &&
    app.auth === undefined
  ) {
    return yield* invalid(
      "functions",
      "`functions` is empty. Supply a served function, table, HTTP routes, auth or a component.",
    );
  }

  // Scope discovery to this app. Different import URLs can resolve to the same file.
  type Source = { real: string; url: URL; names?: Map<unknown, string[]> };
  const sources = new Map<string, Source>();
  const source = Effect.fn(function* (main: string, label: string) {
    const cached = sources.get(main);
    if (cached) return cached;
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const missing = () =>
      invalid(
        main,
        `The main entry of ${label} is ${main}, which is not a file. Pass main: import.meta.url in its source file.`,
      );
    if (!main) return yield* invalid("main", `Pass main: import.meta.url for ${label}.`);
    const url = main.startsWith("file:")
      ? URL.parse(main)
      : yield* path.toFileUrl(path.resolve(main)).pipe(Effect.mapError(missing));
    if (!url) return yield* missing();
    const real = yield* resolveMainPath(main).pipe(Effect.mapError(missing));
    const stat = yield* fs.stat(real).pipe(Effect.mapError(missing));
    if (stat.type !== "File") return yield* missing();
    const entry: Source = { url, real };
    sources.set(main, entry);
    return entry;
  });

  // Different runtimes cannot safely share a source file, even across components.
  const placed = new Map<string, { label: string; node: boolean }>();
  const place = Effect.fn(function* (
    main: string,
    label: string,
    node: boolean,
    target: ServedFunction | HttpSource,
  ) {
    const entry = yield* source(main, label);
    const { real } = entry;
    const sibling = placed.get(real);
    if (sibling !== undefined && sibling.node !== node) {
      return yield* invalid(
        main,
        `The file ${real} holds ${sibling.label} and ${label}, and only one of them runs in Node.js. The bundle of a module holds its whole file, so the code for Node.js would reach the default runtime. Move the Node.js module to a file of its own.`,
      );
    }
    placed.set(real, { label, node });
    // A module that Alchemy generated names its export: importing it would make a second copy of the app.
    const named = isServedFunction(target)
      ? target[FunctionSource].exportName
      : "exportName" in target
        ? target.exportName
        : undefined;
    if (named !== undefined) return { main: real, name: named };
    if (!entry.names) {
      const exports: Readonly<Record<string, unknown>> = yield* Effect.tryPromise({
        try: () => import(entry.url.href),
        catch: () =>
          invalid(
            main,
            `Cannot import ${real} to discover the export of ${label}. Check its imports and module initialization.`,
          ),
      });
      // Index by identity. Multiple names for the selected value are ambiguous.
      entry.names = new Map();
      for (const [name, value] of Object.entries(exports)) {
        const names = entry.names.get(value);
        if (names) names.push(name);
        else entry.names.set(value, [name]);
      }
    }
    const matches = entry.names.get(target) ?? [];
    const [exportName] = matches;
    if (matches.length !== 1 || exportName === undefined || !IDENTIFIER.test(exportName)) {
      return yield* invalid(
        main,
        `${real} must export the selected ${label} exactly once under a valid identifier. Found ${matches.length} matching exports. Export the value itself from the file that supplies main: import.meta.url.`,
      );
    }
    return { main: real, name: exportName };
  });

  /** What Convex makes of a named prop, or the reason why it would refuse it. */
  const evaluated = <A>(prop: string, make: () => A) =>
    Effect.try({
      try: make,
      catch: (cause) =>
        invalid(
          prop,
          `\`${prop}\` cannot be made: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
    });

  /**
   * What the app holds, or the component that the app defines and mounts
   * under the path `component`.
   */
  const describePart: DescribePart = Effect.fn(function* (part, component) {
    const owner = component === undefined ? "" : ` of the component "${component}"`;
    const at = (prop: string) =>
      component === undefined ? prop : `components.${component}.${prop}`;
    const declarations = new Map<string, FunctionEntry>();
    const groups = new Map<string, { module: string; node: boolean; functions: FunctionSpec[] }>();
    for (const served of part.functions) {
      const { main, fn, runtime } = served[FunctionSource];
      const { module, name } = splitPath(fn.path);
      const label = `the module "${module}"${owner}`;
      if (!fn.path.includes(":") || !IDENTIFIER.test(name)) {
        return yield* invalid(
          main,
          `Invalid function path "${fn.path}"${owner}. Use "module:export" with an identifier after the colon.`,
        );
      }
      if (!isModuleName(module)) {
        return yield* invalid(
          main,
          `"${module}" cannot be the name of a Convex module${owner}: use letters, digits, _ and /, and not ${RESERVED_MODULES.join(", ")}, _generated, _deps or a path ending in /schema.`,
        );
      }
      if (declarations.has(fn.path)) {
        return yield* invalid(
          at("functions"),
          `Duplicate function "${fn.path}"${owner}. List each path once.`,
        );
      }
      declarations.set(fn.path, fn);
      const node = runtime === "node";
      if (node && component !== undefined) {
        return yield* invalid(
          main,
          `${label} runs in Node.js, and Convex runs no Node.js code in a component. Move the action to the app.`,
        );
      }
      if (node && fn.kind !== "action") {
        return yield* invalid(
          main,
          `"${fn.path}" is a ${fn.kind}. Convex runs only actions in Node.js.`,
        );
      }
      const group = groups.get(module) ?? { module, node, functions: [] };
      const [other] = group.functions;
      if (other !== undefined && group.node !== node) {
        const [inNode, inDefault] = node ? [fn, other] : [other, fn];
        return yield* invalid(
          main,
          `"${inNode.path}" runs in Node.js and "${inDefault.path}" runs in Convex's default runtime. Convex runs all functions with the same prefix, here "${module}:", in one runtime. Give the Node.js action another prefix, such as "${module}Node:${splitPath(inNode.path).name}".`,
        );
      }
      const where = yield* place(main, `function "${fn.path}"${owner}`, node, served);
      group.functions.push({ path: fn.path, kind: fn.kind, ...where });
      groups.set(module, group);
    }
    const modules = [...groups.values()].sort((a, b) => Order.String(a.module, b.module));
    for (const { functions } of modules) functions.sort((a, b) => Order.String(a.path, b.path));
    let schema: PartSpec["schema"];
    if (part.schema !== undefined) {
      const tables = part.schema;
      const names = tableNames(tables);
      const twice = names.find((name, index) => names.indexOf(name) !== index);
      if (twice !== undefined) {
        return yield* invalid(
          at("schema"),
          `\`schema\`${owner} lists two tables with the name "${twice}". A table has one definition.`,
        );
      }
      schema = {
        tables: names,
        exported: yield* evaluated(at("schema"), () =>
          exportedSchema("tables" in tables ? tables : schemaOf(...tables)),
        ),
      };
    }

    let crons: PartSpec["crons"];
    if (part.crons !== undefined) {
      for (const { name, function: fn } of part.crons) {
        const { path } = fn;
        const target = declarations.get(path);
        // The types of `crons` say the same when `functions` is written next to it.
        if (target === undefined) {
          return yield* invalid(
            at("crons"),
            `The cron job "${name}"${owner} runs "${path}", which is missing from \`functions\`${owner}.`,
          );
        }
        // The type of `Convex.cronJob` says the same for a declaration.
        if (target.kind === "query") {
          return yield* invalid(
            at("crons"),
            `The cron job "${name}"${owner} runs "${path}", which is a query. Convex schedules only mutations and actions.`,
          );
        }
        if (target !== fn) {
          return yield* invalid(
            at("crons"),
            `The cron job "${name}"${owner} refers to a different declaration of "${path}". Use the declaration served in \`functions\`.`,
          );
        }
      }
      // Convex checks the names, and the schedules are mapped to its forms.
      const jobs = part.crons;
      crons = { jobs: yield* evaluated(at("crons"), () => cronJobSpecs(jobs)) };
    }

    const http =
      part.http === undefined
        ? undefined
        : yield* place(part.http.main, `HTTP router${owner}`, false, part.http);
    const components = yield* describeComponents(part.components ?? [], component);

    return {
      modules,
      ...(schema === undefined ? {} : { schema }),
      ...(crons === undefined ? {} : { crons }),
      ...(http === undefined ? {} : { http }),
      ...(components.length === 0 ? {} : { components }),
    };
  });

  const describeComponents = Effect.fn(function* (
    inputs: ReadonlyArray<AnyComponent>,
    parent: string | undefined,
  ) {
    const components: Array<ComponentSpec> = [];
    const mountNames = new Set<string>();
    const prefixes = new Map<string, string>();
    for (const input of inputs) {
      const { name, httpPrefix } = input;
      const mount = mountPath(parent, name);
      if (mountNames.has(name)) {
        return yield* invalid(
          "components",
          `Two components have the mount name "${mount}". Give each component a unique name.`,
        );
      }
      mountNames.add(name);
      if (httpPrefix !== undefined) {
        if (!httpPrefix.startsWith("/")) {
          return yield* invalid(
            `components.${mount}.httpPrefix`,
            `"${httpPrefix}" must start with "/".`,
          );
        }
        // Convex mounts by the prefix with a slash at its end, and the last component of one mount wins.
        const address = httpPrefix.endsWith("/") ? httpPrefix : `${httpPrefix}/`;
        const sibling = prefixes.get(address);
        if (sibling !== undefined) {
          return yield* invalid(
            `components.${mount}.httpPrefix`,
            `The components "${sibling}" and "${mount}" have the same address, "${httpPrefix}". Give each component its own \`httpPrefix\`.`,
          );
        }
        prefixes.set(address, mount);
      }
      if ("functions" in input) {
        // Convex's rule for the name of a component. It is also the name of a folder.
        if (!COMPONENT_NAME.test(name)) {
          return yield* invalid(
            "components",
            `"${name}" cannot be the name of a component: use letters, digits and _.`,
          );
        }
        if (input.functions.length === 0 && !input.http && !input.components?.length) {
          return yield* invalid(
            `components.${mount}.functions`,
            `The component "${mount}" has no functions. List at least one served function.`,
          );
        }
        if (input.http && httpPrefix === undefined) {
          return yield* invalid(
            `components.${mount}.httpPrefix`,
            `The component "${mount}" has HTTP routes and no address. Give it an \`httpPrefix\` such as "/${name}".`,
          );
        }
        const part = yield* describePart(input, mount);
        // Its own variables, and the ones that it hands to the components inside it.
        const passed = [
          ...input.functions.flatMap(boundTo),
          ...(input.http ? boundTo(input.http) : []),
          ...variablesFor(part.components),
        ];
        const env = {
          ...Object.fromEntries(passed.map((variable) => [variable, variable])),
          ...input.env,
        };
        components.push({
          name,
          ...part,
          ...(httpPrefix === undefined ? {} : { httpPrefix }),
          ...(Object.keys(env).length === 0 ? {} : { env }),
        });
        continue;
      }
      const { from, env } = input;
      if (from.startsWith(".") || from.startsWith("/")) {
        return yield* invalid(
          "components",
          `The component "${name}" comes from "${from}". Name it by the import specifier of a package, such as "@convex-dev/rate-limiter/convex.config". For a component of the app, pass \`functions\` and \`schema\` to \`Convex.Component\`.`,
        );
      }
      const { real } = yield* source(input.main, `component "${name}"`);
      components.push({
        name,
        from,
        main: real,
        ...(httpPrefix === undefined ? {} : { httpPrefix }),
        ...(env === undefined ? {} : { env }),
      });
    }
    // The mount name determines identity. Keep list order out of the deployment hash.
    return components.sort((a, b) => Order.String(a.name, b.name));
  });

  const part = yield* describePart(app);

  const memory = app.node?.defaultMemoryMb;
  if (memory !== undefined && !Number.isInteger(memory)) {
    return yield* invalid("node", "`node.defaultMemoryMb` must be an integer.");
  }

  const spec: AppSpec = {
    ...part,
    ...(app.node === undefined ? {} : { node: app.node }),
    ...(app.bundler === undefined ? {} : { bundler: app.bundler }),
  };
  return spec;
});

/** The name of a component: letters, digits and `_`, as Convex asks. */
const COMPONENT_NAME = /^[A-Za-z0-9_]+$/;

export const componentAddress = (path: string) => "./_componentDeps/" + Base64Url.encode(path);

export interface PartGlue {
  readonly modules: ReadonlyArray<GlueModule>;
  readonly mounts: ReadonlyArray<ComponentSpec>;
  readonly dependencies: ReadonlyArray<string>;
}

/** Build each local definition and its import together, after outputs have resolved. */
export const glueOf = Effect.fn(function* (spec: AppSpec) {
  yield* checkAuth(spec.auth);
  const components = new Map<string, PartGlue>();
  const build = (part: AppSpec | LocalComponentSpec, parent?: string): PartGlue => {
    const mounts = part.components ?? [];
    const dependencies: string[] = [];
    const imports = mounts.map((child, index) => {
      if (!isLocalSpec(child)) return `alchemy-component:${index}`;
      const mount = mountPath(parent, child.name);
      const path = localDefinitionPath(mount);
      dependencies.push(path);
      components.set(path, build(child, mount));
      return componentAddress(path);
    });
    const modules = partGlue(part);
    if ("auth" in part && part.auth !== undefined) {
      modules.push({
        module: "auth.config",
        node: false,
        text: `export default ${JSON.stringify({ providers: part.auth.providers })};\n`,
      });
    }
    modules.push(configGlue(mounts, imports, "name" in part ? part : undefined));
    return { modules, mounts, dependencies };
  };
  return { app: build(spec), components };
});

/** Resource outputs resolve at push time. Only public strings belong in the auth module. */
const checkAuth = Effect.fn(function* (auth: AuthConfig | undefined) {
  for (const [index, provider] of (auth?.providers ?? []).entries()) {
    for (const [key, value] of Object.entries(provider)) {
      if (value !== undefined && typeof value !== "string") {
        return yield* new InvalidConvexProject({
          path: `auth.providers[${index}].${key}`,
          message: `Expected a string for auth.providers[${index}].${key}.`,
        });
      }
    }
  }
});

/**
 * `convex.config` of the app, or of the component `self` that the app
 * defines. Convex finds a component only from a static import in this file.
 * Each part declares the variables that it passes to its components, and a
 * component also the ones that it reads.
 */
const configGlue = (
  components: ReadonlyArray<ComponentSpec>,
  imports: ReadonlyArray<string>,
  self?: LocalComponentSpec,
): GlueModule => {
  const variables =
    self === undefined ? variablesFor(components) : Object.keys(self.env ?? {}).sort();
  const object = (entries: ReadonlyArray<readonly [string, string]>) =>
    `{ ${entries.map(([key, code]) => `${JSON.stringify(key)}: ${code}`).join(", ")} }`;
  const options = (component: ComponentSpec) => {
    const bound = Object.entries(component.env ?? {}).map(
      ([key, name]) => [key, `definition.env[${JSON.stringify(name)}]`] as const,
    );
    return object([
      ["name", JSON.stringify(component.name)],
      ...(component.httpPrefix === undefined
        ? []
        : [["httpPrefix", JSON.stringify(component.httpPrefix)] as const]),
      ...(bound.length === 0 ? [] : [["env", object(bound)] as const]),
    ]);
  };
  const define = self === undefined ? "defineApp" : "defineComponent";
  const args = [
    ...(self === undefined ? [] : [JSON.stringify(self.name)]),
    ...(variables.length === 0
      ? []
      : [`{ env: ${object(variables.map((name) => [name, "v.string()"]))} }`]),
  ];
  return {
    module: "convex.config",
    node: false,
    text: [
      `import { ${define} } from "convex/server";`,
      ...(variables.length === 0 ? [] : [`import { v } from "convex/values";`]),
      ...imports.map((source, index) => `import component${index} from ${JSON.stringify(source)};`),
      ``,
      `const definition = ${define}(${args.join(", ")});`,
      ...components.map(
        (component, index) => `definition.use(component${index}, ${options(component)});`,
      ),
      ``,
      `export default definition;`,
      ``,
    ].join("\n"),
  };
};

/**
 * `schema` of the functions folder, from the schema as Convex exports it. The
 * backend evaluates a schema module and calls `export` on its default
 * export. So this module gives the text itself, and imports nothing.
 */
const schemaGlue = (exported: string): GlueModule => ({
  module: "schema",
  node: false,
  text: [
    `// The schema of the app, as Convex exports it. Alchemy made it from the tables at deploy.`,
    `const exported = ${JSON.stringify(exported)};`,
    ``,
    `export default { export: () => exported };`,
    ``,
  ].join("\n"),
});

/** `crons` of the functions folder, from the jobs as data. It imports no file of the app. */
const cronsGlue = (jobs: ReadonlyArray<CronJobSpec>): GlueModule => {
  const line = (job: CronJobSpec) => {
    const tail = `makeFunctionReference(${JSON.stringify(job.path)}), jsonToConvex(${JSON.stringify(job.args)}));`;
    if (job.schedule.type === "cron") {
      return `crons.cron(${JSON.stringify(job.name)}, ${JSON.stringify(job.schedule.cron)}, ${tail}`;
    }
    const { type: _type, ...interval } = job.schedule;
    return `crons.interval(${JSON.stringify(job.name)}, ${JSON.stringify(interval)}, ${tail}`;
  };
  return {
    module: "crons",
    node: false,
    text: [
      `import { cronJobs, makeFunctionReference } from "convex/server";`,
      `import { jsonToConvex } from "convex/values";`,
      ``,
      `const crons = cronJobs();`,
      ...jobs.map(line),
      ``,
      `export default crons;`,
      ``,
    ].join("\n"),
  };
};

const httpGlue = ({ name, main }: SourceExport): GlueModule => ({
  module: "http",
  node: false,
  text: `export { ${name} as default } from ${JSON.stringify(main)};\n`,
});

/**
 * The modules of functions, the schema, the jobs and the routes of the app or of a
 * component. Only listed functions become exports of the generated module.
 */
const partGlue = (spec: PartSpec): GlueModule[] => {
  const modules = spec.modules.map((module): GlueModule => {
    const lines = module.functions.map((fn) => {
      const name = splitPath(fn.path).name;
      const file = JSON.stringify(fn.main);
      return `export { ${fn.name === name ? name : `${fn.name} as ${name}`} } from ${file};`;
    });
    return { module: module.module, node: module.node, text: [...lines, ""].join("\n") };
  });
  return [
    ...modules,
    ...(spec.schema === undefined ? [] : [schemaGlue(spec.schema.exported)]),
    ...(spec.crons === undefined ? [] : [cronsGlue(spec.crons.jobs)]),
    ...(spec.http === undefined ? [] : [httpGlue(spec.http)]),
  ];
};
