/**
 * Exploration: what a deploy learns about an app that has no `convex/`
 * folder, only an entry module with declarations and a Layer. The result is
 * plain data, so it can be a prop of the `Convex.Functions` resource.
 *
 * The Layer of the entry module comes from a dynamic import, so its type is
 * not known here.
 * @effect-diagnostics anyUnknownInErrorContext:off
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { FunctionKind } from "../../Function.ts";
import { InvalidConvexProject } from "../bundle/errors.ts";
import { declarations, type Declared } from "../registry.ts";

/**
 * How a generated module gets a declaration: by an export name of the entry
 * module, from the registry, or from the catalog that the entry module
 * exports as its default.
 */
export type Lookup = "exports" | "registry" | "catalog";

export interface EntryFunction {
  /** `<module>:<export>`, such as `messages:list`. */
  readonly path: string;
  readonly kind: FunctionKind;
  readonly node: boolean;
  /** The export of the entry module that holds the declaration. Only with `exports`. */
  readonly name?: string;
  /** The place of the declaration in the catalog's `functions`. Only with `catalog`. */
  readonly index?: number;
}

export interface EntryTable {
  readonly table: string;
  /** The export of the entry module that holds the table. Absent with the registry. */
  readonly name?: string;
}

export interface EntrySpec {
  /** The entry module, as an absolute real path. Its default export is the Layer. */
  readonly main: string;
  readonly lookup: Lookup;
  readonly functions: ReadonlyArray<EntryFunction>;
  readonly tables: ReadonlyArray<EntryTable>;
}

const KEY_PREFIX = "Convex.Function/";

/** The function paths among the keys of a built Layer's context. */
export const implementedPaths = (keys: Iterable<string>): ReadonlyArray<string> =>
  [...keys].filter((key) => key.startsWith(KEY_PREFIX)).map((key) => key.slice(KEY_PREFIX.length));

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  (typeof value === "object" || typeof value === "function") && value !== null;

const isDeclaration = (value: unknown): value is Declared =>
  isRecord(value) &&
  typeof value.path === "string" &&
  (value.kind === "query" || value.kind === "mutation" || value.kind === "action") &&
  value.key === `${KEY_PREFIX}${value.path}`;

interface TableLike {
  readonly name: string;
}

const isTable = (value: unknown): value is TableLike =>
  isRecord(value) &&
  typeof value.name === "string" &&
  "definition" in value &&
  "schema" in value &&
  typeof value.insert === "function";

/**
 * The whole app as one value: every declaration, every table, and the Layer
 * that implements the declarations. With `catalog`, the entry module exports
 * it as its default, and nothing else of the module is read.
 */
interface CatalogLike {
  readonly functions: ReadonlyArray<Declared>;
  readonly tables: ReadonlyArray<TableLike>;
  readonly layer: unknown;
}

const catalogOf = (
  main: string,
  module: Readonly<Record<string, unknown>>,
): Effect.Effect<CatalogLike, InvalidConvexProject> => {
  const value = module.default;
  if (
    isRecord(value) &&
    Array.isArray(value.functions) &&
    value.functions.every(isDeclaration) &&
    (value.tables === undefined || (Array.isArray(value.tables) && value.tables.every(isTable))) &&
    Layer.isLayer(value.layer)
  ) {
    const catalog: CatalogLike = {
      functions: value.functions,
      tables: value.tables ?? [],
      layer: value.layer,
    };
    return Effect.succeed(catalog);
  }
  return Effect.fail(
    new InvalidConvexProject({
      path: main,
      message: `${main} must export the app's catalog as its default export: { functions: [each declaration], tables: [each table], layer }.`,
    }),
  );
};

/** The Layer of the entry module: its default export, or the `layer` of its catalog. */
export const layerOf = (
  main: string,
  module: Readonly<Record<string, unknown>>,
  lookup: Lookup = "exports",
) =>
  lookup === "catalog"
    ? catalogOf(main, module).pipe(Effect.map((catalog) => catalog.layer))
    : Layer.isLayer(module.default)
      ? Effect.succeed(module.default)
      : Effect.fail(
          new InvalidConvexProject({
            path: main,
            message: `${main} must export the Layer of the app's functions as its default export.`,
          }),
        );

