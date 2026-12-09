/**
 * Exploration: an app without a `convex/` folder, given to `Convex.Functions`
 * by name: `modules` holds the `Convex.Module` classes, each a file of
 * functions under the name of its module, and `schema`, `crons` and `http`
 * hold what Convex has one time.
 * A class names its own file, so the bundle of a module holds only that
 * file's code. The schema and the jobs are data: their modules are written
 * from it, and import no file of the app.
 */
import { existsSync, realpathSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import { type CronJob, type CronJobSpec, cronJobSpecs } from "../../CronJob.ts";
import type { FunctionKind } from "../../Function.ts";
import type { AnyHttpModule } from "../../HttpModule.ts";
import { type AnyFunctionModule, isModule, type ModuleBase } from "../../Module.ts";
import { exportedSchema, type Table } from "../../Table.ts";
import { InvalidConvexProject } from "../bundle/errors.ts";
import type { EntrySpec } from "./entry.ts";
import {
  type GlueModule,
  glueModules,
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

/** What a deploy learns about the app. Plain data, so it can be a resource prop. */
export interface ModulesSpec {
  readonly modules: ReadonlyArray<ModuleSpec>;
  readonly schema?: {
    readonly tables: ReadonlyArray<string>;
    /** The schema as Convex exports it: the text that the backend reads from a schema module. */
    readonly exported: string;
  };
  readonly crons?: { readonly jobs: ReadonlyArray<CronJobSpec> };
  readonly http?: HttpSpec;
}

export interface ModuleInput {
  /** The name of the Convex module: the key of the class in `modules`. */
  readonly name: string;
  readonly module: AnyFunctionModule;
  /** The function paths that the built Layer of the module implements. */
  readonly implemented: ReadonlyArray<string>;
}

/** The app as `Convex.Functions` gets it. */
export interface AppInput {
  readonly modules: ReadonlyArray<ModuleInput>;
  readonly schema?: ReadonlyArray<Table<any, any, any>> | undefined;
  readonly crons?: ReadonlyArray<CronJob> | undefined;
  readonly http?: AnyHttpModule | undefined;
}

const fileOf = (main: string) =>
  main.startsWith("file:") ? fileURLToPath(main) : resolvePath(main);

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
    app.schema === undefined &&
    app.crons === undefined &&
    app.http === undefined
  ) {
    return yield* invalid(
      "modules",
      "`modules` is empty, and there is no `schema`, `crons` or `http`. Pass at least one `Convex.Module` class.",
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
    const file = fileOf(main);
    if (!existsSync(file)) {
      return yield* invalid(
        main,
        `\`main\` of ${label} is ${main}, which is not a file. Pass \`main: import.meta.url\` in the file that exports the class.`,
      );
    }
    const real = realpathSync(file);
    const sibling = placed.find((other) => other.file === real && other.node !== node);
    if (sibling !== undefined) {
      return yield* invalid(
        main,
        `The file ${real} holds ${sibling.label} and ${label}, and only one of them runs in Node.js. The bundle of a module holds its whole file, so the code for Node.js would reach the default runtime. Move the Node.js module to a file of its own.`,
      );
    }
    placed.push({ label, file: real, node });
    const exports: Readonly<Record<string, unknown>> = yield* Effect.promise(
      () => import(main.startsWith("file:") ? main : pathToFileURL(file).href),
    );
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

  const listedBy = new Map<string, string>();
  const kindOf = new Map<string, FunctionKind>();
  for (const { name, module } of app.modules) {
    const { main } = module;
    if (!isModuleName(name)) {
      return yield* invalid(
        main,
        `"${name}" cannot be the name of a Convex module: use letters, digits, _ and /, and not ${RESERVED_MODULES.join(", ")}, _generated or _deps.`,
      );
    }
    for (const fn of module.functions) {
      listedBy.set(fn.path, name);
      kindOf.set(fn.path, fn.kind);
    }
  }

  const specs: Array<ModuleSpec> = [];
  for (const { name, module, implemented } of app.modules) {
    const { main } = module;
    const node = module.runtime === "node";
    const listed = new Set<string>();
    for (const fn of module.functions) {
      const path = splitPath(fn.path);
      if (!fn.path.includes(":") || path.module !== name) {
        return yield* invalid(
          main,
          `The module "${name}" lists "${fn.path}", but that path does not start with "${name}:". A module serves only the paths that start with its name in \`modules\`.`,
        );
      }
      if (!IDENTIFIER.test(path.name)) {
        return yield* invalid(
          main,
          `"${fn.path}" cannot be a function of a generated module: the part after the colon must be an identifier.`,
        );
      }
      if (listed.has(fn.path)) {
        return yield* invalid(main, `The module "${name}" lists "${fn.path}" two times.`);
      }
      listed.add(fn.path);
    }
    for (const path of implemented) {
      if (listed.has(path)) continue;
      const owner = listedBy.get(path);
      return yield* invalid(
        main,
        `The Layer of the module "${name}" implements "${path}", which the module does not list. ${
          owner !== undefined
            ? `The module "${owner}" lists it, and a path can be served by one module only.`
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
        `The module "${name}" lists functions that its Layer does not implement: ${missing.join(", ")}.`,
      );
    }
    if (listed.size === 0) {
      return yield* invalid(main, `The module "${name}" lists no function.`);
    }
    const notActions = module.functions.filter((fn) => fn.kind !== "action");
    if (node && notActions.length > 0) {
      return yield* invalid(
        main,
        `The module "${name}" runs in Node.js, where Convex runs only actions. These are not actions: ${notActions.map((fn) => `${fn.path} (${fn.kind})`).join(", ")}. Move them to a module of the default runtime.`,
      );
    }
    const wantNode = module.functions.filter((fn) => fn.node);
    if (!node && wantNode.length > 0) {
      return yield* invalid(
        main,
        `These declarations have \`node: true\`, but the module "${name}" runs in the default runtime: ${wantNode.map((fn) => fn.path).join(", ")}. Set \`runtime: "node"\` on the module.`,
      );
    }
    const where = yield* place(
      module,
      `the module "${name}"`,
      node,
      (other) => other.kind === "functions" && pathsOf(other) === pathsOf(module),
    );
    specs.push({
      module: name,
      ...where,
      node,
      functions: module.functions
        .map((fn) => ({ path: fn.path, kind: fn.kind }))
        .toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    });
  }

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

  let schema: ModulesSpec["schema"];
  if (app.schema !== undefined) {
    const tables = app.schema;
    const names = tables.map((table) => table.name);
    const twice = names.find((name, index) => names.indexOf(name) !== index);
    if (twice !== undefined) {
      return yield* invalid(
        "schema",
        `\`schema\` lists two tables with the name "${twice}". A table has one definition.`,
      );
    }
    schema = {
      tables: names,
      exported: yield* evaluated("schema", () => exportedSchema(tables)),
    };
  }

  let crons: ModulesSpec["crons"];
  if (app.crons !== undefined) {
    for (const job of app.crons) {
      const { path } = job.function;
      const kind = kindOf.get(path);
      if (kind === undefined) {
        return yield* invalid(
          "crons",
          `The cron job "${job.name}" runs "${path}", and no module in \`modules\` lists that function. Add the module that serves it to \`modules\`.`,
        );
      }
      // The type of `Convex.cronJob` says the same for a declaration.
      if (kind === "query") {
        return yield* invalid(
          "crons",
          `The cron job "${job.name}" runs "${path}", which is a query. Convex schedules only mutations and actions.`,
        );
      }
    }
    // Convex checks the names, and the schedules are mapped to its forms.
    const jobs = app.crons;
    crons = { jobs: yield* evaluated("crons", () => cronJobSpecs(jobs)) };
  }

  const http =
    app.http === undefined
      ? undefined
      : yield* place(app.http, "the HTTP module", false, (other) => other.kind === "http");

  const spec: ModulesSpec = {
    modules: specs,
    ...(schema === undefined ? {} : { schema }),
    ...(crons === undefined ? {} : { crons }),
    ...(http === undefined ? {} : { http }),
  };
  return spec;
});

/** An app without a `convex/` folder: one entry module, or classes and data by name. */
export type AppSpec = EntrySpec | ModulesSpec;

/** The file or files that `spec` was read from, for a message. */
export const sourceOf = (spec: AppSpec) =>
  "modules" in spec
    ? [...spec.modules, spec.http]
        .flatMap((module) => (module === undefined ? [] : [module.main]))
        .join(", ")
    : spec.main;

/** The generated modules of `spec`, whichever form it has. */
export const glueOf = (
  spec: AppSpec,
  importPath: (module: string, target: string) => string,
): Effect.Effect<ReadonlyArray<GlueModule>, InvalidConvexProject> =>
  "modules" in spec
    ? Effect.succeed(moduleGlue(spec, importPath))
    : glueModules(spec, (module) => importPath(module, spec.main));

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

/**
 * The modules of the functions folder for `spec`. A module of a class
 * imports only the file of that class. `importPath` gives the import
 * specifier of `target`, seen from a generated module.
 */
export function moduleGlue(
  spec: ModulesSpec,
  importPath: (module: string, target: string) => string,
): ReadonlyArray<GlueModule> {
  const imported = (name: string, local: string) =>
    name === "default" ? local : local === name ? `{ ${local} }` : `{ ${name} as ${local} }`;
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

  const http = (where: HttpSpec): GlueModule => {
    const local = localName(where.name, new Set());
    const lines = [
      `import ${imported(where.name, local)} from ${JSON.stringify(importPath("http", where.main))};`,
      ``,
      `export default ${local}.serve();`,
      ``,
    ];
    return { module: "http", node: false, text: lines.join("\n") };
  };
  return [
    ...modules,
    ...(spec.schema === undefined ? [] : [schemaGlue(spec.schema.exported)]),
    ...(spec.crons === undefined ? [] : [cronsGlue(spec.crons.jobs)]),
    ...(spec.http === undefined ? [] : [http(spec.http)]),
  ];
}
