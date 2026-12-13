/**
 * An app without a `convex/` folder, given to `Convex.Functions` by name:
 * `modules` holds the `Convex.Module` classes, each a file of functions under
 * the name of its module, and `schema`, `crons`, `http`, `auth` and
 * `components` hold what Convex has one time.
 * A class names its own file, so the bundle of a module holds only that
 * file's code. The schema, the jobs, the auth config and the components are
 * data: their modules are written from it, and import no file of the app.
 * A component that the app defines holds `modules`, `schema` and `crons` of
 * its own, and gets its own virtual entries.
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { type AuthConfig, type AuthValue, isEnvironmentVariable } from "../../AuthConfig.ts";
import type { AnyLocalComponent, Component } from "../../Component.ts";
import { type CronJob, type CronJobSpec, cronJobSpecs } from "../../CronJob.ts";
import type { FunctionKind } from "../../Function.ts";
import type { AnyHttpModule } from "../../HttpModule.ts";
import { type AnyFunctionModule, isModule, type ModuleBase } from "../../Module.ts";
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

/** A class with a file of its own: a module of functions, or the HTTP routes. */
export type AnyModule = AnyFunctionModule | AnyHttpModule;

export interface ModuleSpec {
  /** The module part of the function paths, such as `messages`. */
  readonly module: string;
  /** The file that exports the class, as an absolute real path. */
  readonly main: string;
  /** The export of `main` that holds the class. */
  readonly name: string;
  readonly node: boolean;
  readonly functions: ReadonlyArray<{ readonly path: string; readonly kind: FunctionKind }>;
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

export interface ModuleInput {
  /** The name of the Convex module: the key of the class in `modules`. */
  readonly name: string;
  readonly module: AnyFunctionModule;
  /** The function paths that the built Layer of the module implements. */
  readonly implemented: ReadonlyArray<string>;
}

/** The files of functions, the tables and the jobs of the app or of a component. */
export interface PartInput {
  readonly modules: ReadonlyArray<ModuleInput>;
  readonly schema?: ReadonlyArray<Table<any, any, any>> | undefined;
  readonly crons?: Readonly<Record<string, CronJob>> | undefined;
}

/** A component under its key in `components`, a local one with what its Layers implement. */
export type ComponentInput = { readonly key: string } & (
  | { readonly component: Component<string, unknown> }
  | { readonly component: AnyLocalComponent; readonly part: PartInput }
);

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

/** What tells one module of functions from another: the paths that it lists. */
const pathsOf = (module: AnyFunctionModule) =>
  module.functions
    .map((fn) => fn.path)
    .toSorted()
    .join("\n");

/** Whether `value` is a class with a file of its own. */
export const isAnyModule = (value: unknown): value is AnyModule => isModule(value);

/**
 * Checks the modules against each other and against what their Layers
 * implement, finds the export name of each class in its `main`, and turns
 * the tables and the jobs into data. Every mismatch fails and names the
 * function.
 */
export const describeModules = Effect.fn(function* (app: AppInput) {
  const invalid = (path: string, message: string) => new InvalidConvexProject({ path, message });
  if (
    app.modules.length === 0 &&
    [app.schema, app.crons, app.http, app.auth, app.components].every((prop) => prop === undefined)
  ) {
    return yield* invalid(
      "modules",
      "`modules` is empty, and there is no `schema`, `crons`, `http`, `auth` or `components`. Pass at least one `Convex.Module` class.",
    );
  }

  /** The file of a class, its export name, and a check that no code for Node.js shares the file with the default runtime. */
  const placed: Array<{ readonly label: string; readonly file: string; readonly node: boolean }> =
    [];
  const place = Effect.fn(function* (
    module: ModuleBase,
    label: string,
    node: boolean,
    // By what the class says, not by identity: a file can be evaluated two times.
    same: (other: AnyModule) => boolean,
  ) {
    const { main } = module;
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const missing = () =>
      invalid(
        main,
        `The main entry of ${label} is ${main}, which is not a file. Pass main: import.meta.url in the file that exports the class.`,
      );
    const url = main.startsWith("file:")
      ? URL.parse(main)
      : yield* path.toFileUrl(path.resolve(main)).pipe(Effect.mapError(missing));
    if (!url) return yield* missing();
    const file = yield* path.fromFileUrl(url).pipe(Effect.mapError(missing));
    const real = yield* fs.realPath(file).pipe(Effect.mapError(missing));
    const stat = yield* fs.stat(real).pipe(Effect.mapError(missing));
    if (stat.type !== "File") return yield* missing();
    const sibling = placed.find((other) => other.file === real && other.node !== node);
    if (sibling !== undefined) {
      return yield* invalid(
        main,
        `The file ${real} holds ${sibling.label} and ${label}, and only one of them runs in Node.js. The bundle of a module holds its whole file, so the code for Node.js would reach the default runtime. Move the Node.js module to a file of its own.`,
      );
    }
    placed.push({ label, file: real, node });
    const exports: Readonly<Record<string, unknown>> = yield* Effect.tryPromise({
      try: () => import(url.href),
      catch: () =>
        invalid(
          main,
          `Cannot import ${file} to discover the export of ${label}. Check its imports and module initialization.`,
        ),
    });
    const names = Object.entries(exports).flatMap(([exportName, value]) =>
      isAnyModule(value) && same(value) ? [exportName] : [],
    );
    const [exportName] = names;
    if (exportName === undefined || names.length > 1) {
      return yield* invalid(
        main,
        `${file} must export the class of ${label} one time, and it exports it ${names.length} times. Pass \`main: import.meta.url\` in the file that exports the class.`,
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
    const listedBy = new Map<string, string>();
    const kindOf = new Map<string, FunctionKind>();
    for (const { name, module } of part.modules) {
      const { main } = module;
      if (!isModuleName(name)) {
        return yield* invalid(
          main,
          `"${name}" cannot be the name of a Convex module${owner}: use letters, digits, _ and /, and not ${RESERVED_MODULES.join(", ")}, _generated, _deps or a path ending in /schema.`,
        );
      }
      for (const fn of module.functions) {
        listedBy.set(fn.path, name);
        kindOf.set(fn.path, fn.kind);
      }
    }

    const modules: Array<ModuleSpec> = [];
    for (const { name, module, implemented } of part.modules) {
      const { main } = module;
      const label = `the module "${name}"${owner}`;
      const node = module.runtime === "node";
      if (node && component !== undefined) {
        return yield* invalid(
          main,
          `${label} runs in Node.js, and Convex runs no Node.js code in a component. Remove \`runtime: "node"\`, or move the module to the app.`,
        );
      }
      const listed = new Set<string>();
      for (const fn of module.functions) {
        const path = splitPath(fn.path);
        if (!fn.path.includes(":") || path.module !== name) {
          return yield* invalid(
            main,
            `The module "${name}"${owner} lists "${fn.path}", but that path does not start with "${name}:". A module serves only the paths that start with its name in \`modules\`.`,
          );
        }
        if (!IDENTIFIER.test(path.name)) {
          return yield* invalid(
            main,
            `"${fn.path}" cannot be a function of a generated module: the part after the colon must be an identifier.`,
          );
        }
        if (listed.has(fn.path)) {
          return yield* invalid(main, `The module "${name}"${owner} lists "${fn.path}" two times.`);
        }
        listed.add(fn.path);
      }
      for (const path of implemented) {
        if (listed.has(path)) continue;
        const lister = listedBy.get(path);
        return yield* invalid(
          main,
          `The Layer of the module "${name}"${owner} implements "${path}", which the module does not list. ${
            lister !== undefined
              ? `The module "${lister}" lists it, and a path can be served by one module only.`
              : splitPath(path).module === name
                ? "Add its declaration to `functions`."
                : `Its path names the module "${splitPath(path).module}": give that module its own \`Convex.Module\` class.`
          }`,
        );
      }
      const missing = [...listed].filter((path) => !implemented.includes(path));
      if (missing.length > 0) {
        return yield* invalid(
          main,
          `The module "${name}"${owner} lists functions that its Layer does not implement: ${missing.join(", ")}.`,
        );
      }
      if (listed.size === 0) {
        return yield* invalid(main, `The module "${name}"${owner} lists no function.`);
      }
      const notActions = module.functions.filter((fn) => fn.kind !== "action");
      if (node && notActions.length > 0) {
        return yield* invalid(
          main,
          `The module "${name}" runs in Node.js, where Convex runs only actions. These are not actions: ${notActions.map((fn) => `${fn.path} (${fn.kind})`).join(", ")}. Move them to a module of the default runtime.`,
        );
      }
      const where = yield* place(
        module,
        label,
        node,
        (other) => other.kind === "functions" && pathsOf(other) === pathsOf(module),
      );
      modules.push({
        module: name,
        ...where,
        node,
        functions: module.functions
          .map((fn) => ({ path: fn.path, kind: fn.kind }))
          .toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
      });
    }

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
      for (const [name, job] of Object.entries(part.crons)) {
        const { path } = job.function;
        const kind = kindOf.get(path);
        // The types of `crons` say the same when `modules` is written next to it.
        if (kind === undefined) {
          return yield* invalid(
            at("crons"),
            `The cron job "${name}"${owner} runs "${path}", and no module in \`modules\`${owner} lists that function. Add the module that serves it to \`modules\`.`,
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
      : yield* place(app.http, "the HTTP module", false, (other) => other.kind === "http");

  const components: Array<ComponentSpec> = [];
  for (const input of app.components ?? []) {
    const { key: name, component } = input;
    // The types of `components` say the same. A value can reach it by another way.
    if (component.name !== name) {
      return yield* invalid(
        "components",
        `\`components\` holds under "${name}" the component "${component.name}". The key is the name that the app mounts the component under, and the handlers call it by the name of the value.`,
      );
    }
    if ("part" in input) {
      // Convex's rule for the name of a component. It is also the name of a folder.
      if (!COMPONENT_NAME.test(name)) {
        return yield* invalid(
          "components",
          `"${name}" cannot be the name of a component: use letters, digits and _.`,
        );
      }
      if (input.part.modules.length === 0) {
        return yield* invalid(
          `components.${name}.modules`,
          `The component "${name}" has no module. Pass at least one \`Convex.Module\` class in its \`modules\`.`,
        );
      }
      components.push({ name, ...(yield* describePart(input.part, name)) });
      continue;
    }
    const { from } = input.component;
    if (from.startsWith(".") || from.startsWith("/")) {
      return yield* invalid(
        "components",
        `The component "${name}" comes from "${from}". Name it by the import specifier of a package, such as "@convex-dev/rate-limiter/convex.config". For a component of the app, pass \`modules\` and \`schema\` to \`Convex.Component\`.`,
      );
    }
    components.push({ name, from });
  }

  const memory = app.node?.defaultMemoryMb;
  if (memory !== undefined && !Number.isInteger(memory)) {
    return yield* invalid("node", "`node.defaultMemoryMb` must be an integer.");
  }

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

/** The files that `spec` was read from, for a message. */
export const sourceOf = (spec: AppSpec) =>
  [
    ...spec.modules,
    spec.http,
    ...(spec.components ?? []).flatMap((component) =>
      isLocalSpec(component) ? component.modules : [],
    ),
  ]
    .flatMap((module) => (module === undefined ? [] : [module.main]))
    .join(", ");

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
 * component. A module of a class imports only the file of that class.
 * `importPath` gives the import specifier of `target`, seen from the
 * generated module `module`.
 */
const partGlue = (
  spec: PartSpec,
  importPath: (module: string, target: string) => string,
): ReadonlyArray<GlueModule> => {
  const modules = spec.modules.map((module): GlueModule => {
    const exports = module.functions.map((fn) => splitPath(fn.path).name);
    const taken = new Set([...exports, ...exports.map((_, index) => `served${index}`)]);
    const local = localName(module.name, taken);
    const lines = [
      `import ${imported(module.name, local)} from ${JSON.stringify(importPath(module.module, module.main))};`,
      ``,
      ...exports.map((name, index) =>
        isBindingName(name)
          ? `export const ${name} = ${local}.serve(${JSON.stringify(name)});`
          : `const served${index} = ${local}.serve(${JSON.stringify(name)});\nexport { served${index} as ${name} };`,
      ),
      ``,
    ];
    return { module: module.module, node: module.node, text: lines.join("\n") };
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
