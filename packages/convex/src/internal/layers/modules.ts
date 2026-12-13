/**
 * Build the Convex entry points for a list of served functions. A function's
 * path determines its Convex module. Its source export determines what to
 * bundle. Components have their own paths, tables and schedules.
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { type AuthConfig, type AuthValue, isEnvironmentVariable } from "../../AuthConfig.ts";
import type { AnyLocalComponent, Component } from "../../Component.ts";
import { type CronJob, type CronJobSpec, cronJobSpecs } from "../../CronJob.ts";
import type { FunctionKind } from "../../Function.ts";
import { type AnyHttpModule, isHttpModule } from "../../HttpModule.ts";
import { FunctionSource, isServedFunction, type ServedFunction } from "../../Serve.ts";
import { schema as schemaOf, type Table } from "../../Table.ts";
import { InvalidConvexProject } from "../bundle/errors.ts";
import {
  type GlueModule,
  IDENTIFIER,
  isBindingName,
  isModuleName,
  RESERVED_MODULES,
  splitPath,
} from "./glue.ts";

/** An exported implementation and the declaration it serves. */
export interface FunctionSpec {
  readonly path: string;
  readonly kind: FunctionKind;
  readonly main: string;
  readonly name: string;
}

export interface ModuleSpec {
  /** The prefix before the colon, such as `stats/channels`. */
  readonly module: string;
  readonly node: boolean;
  readonly functions: ReadonlyArray<FunctionSpec>;
}

/** Where the class of the HTTP routes is. */
export interface HttpSpec {
  /** The file that exports the class, as an absolute real path. */
  readonly main: string;
  /** The export of `main` that holds the class. */
  readonly name: string;
}

/** `node` of `Convex.Functions`: the `node` object of Convex's `convex.json`. */
export interface NodeOptions {
  /** The Node.js version of the app's Node.js actions, such as `"22"`. */
  readonly nodeVersion?: string;
  /** The memory of a Node.js action, in megabytes. It needs convex 1.51.0 or later. */
  readonly defaultMemoryMb?: number;
  /**
   * The packages that the bundle of a Node.js module leaves out, by name.
   * Convex installs them on the deployment. `"*"` stands for every
   * dependency of the app's `package.json`.
   */
  readonly externalPackages?: ReadonlyArray<string>;
}

/** `bundler` of `Convex.Functions`: the `bundler` object of Convex's `convex.json`. */
export interface BundlerOptions {
  /** Whether the source maps hold the source text. */
  readonly includeSourcesContent?: boolean;
}

/**
 * What the app and a component that the app defines both hold: files of
 * functions, tables and jobs.
 */
export interface PartSpec {
  readonly modules: ReadonlyArray<ModuleSpec>;
  readonly schema?: {
    readonly tables: ReadonlyArray<string>;
    /** The schema as Convex exports it: the text that the backend reads from a schema module. */
    readonly exported: string;
  };
  readonly crons?: { readonly jobs: ReadonlyArray<CronJobSpec> };
}

/** A component from a package: its name and the import specifier of its definition. */
export interface PackageComponentSpec {
  readonly name: string;
  readonly from: string;
}

/** A component that the app defines: its name and what it holds. */
export interface LocalComponentSpec extends PartSpec {
  readonly name: string;
}

/** A component that the app mounts. */
export type ComponentSpec = PackageComponentSpec | LocalComponentSpec;

/** Whether the app defines the component, and Alchemy writes its modules. */
export const isLocalSpec = (component: ComponentSpec): component is LocalComponentSpec =>
  "modules" in component;

/**
 * The folder of a component that the app defines, seen from the functions
 * folder of the app. Convex names a component definition in a push by this
 * path.
 */
export const localDefinitionPath = (name: string) => `../components/${name}`;

/** What a deploy learns about the app. Plain data, so it can be a resource prop. */
export interface AppSpec extends PartSpec {
  readonly http?: HttpSpec;
  readonly auth?: AuthConfig;
  readonly components?: ReadonlyArray<ComponentSpec>;
  readonly node?: NodeOptions;
  readonly bundler?: BundlerOptions;
}

export interface FunctionInput {
  readonly served: ServedFunction;
  /** Function paths provided by this implementation's Layer at deploy. */
  readonly implemented: ReadonlyArray<string>;
}

