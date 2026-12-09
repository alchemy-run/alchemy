/**
 * Exploration: an app whose Convex modules are classes: `Convex.Module` for
 * a file of functions, and `Convex.SchemaModule`, `Convex.CronsModule` and
 * `Convex.HttpModule` for the files to which Convex gives a meaning. Each
 * class names its own file, so the bundle of a module holds only that file's
 * code.
 */
import { existsSync, realpathSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import type { AnyCronsModule } from "../../CronsModule.ts";
import type { FunctionKind } from "../../Function.ts";
import type { AnyHttpModule } from "../../HttpModule.ts";
import { type AnyFunctionModule, isModule, type ModuleBase } from "../../Module.ts";
import type { AnySchemaModule } from "../../SchemaModule.ts";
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

/** A class that `Convex.Functions` takes in `modules`. */
export type AnyModule = AnyFunctionModule | AnySchemaModule | AnyCronsModule | AnyHttpModule;

/** The class behind a module file to which Convex gives a meaning. */
type SpecialModule = Exclude<AnyModule, AnyFunctionModule>;

/** The class of a special module, by the name that the stack sees. */
const CLASS_NAMES = {
  schema: "Convex.SchemaModule",
  crons: "Convex.CronsModule",
  http: "Convex.HttpModule",
} satisfies Record<SpecialModule["kind"], string>;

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

/** Where the class of a special module is. */
export interface SpecialSpec {
  /** The file that exports the class, as an absolute real path. */
  readonly main: string;
  /** The export of `main` that holds the class. */
  readonly name: string;
}

/** What a deploy learns about the modules. Plain data, so it can be a resource prop. */
export interface ModulesSpec {
  readonly modules: ReadonlyArray<ModuleSpec>;
  readonly schema?: SpecialSpec & { readonly tables: ReadonlyArray<string> };
  readonly crons?: SpecialSpec & {
    readonly jobs: ReadonlyArray<{ readonly name: string; readonly path: string }>;
  };
  readonly http?: SpecialSpec;
}

export interface ModuleInput {
  readonly module: AnyModule;
  /** The function paths that the built Layer of a module of functions implements. */
  readonly implemented: ReadonlyArray<string>;
}

const fileOf = (main: string) =>
  main.startsWith("file:") ? fileURLToPath(main) : resolvePath(main);

/**
 * Checks the modules against each other and against what their Layers
 * implement, and finds the export name of each class in its `main`.
 * Every mismatch fails and names the function.
 */
export const describeModules = Effect.fn(function* (inputs: ReadonlyArray<ModuleInput>) {
  const invalid = (path: string, message: string) => new InvalidConvexProject({ path, message });
  if (inputs.length === 0) {
    return yield* invalid(
      "modules",
      "`modules` is empty. Pass at least one `Convex.Module` class.",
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

  const functionModules = inputs.flatMap((input) =>
    input.module.kind === "functions"
      ? [{ module: input.module, implemented: input.implemented }]
      : [],
  );
  /** The one class of a special kind, when the list has it. A second one stops the deploy. */
  const only = Effect.fn(function* <M extends SpecialModule>(found: ReadonlyArray<M>) {
    const [first, second] = found;
    if (first !== undefined && second !== undefined) {
      return yield* invalid(
        second.main,
        `\`modules\` has ${found.length} classes made with \`${CLASS_NAMES[first.kind]}\`: the one in ${first.main} and the one in ${second.main}. Convex takes one \`${first.kind}\` module. Put everything into one class.`,
      );
    }
    return first;
  });

  const byName = new Map<string, AnyFunctionModule>();
  const listedBy = new Map<string, string>();
  const kindOf = new Map<string, FunctionKind>();
  for (const { module } of functionModules) {
    const { module: name, main } = module;
    if (!isModuleName(name)) {
      return yield* invalid(
        main,
        `"${name}" cannot be the name of a Convex module: use letters, digits, _ and /, and not ${RESERVED_MODULES.join(", ")}, _generated or _deps.`,
      );
    }
    const other = byName.get(name);
    if (other !== undefined) {
      const both = module.functions
        .map((fn) => fn.path)
        .filter((path) => other.functions.some((fn) => fn.path === path));
      return yield* invalid(
        main,
        `Two modules have the name "${name}": the one in ${other.main} and the one in ${main}.${
          both.length > 0 ? ` Both list ${both.join(", ")}.` : ""
        } A path can be served by one module only.`,
      );
    }
    byName.set(name, module);
    for (const fn of module.functions) {
      listedBy.set(fn.path, name);
      kindOf.set(fn.path, fn.kind);
    }
  }

  const specs: Array<ModuleSpec> = [];
  for (const { module, implemented } of functionModules) {
    const { module: name, main } = module;
    const node = module.runtime === "node";
    const listed = new Set<string>();
    for (const fn of module.functions) {
      const path = splitPath(fn.path);
      if (!fn.path.includes(":") || path.module !== name) {
        return yield* invalid(
          main,
          `The module "${name}" lists "${fn.path}", but that path does not start with "${name}:". A module serves only the paths with its own name.`,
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
      (other) => other.kind === "functions" && other.module === name,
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

  /** What `serve` of a special class gives, or the reason why Convex would refuse the module. */
  const evaluated = <A>(module: SpecialModule, serve: () => A) =>
    Effect.try({
      try: serve,
      catch: (cause) =>
        invalid(
          module.main,
          `The \`${module.kind}\` module cannot be made: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
    });

  const placeSpecial = (module: SpecialModule, label: string) =>
    place(module, label, false, (other) => other.kind === module.kind);

  const schemaModule = yield* only(
    inputs.flatMap(({ module }) => (module.kind === "schema" ? [module] : [])),
  );
  let schema: ModulesSpec["schema"];
  if (schemaModule !== undefined) {
    const names = schemaModule.tables.map((table) => table.name);
    const twice = names.find((name, index) => names.indexOf(name) !== index);
    if (twice !== undefined) {
      return yield* invalid(
        schemaModule.main,
        `The schema module lists two tables with the name "${twice}". A table has one definition.`,
      );
    }
    yield* evaluated(schemaModule, schemaModule.serve);
    schema = { ...(yield* placeSpecial(schemaModule, "the schema module")), tables: names };
  }

  const cronsModule = yield* only(
    inputs.flatMap(({ module }) => (module.kind === "crons" ? [module] : [])),
  );
  let crons: ModulesSpec["crons"];
  if (cronsModule !== undefined) {
    for (const job of cronsModule.jobs) {
      const { path } = job.function;
      const kind = kindOf.get(path);
      if (kind === undefined) {
        return yield* invalid(
          cronsModule.main,
          `The cron job "${job.name}" runs "${path}", and no module in \`modules\` lists that function. Add the module that serves it to \`modules\`.`,
        );
      }
      // The type of `Convex.cronJob` says the same for a declaration.
      if (kind === "query") {
        return yield* invalid(
          cronsModule.main,
          `The cron job "${job.name}" runs "${path}", which is a query. Convex schedules only mutations and actions.`,
        );
      }
    }
    // Convex checks the names, and the schedules are mapped to its forms.
    yield* evaluated(cronsModule, cronsModule.serve);
    crons = {
      ...(yield* placeSpecial(cronsModule, "the crons module")),
      jobs: cronsModule.jobs.map((job) => ({ name: job.name, path: job.function.path })),
    };
  }

  const httpModule = yield* only(
    inputs.flatMap(({ module }) => (module.kind === "http" ? [module] : [])),
  );
  const http =
    httpModule === undefined ? undefined : yield* placeSpecial(httpModule, "the HTTP module");

  const spec: ModulesSpec = {
    modules: specs,
    ...(schema === undefined ? {} : { schema }),
    ...(crons === undefined ? {} : { crons }),
    ...(http === undefined ? {} : { http }),
  };
  return spec;
});

/** Whether `value` is a class that `modules` takes. */
export const isAnyModule = (value: unknown): value is AnyModule => isModule(value);

/** An app without a `convex/` folder: one entry module, or a list of module classes. */
export type AppSpec = EntrySpec | ModulesSpec;

/** The file or files that `spec` was read from, for a message. */
export const sourceOf = (spec: AppSpec) =>
  "modules" in spec
    ? [...spec.modules, spec.schema, spec.crons, spec.http]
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
 * The modules of the functions folder for `spec`: one for each class. A
 * generated module imports only the file of its own class. `importPath`
 * gives the import specifier of `target`, seen from a generated module.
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

  // Each of these files has one meaning for Convex: its default export.
  const special = (module: string, where: SpecialSpec | undefined): ReadonlyArray<GlueModule> => {
    if (where === undefined) return [];
    const local = localName(where.name, new Set());
    const lines = [
      `import ${imported(where.name, local)} from ${JSON.stringify(importPath(module, where.main))};`,
      ``,
      `export default ${local}.serve();`,
      ``,
    ];
    return [{ module, node: false, text: lines.join("\n") }];
  };
  return [
    ...modules,
    ...special("schema", spec.schema),
    ...special("crons", spec.crons),
    ...special("http", spec.http),
  ];
}