/**
 * Lists the functions and tables to deploy.
 *
 * With `exports`, a function is an implemented path whose declaration the
 * entry module exports, and a table is every table the entry module exports.
 * With `registry`, a function is every implemented path, and the tables are
 * the ones passed in `tables`.
 */
export const discover = Effect.fn(function* (input: {
  readonly main: string;
  readonly module: Readonly<Record<string, unknown>>;
  /** The paths that the built Layer implements. */
  readonly implemented: ReadonlyArray<string>;
  readonly lookup: Lookup;
  readonly tables: ReadonlyArray<TableLike> | undefined;
}) {
  const { main, module, lookup } = input;
  const invalid = (message: string) => new InvalidConvexProject({ path: main, message });
  if (input.implemented.length === 0) {
    return yield* invalid(`The Layer of ${main} implements no declared Convex function.`);
  }
  const byPath = (a: { readonly path: string }, b: { readonly path: string }) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

  if (lookup === "catalog") {
    // The list is the catalog's. The built Layer only checks it.
    const catalog = yield* catalogOf(main, module);
    const listed = catalog.functions.map((declaration, index) => ({
      path: declaration.path,
      kind: declaration.kind,
      node: declaration.node,
      index,
    }));
    const missing = listed.filter((fn) => !input.implemented.includes(fn.path));
    if (missing.length > 0) {
      return yield* invalid(
        `The catalog of ${main} lists declarations that its Layer does not implement: ${missing.map((fn) => fn.path).join(", ")}.`,
      );
    }
    const unlisted = input.implemented.filter((path) => !listed.some((fn) => fn.path === path));
    if (unlisted.length > 0) {
      return yield* invalid(
        `The Layer of ${main} implements functions that its catalog does not list: ${unlisted.join(", ")}. Add their declarations to \`functions\`.`,
      );
    }
    const spec: EntrySpec = {
      main,
      lookup,
      functions: listed.toSorted(byPath),
      tables: catalog.tables.map((table) => ({ table: table.name })),
    };
    return spec;
  }
  const exported = Object.entries(module).filter(([name]) => name !== "default");
  const functions: Array<EntryFunction> = [];

  if (lookup === "exports") {
    const names = new Map<string, string>();
    for (const [name, value] of exported) {
      if (isDeclaration(value) && !names.has(value.path)) names.set(value.path, name);
    }
    for (const path of input.implemented) {
      const name = names.get(path);
      const declaration = name === undefined ? undefined : module[name];
      if (name === undefined || !isDeclaration(declaration)) {
        return yield* invalid(
          `The Layer implements "${path}", but ${main} does not export its declaration. Export the declaration class from that module.`,
        );
      }
      functions.push({ path, kind: declaration.kind, node: declaration.node, name });
    }
    const unserved = [...names.keys()].filter((path) => !input.implemented.includes(path));
    if (unserved.length > 0) {
      yield* Effect.logWarning(
        `${main} exports declarations that its Layer does not implement, so they are not deployed: ${unserved.join(", ")}.`,
      );
    }
  } else {
    for (const path of input.implemented) {
      const declaration = declarations.get(path);
      if (declaration === undefined) {
        return yield* invalid(
          `The Layer implements "${path}", but no declaration with that path was evaluated.`,
        );
      }
      functions.push({ path, kind: declaration.kind, node: declaration.node });
    }
  }

  const tables: Array<EntryTable> = [];
  if (lookup === "exports") {
    for (const [name, value] of exported) {
      if (isTable(value) && !tables.some((table) => table.table === value.name)) {
        tables.push({ table: value.name, name });
      }
    }
    for (const table of input.tables ?? []) {
      if (!tables.some((known) => known.table === table.name)) {
        return yield* invalid(
          `The table "${table.name}" is in \`tables\`, but ${main} does not export it.`,
        );
      }
    }
  } else {
    if (input.tables === undefined) {
      yield* Effect.logWarning(
        `No \`tables\` were passed for ${main}, so the push has no schema. With the registry, the tables are not found by themselves.`,
      );
    }
    for (const table of input.tables ?? []) tables.push({ table: table.name });
  }

  const spec: EntrySpec = { main, lookup, functions: functions.toSorted(byPath), tables };
  return spec;
});