/** The functions, tables and jobs of the app or a local component. */
export interface PartInput {
  readonly functions: ReadonlyArray<FunctionInput>;
  readonly schema?: ReadonlyArray<Table<any, any, any>> | undefined;
  readonly crons?: ReadonlyArray<CronJob> | undefined;
}

/** A mounted component, including the functions its Layers implement for a local component. */
export type ComponentInput =
  | { readonly component: Component<unknown> }
  | { readonly component: AnyLocalComponent; readonly part: PartInput };

/** The app as `Convex.Functions` gets it. */
export interface AppInput extends PartInput {
  readonly http?: AnyHttpModule | undefined;
  /** The auth config, whose values can still be outputs of other resources. Only its presence is read here. */
  readonly auth?: unknown;
  readonly components?: ReadonlyArray<ComponentInput> | undefined;
  readonly node?: NodeOptions | undefined;
  readonly bundler?: BundlerOptions | undefined;
}

const KEY_PREFIX = "Convex.Function/";

/** The function paths among the keys of a built Layer's context. */
export const implementedPaths = (keys: Iterable<string>): ReadonlyArray<string> =>
  [...keys].filter((key) => key.startsWith(KEY_PREFIX)).map((key) => key.slice(KEY_PREFIX.length));

/**
 * The schema of `tables` as Convex exports it: the JSON text that the
 * backend reads from a schema module, by a call of `export` on its default
 * export. Convex's types hide that method, so it is looked up here.
 */
export const exportedSchema = (tables: ReadonlyArray<Table<any, any, any>>): string => {
  const definition: object = schemaOf(...tables);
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

/** Find the declaring package without walking into or hashing an unrelated root. */
export const packageDirOf = Effect.fn(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let dir = path.dirname(file);
  while (path.dirname(dir) !== dir) {
    if (yield* fs.exists(path.join(dir, "package.json"))) return dir;
    dir = path.dirname(dir);
  }
  return yield* new InvalidConvexProject({
    path: file,
    message: "Cannot find a package.json above " + file + ". Pass rootDir explicitly.",
  });
});

