/**
 * Exploration: an app whose Convex modules are classes made with
 * `Convex.Module`. Each class names its own Layer and runtime, so the bundle
 * of a module holds only that module's code.
 */
import { existsSync, realpathSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import type { FunctionKind } from "../../Function.ts";
import { type AnyModule, isModule } from "../../Module.ts";
import { InvalidConvexProject } from "../bundle/errors.ts";
import type { EntrySpec } from "./entry.ts";
import {
  type GlueModule,
  glueModules,
  IDENTIFIER,
  isBindingName,
  isModuleName,
  RESERVED_MODULES,
  SERVER,
  splitPath,
} from "./glue.ts";

export interface ModuleSpec {
  /** The module part of the function paths, such as `messages`. */
  readonly module: string;
  /** The file that exports the class, as an absolute real path. */
  readonly main: string;
  /** The export of `main` that holds the class. */
  readonly name: string;
  readonly node: boolean;
  readonly functions: ReadonlyArray<{ readonly path: string; readonly kind: FunctionKind }>;
  /** The names of the tables that the module adds to the schema. */
  readonly tables: ReadonlyArray<string>;
}

/** What a deploy learns about the modules. Plain data, so it can be a resource prop. */
export interface ModulesSpec {
  readonly modules: ReadonlyArray<ModuleSpec>;
}

export interface ModuleInput {
  readonly module: AnyModule;
  /** The function paths that the built Layer of the module implements. */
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

  const byName = new Map<string, AnyModule>();
  const listedBy = new Map<string, string>();
  for (const { module } of inputs) {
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
    for (const fn of module.functions) listedBy.set(fn.path, name);
  }

  const tableOwners = new Map<string, string>();
  const specs: Array<ModuleSpec> = [];
  for (const { module, implemented } of inputs) {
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
    if (node && module.tables.length > 0) {
      return yield* invalid(
        main,
        `The Node.js module "${name}" lists the tables ${module.tables.map((table) => table.name).join(", ")}. Convex evaluates the schema in the default runtime, so list them in a module of the default runtime.`,
      );
    }
    for (const table of module.tables) {
      const owner = tableOwners.get(table.name);
      if (owner !== undefined) {
        return yield* invalid(
          main,
          `The table "${table.name}" is listed by the modules "${owner}" and "${name}". List it in one of them.`,
        );
      }
      tableOwners.set(table.name, name);
    }

    const file = fileOf(main);
    if (!existsSync(file)) {
      return yield* invalid(
        main,
        `\`main\` of the module "${name}" is ${main}, which is not a file. Pass \`main: import.meta.url\` in the file that exports the class.`,
      );
    }
    const real = realpathSync(file);
    const sibling = specs.find((spec) => spec.main === real && spec.node !== node);
    if (sibling !== undefined) {
      return yield* invalid(
        main,
        `The modules "${sibling.module}" and "${name}" are in the same file, ${real}, and only one of them runs in Node.js. The bundle of a module holds its whole file, so the code for Node.js would reach the default runtime. Move the Node.js module to a file of its own.`,
      );
    }
    const exports: Readonly<Record<string, unknown>> = yield* Effect.promise(
      () => import(main.startsWith("file:") ? main : pathToFileURL(file).href),
    );
    const names = Object.entries(exports).flatMap(([exportName, value]) =>
      isModule(value) && value.module === name ? [exportName] : [],
    );
    const [exportName] = names;
    if (exportName === undefined || names.length > 1) {
      return yield* invalid(
        main,
        `${file} must export the \`Convex.Module\` class "${name}" one time, and it exports it ${names.length} times. Pass \`main: import.meta.url\` in the file that exports the class.`,
      );
    }
    specs.push({
      module: name,
      main: real,
      name: exportName,
      node,
      functions: module.functions
        .map((fn) => ({ path: fn.path, kind: fn.kind }))
        .toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
      tables: module.tables.map((table) => table.name),
    });
  }
  const spec: ModulesSpec = { modules: specs };
  return spec;
});

/** An app without a `convex/` folder: one entry module, or a list of module classes. */
export type AppSpec = EntrySpec | ModulesSpec;

/** The file or files that `spec` was read from, for a message. */
export const sourceOf = (spec: AppSpec) =>
  "modules" in spec ? spec.modules.map((module) => module.main).join(", ") : spec.main;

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
 * The modules of the functions folder for `spec`: one for each class, and
 * `schema` when a module lists tables. A generated module imports only the
 * file of its own class. `importPath` gives the import specifier of `target`,
 * seen from a generated module.
 */
export function moduleGlue(
  spec: ModulesSpec,
  importPath: (module: string, target: string) => string,
): ReadonlyArray<GlueModule> {
  const modules = spec.modules.map((module): GlueModule => {
    const exports = module.functions.map((fn) => splitPath(fn.path).name);
    const taken = new Set([...exports, ...exports.map((_, index) => `served${index}`)]);
    const local = localName(module.name, taken);
    const imported =
      module.name === "default"
        ? local
        : local === module.name
          ? `{ ${local} }`
          : `{ ${module.name} as ${local} }`;
    const lines = [
      ...(module.node ? [`"use node";`, ``] : []),
      `import ${imported} from ${JSON.stringify(importPath(module.module, module.main))};`,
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

  const withTables = spec.modules.filter((module) => module.tables.length > 0);
  if (withTables.length === 0) return modules;
  const lines = [
    `import * as Convex from ${JSON.stringify(SERVER)};`,
    ...withTables.map(
      (module, index) =>
        `import ${module.name === "default" ? `module${index}` : `{ ${module.name} as module${index} }`} from ${JSON.stringify(importPath("schema", module.main))};`,
    ),
    ``,
    `export default Convex.schema(${withTables.map((_, index) => `...module${index}.tables`).join(", ")});`,
    ``,
  ];
  return [...modules, { module: "schema", node: false, text: lines.join("\n") }];
}
