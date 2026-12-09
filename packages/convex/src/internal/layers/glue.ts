/**
 * Exploration: the text of the modules that a person would write in
 * `convex/` for an app whose functions are declarations and a Layer.
 */
import * as Effect from "effect/Effect";
import { InvalidConvexProject } from "../bundle/errors.ts";
import type { EntryFunction, EntrySpec } from "./entry.ts";

/** One generated module of the functions folder. */
export interface GlueModule {
  /** The path below the functions folder without an extension, such as `messages` or `schema`. */
  readonly module: string;
  /** Runs in Node.js. As a file in `convex/` it starts with `"use node";`. */
  readonly node: boolean;
  /** The text without the `"use node";` line. */
  readonly text: string;
}

export const SERVER = "@alchemy.run/convex/Server";

/** Module names that Convex gives another meaning, so a function path cannot use them. */
export const RESERVED_MODULES = ["schema", "http", "crons", "auth.config", "convex.config"];

const MODULE = /^[A-Za-z0-9_]+(\/[A-Za-z0-9_]+)*$/;
export const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Whether `module` can be the name of a generated module. */
export const isModuleName = (module: string): boolean =>
  MODULE.test(module) &&
  !RESERVED_MODULES.includes(module) &&
  !module.split("/").some((part) => part === "_generated" || part === "_deps");

/** The reserved words of a module: an export with one of these names is exported by alias. */
const RESERVED_WORDS = new Set(
  "arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield".split(
    " ",
  ),
);

/** Whether `name` can be the name of a `const`: an identifier that is not a reserved word. */
export const isBindingName = (name: string): boolean =>
  IDENTIFIER.test(name) && !RESERVED_WORDS.has(name);

export const splitPath = (path: string) => {
  const colon = path.lastIndexOf(":");
  return colon === -1
    ? { module: path, name: "default" }
    : { module: path.slice(0, colon), name: path.slice(colon + 1) };
};

const declarationOf = (fn: EntryFunction) =>
  fn.index !== undefined
    ? `catalog.functions[${fn.index}]`
    : (fn.name ?? `Convex.declared(${JSON.stringify(fn.path)})`);

/**
 * The modules of the functions folder for `spec`: one for each module part of
 * a function path, and `schema` when the app has tables. `importPath` gives
 * the import specifier of the entry module, seen from a generated module.
 */
export const glueModules = Effect.fn(function* (
  spec: EntrySpec,
  importPath: (module: string) => string,
) {
  const invalid = (message: string) => new InvalidConvexProject({ path: spec.main, message });
  const groups = new Map<string, Array<{ readonly name: string; readonly fn: EntryFunction }>>();
  for (const fn of spec.functions) {
    const { module, name } = splitPath(fn.path);
    if (!isModuleName(module) || !IDENTIFIER.test(name)) {
      return yield* invalid(
        `"${fn.path}" cannot be a generated module: the path must be \`<module>:<export>\`, and the module cannot be ${RESERVED_MODULES.join(", ")}, _generated or _deps.`,
      );
    }
    groups.set(module, [...(groups.get(module) ?? []), { name, fn }]);
  }

  const modules: Array<GlueModule> = [];
  for (const [module, entries] of groups) {
    const node = entries.some(({ fn }) => fn.node);
    const notNode = entries.filter(({ fn }) => !fn.node || fn.kind !== "action");
    if (node && notNode.length > 0) {
      return yield* invalid(
        `The module "${module}" has a Node.js action, so every function in it must be an action with \`node: true\`. These are not: ${notNode.map(({ fn }) => fn.path).join(", ")}. Give them a path in another module.`,
      );
    }
    const imported = entries.flatMap(({ fn }) => (fn.name === undefined ? [] : [fn.name]));
    const from = JSON.stringify(importPath(module));
    const layer = spec.lookup === "catalog" ? "catalog.layer" : "layer";
    const lines = [
      `import * as Convex from ${JSON.stringify(SERVER)};`,
      spec.lookup === "catalog"
        ? `import catalog from ${from};`
        : imported.length === 0
          ? `import layer from ${from};`
          : `import layer, { ${imported.join(", ")} } from ${from};`,
      ``,
      ...entries.map(({ name, fn }, index) =>
        isBindingName(name)
          ? `export const ${name} = Convex.serve(${declarationOf(fn)}, ${layer});`
          : `const served${index} = Convex.serve(${declarationOf(fn)}, ${layer});\nexport { served${index} as ${name} };`,
      ),
      ``,
    ];
    modules.push({ module, node, text: lines.join("\n") });
  }

  if (spec.tables.length > 0) {
    const named = spec.tables.flatMap((table) => (table.name === undefined ? [] : [table.name]));
    const lines =
      spec.lookup === "catalog"
        ? [
            `import * as Convex from ${JSON.stringify(SERVER)};`,
            `import catalog from ${JSON.stringify(importPath("schema"))};`,
            ``,
            `export default Convex.schema(...catalog.tables);`,
            ``,
          ]
        : spec.lookup === "exports"
          ? [
              `import * as Convex from ${JSON.stringify(SERVER)};`,
              `import { ${named.join(", ")} } from ${JSON.stringify(importPath("schema"))};`,
              ``,
              `export default Convex.schema(${named.join(", ")});`,
              ``,
            ]
          : [
              `import * as Convex from ${JSON.stringify(SERVER)};`,
              // Evaluates the modules that define the tables.
              `import ${JSON.stringify(importPath("schema"))};`,
              ``,
              `export default Convex.schemaOf(${spec.tables.map((table) => JSON.stringify(table.table)).join(", ")});`,
              ``,
            ];
    modules.push({ module: "schema", node: false, text: lines.join("\n") });
  }
  return modules;
});