/** Check paths and implementations, locate their exports, and keep only plain data in state. */
export const describeModules = Effect.fn(function* (app: AppInput) {
  const invalid = (path: string, message: string) => new InvalidConvexProject({ path, message });
  if (
    app.functions.length === 0 &&
    [app.schema, app.crons, app.http, app.auth, app.components].every((prop) => prop === undefined)
  ) {
    return yield* invalid(
      "functions",
      "`functions` is empty. Supply a served function, schema, cron jobs, HTTP routes, auth or components.",
    );
  }

  // Different runtimes cannot safely share a source file, even across components.
  const placed = new Map<string, { label: string; node: boolean }>();
  const place = Effect.fn(function* (
    main: string,
    label: string,
    node: boolean,
    target: ServedFunction | AnyHttpModule,
  ) {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const missing = () =>
      invalid(
        main,
        `The main entry of ${label} is ${main}, which is not a file. Pass main: import.meta.url in the file that exports it.`,
      );
    const url = main.startsWith("file:")
      ? URL.parse(main)
      : yield* path.toFileUrl(path.resolve(main)).pipe(Effect.mapError(missing));
    if (!url) return yield* missing();
    const file = yield* path.fromFileUrl(url).pipe(Effect.mapError(missing));
    const real = yield* fs.realPath(file).pipe(Effect.mapError(missing));
    const stat = yield* fs.stat(real).pipe(Effect.mapError(missing));
    if (stat.type !== "File") return yield* missing();
    const sibling = placed.get(real);
    if (sibling !== undefined && sibling.node !== node) {
      return yield* invalid(
        main,
        `The file ${real} holds ${sibling.label} and ${label}, and only one of them runs in Node.js. The bundle of a module holds its whole file, so the code for Node.js would reach the default runtime. Move the Node.js module to a file of its own.`,
      );
    }
    placed.set(real, { label, node });
    const exports: Readonly<Record<string, unknown>> = yield* Effect.tryPromise({
      try: () => import(url.href),
      catch: () =>
        invalid(
          main,
          `Cannot import ${file} to discover the export of ${label}. Check its imports and module initialization.`,
        ),
    });
    const entries = Object.entries(exports);
    const exact = entries.filter(([, value]) => value === target);
    // A loader can evaluate the file again. Only use an unambiguous match.
    const matches =
      exact.length > 0
        ? exact
        : entries.filter(([, value]) => {
            if (isHttpModule(target)) return isHttpModule(value);
            if (!isServedFunction(value)) return false;
            const left = target[FunctionSource];
            const right = value[FunctionSource];
            return (
              left.fn.path === right.fn.path &&
              left.fn.kind === right.fn.kind &&
              left.fn.internal === right.fn.internal &&
              left.runtime === right.runtime
            );
          });
    const exportName = matches[0]?.[0];
    if (matches.length !== 1 || exportName === undefined || !IDENTIFIER.test(exportName)) {
      return yield* invalid(
        main,
        `${file} must export ${label} once under a valid identifier. Found ${matches.length} matches. Pass main: import.meta.url in the file that exports it.`,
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
   * The modules, the schema and the jobs of the app, or of the component
   * that the app defines under the name `component`.
   */
  const describePart = Effect.fn(function* (part: PartInput, component?: string) {
    const owner = component === undefined ? "" : ` of the component "${component}"`;
    const at = (prop: string) =>
      component === undefined ? prop : `components.${component}.${prop}`;
    const kindOf = new Map<string, FunctionKind>();
    const groups = new Map<string, { node: boolean; functions: Array<FunctionSpec> }>();
    for (const { served, implemented } of part.functions) {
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
      if (kindOf.has(fn.path)) {
        return yield* invalid(
          at("functions"),
          `Duplicate function "${fn.path}"${owner}. List each path once.`,
        );
      }
      kindOf.set(fn.path, fn.kind);
      if (!implemented.includes(fn.path)) {
        return yield* invalid(
          main,
          `The Layer for "${fn.path}"${owner} does not implement that function.`,
        );
      }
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
      const group = groups.get(module) ?? { node, functions: [] };
      if (group.node !== node) {
        return yield* invalid(
          main,
          `Functions in ${label} must use the same runtime. Move "${fn.path}" to another module path.`,
        );
      }
      const where = yield* place(main, `function "${fn.path}"${owner}`, node, served);
      group.functions.push({ path: fn.path, kind: fn.kind, ...where });
      groups.set(module, group);
    }
    const modules: Array<ModuleSpec> = [];
    for (const [module, { node, functions }] of groups) {
      functions.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      modules.push({ module, node, functions });
    }

    modules.sort((a, b) => (a.module < b.module ? -1 : a.module > b.module ? 1 : 0));
    let schema: PartSpec["schema"];
    if (part.schema !== undefined) {
      const tables = part.schema;
      const names = tables.map((table) => table.name);
      const twice = names.find((name, index) => names.indexOf(name) !== index);
      if (twice !== undefined) {
        return yield* invalid(
          at("schema"),
          `\`schema\`${owner} lists two tables with the name "${twice}". A table has one definition.`,
        );
      }
      schema = {
        tables: names,
        exported: yield* evaluated(at("schema"), () => exportedSchema(tables)),
      };
    }

    let crons: PartSpec["crons"];
    if (part.crons !== undefined) {
      for (const { name, function: fn } of part.crons) {
        const { path } = fn;
        const kind = kindOf.get(path);
        // The types of `crons` say the same when `functions` is written next to it.
        if (kind === undefined) {
          return yield* invalid(
            at("crons"),
            `The cron job "${name}"${owner} runs "${path}", which is missing from \`functions\`${owner}.`,
          );
        }
        // The type of `Convex.cronJob` says the same for a declaration.
        if (kind === "query") {
          return yield* invalid(
            at("crons"),
            `The cron job "${name}"${owner} runs "${path}", which is a query. Convex schedules only mutations and actions.`,
          );
        }
      }
      // Convex checks the names, and the schedules are mapped to its forms.
      const jobs = part.crons;
      crons = { jobs: yield* evaluated(at("crons"), () => cronJobSpecs(jobs)) };
    }

    const spec: PartSpec = {
      modules,
      ...(schema === undefined ? {} : { schema }),
      ...(crons === undefined ? {} : { crons }),
    };
    return spec;
  });

  const part = yield* describePart(app);

  const http =
    app.http === undefined
      ? undefined
      : yield* place(app.http.main, "the HTTP module", false, app.http);

  const components: Array<ComponentSpec> = [];
  const mountNames = new Set<string>();
  for (const input of app.components ?? []) {
    const { name } = input.component;
    if (mountNames.has(name)) {
      return yield* invalid(
        "components",
        `Two components have the mount name "${name}". Give each component a unique name.`,
      );
    }
    mountNames.add(name);
    if ("part" in input) {
      // Convex's rule for the name of a component. It is also the name of a folder.
      if (!COMPONENT_NAME.test(name)) {
        return yield* invalid(
          "components",
          `"${name}" cannot be the name of a component: use letters, digits and _.`,
        );
      }
      if (input.part.functions.length === 0) {
        return yield* invalid(
          `components.${name}.functions`,
          `The component "${name}" has no functions. List at least one served function.`,
        );
      }
      components.push({ name, ...(yield* describePart(input.part, name)) });
      continue;
    }
    const { from } = input.component;
    if (from.startsWith(".") || from.startsWith("/")) {
      return yield* invalid(
        "components",
        `The component "${name}" comes from "${from}". Name it by the import specifier of a package, such as "@convex-dev/rate-limiter/convex.config". For a component of the app, pass \`functions\` and \`schema\` to \`Convex.Component\`.`,
      );
    }
    components.push({ name, from });
  }

  const memory = app.node?.defaultMemoryMb;
  if (memory !== undefined && !Number.isInteger(memory)) {
    return yield* invalid("node", "`node.defaultMemoryMb` must be an integer.");
  }

  // The mount name determines identity. Keep list order out of the deployment hash.
  components.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const spec: AppSpec = {
    ...part,
    ...(http === undefined ? {} : { http }),
    ...(components.length === 0 ? {} : { components }),
    ...(app.node === undefined ? {} : { node: app.node }),
    ...(app.bundler === undefined ? {} : { bundler: app.bundler }),
  };
  return spec;
});

/** The name of a component: letters, digits and `_`, as Convex asks. */
const COMPONENT_NAME = /^[A-Za-z0-9_]+$/;

/** How a builder names the files that a generated module imports. */
export interface GlueImports {
  /**
   * The import specifier of the file `target` of a class, seen from the
   * generated module `module`. `component` is the name of the component
   * whose folder holds the module, and absent for a module of the app.
   */
  readonly file: (module: string, target: string, component?: string) => string;
  /** The import specifier of the definition of a component that the app defines, seen from `convex.config` of the app. */
  readonly definition: (component: LocalComponentSpec) => string;
}

/** The generated modules of the app and of each component that the app defines. */
export interface Glue {
  /** The modules of the functions folder of the app. */
  readonly app: ReadonlyArray<GlueModule>;
  /** The modules of the folder of each component, with its `convex.config`. */
  readonly components: ReadonlyArray<{
    readonly name: string;
    readonly modules: ReadonlyArray<GlueModule>;
  }>;
}

/**
 * The modules that Alchemy writes for `spec`, after a check of the values
 * that are known only at the push.
 */
export const glueOf = (
  spec: AppSpec,
  imports: GlueImports,
): Effect.Effect<Glue, InvalidConvexProject> =>
  checkAuth(spec.auth).pipe(
    Effect.map((): Glue => ({
      app: moduleGlue(spec, imports),
      components: (spec.components ?? []).filter(isLocalSpec).map((component) => ({
        name: component.name,
        modules: [
          ...partGlue(component, (module, target) => imports.file(module, target, component.name)),
          definitionGlue(component.name),
        ],
      })),
    })),
  );

/** The name of a variable, as it can stand after `process.env.` in a module. */
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Checks the values of the auth config. It runs at the push, when an output
 * of another resource is a value.
 */
const checkAuth = Effect.fn(function* (auth: AuthConfig | undefined) {
  for (const [index, provider] of (auth?.providers ?? []).entries()) {
    for (const [key, value] of Object.entries(provider)) {
      const invalid = (message: string) =>
        new InvalidConvexProject({ path: `auth.providers[${index}].${key}`, message });
      const checked: unknown = value;
      if (isEnvironmentVariable(checked)) {
        if (!VARIABLE_NAME.test(checked.environmentVariable)) {
          return yield* invalid(
            `"${checked.environmentVariable}" cannot be the name of an environment variable: use letters, digits and _, and start with a letter or _.`,
          );
        }
      } else if (typeof checked !== "string") {
        return yield* invalid(
          `\`${key}\` of the auth provider ${index + 1} is ${JSON.stringify(checked)}. It must be a text, or \`Convex.environmentVariable("NAME")\`.`,
        );
      }
    }
  }
});

/**
 * `auth.config` of the functions folder, from the providers as data. A value
 * that names a variable becomes `process.env.<name>`, which the backend
 * evaluates with the variables of the deployment.
 */
const authGlue = (auth: AuthConfig): GlueModule => {
  const text = (value: AuthValue) =>
    isEnvironmentVariable(value)
      ? `process.env.${value.environmentVariable}`
      : JSON.stringify(value);
  return {
    module: "auth.config",
    node: false,
    text: [
      `// \`auth.config.ts\` of the app. Alchemy wrote it from \`auth\` of \`Convex.Functions\`.`,
      `export default {`,
      `  providers: [`,
      ...auth.providers.map(
        (provider) =>
          `    { ${Object.entries(provider)
            .map(([key, value]) => `${JSON.stringify(key)}: ${text(value)}`)
            .join(", ")} },`,
      ),
      `  ],`,
      `};`,
      ``,
    ].join("\n"),
  };
};

/**
 * `convex.config` of the functions folder: the app with its components.
 * Convex finds a component only from a static import in this file.
 */
const configGlue = (
  components: ReadonlyArray<ComponentSpec>,
  definition: GlueImports["definition"],
): GlueModule => ({
  module: "convex.config",
  node: false,
  text: [
    `import { defineApp } from "convex/server";`,
    ...components.map(
      (component, index) =>
        `import component${index} from ${JSON.stringify(isLocalSpec(component) ? definition(component) : component.from)};`,
    ),
    ``,
    `const app = defineApp();`,
    ...components.map(
      (component, index) =>
        `app.use(component${index}, { name: ${JSON.stringify(component.name)} });`,
    ),
    ``,
    `export default app;`,
    ``,
  ].join("\n"),
});

/**
 * `convex.config` of the folder of a component that the app defines. The app
 * mounts it under the same name.
 */
const definitionGlue = (name: string): GlueModule => ({
  module: "convex.config",
  node: false,
  text: [
    `import { defineComponent } from "convex/server";`,
    ``,
    `export default defineComponent(${JSON.stringify(name)});`,
    ``,
  ].join("\n"),
});

/** A name for the imported class that no export of the generated module has. */
const localName = (preferred: string, taken: ReadonlySet<string>) => {
  let name = isBindingName(preferred) ? preferred : "Module";
  while (taken.has(name)) name += "_";
  return name;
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

/** The import clause of the class `name` of a file, bound to `local`. */
const imported = (name: string, local: string) =>
  name === "default" ? local : local === name ? `{ ${local} }` : `{ ${name} as ${local} }`;

/**
 * The modules of functions, the schema and the jobs of the app or of a
 * component. Only listed functions become exports of the generated module.
 * `importPath` gives the import specifier of `target`, seen from the
 * generated module `module`.
 */
const partGlue = (
  spec: PartSpec,
  importPath: (module: string, target: string) => string,
): ReadonlyArray<GlueModule> => {
  const modules = spec.modules.map((module): GlueModule => {
    const lines = module.functions.map((fn) => {
      const name = splitPath(fn.path).name;
      const file = JSON.stringify(importPath(module.module, fn.main));
      return `export { ${fn.name === name ? name : `${fn.name} as ${name}`} } from ${file};`;
    });
    return { module: module.module, node: module.node, text: [...lines, ""].join("\n") };
  });
  return [
    ...modules,
    ...(spec.schema === undefined ? [] : [schemaGlue(spec.schema.exported)]),
    ...(spec.crons === undefined ? [] : [cronsGlue(spec.crons.jobs)]),
  ];
};

/** The modules of the functions folder of the app for `spec`. */
export function moduleGlue(spec: AppSpec, imports: GlueImports): ReadonlyArray<GlueModule> {
  const http = (where: HttpSpec): GlueModule => {
    const local = localName(where.name, new Set());
    const lines = [
      `import ${imported(where.name, local)} from ${JSON.stringify(imports.file("http", where.main))};`,
      ``,
      `export default ${local}.serve();`,
      ``,
    ];
    return { module: "http", node: false, text: lines.join("\n") };
  };
  return [
    ...partGlue(spec, (module, target) => imports.file(module, target)),
    ...(spec.http === undefined ? [] : [http(spec.http)]),
    ...(spec.auth === undefined ? [] : [authGlue(spec.auth)]),
    ...((spec.components ?? []).length === 0
      ? []
      : [configGlue(spec.components ?? [], imports.definition)]),
  ];
}
