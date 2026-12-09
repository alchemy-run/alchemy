import { declarations, type Declared, tables } from "./internal/registry.ts";
import { schema, type Table } from "./Table.ts";

/**
 * Exploration: the declaration of `path`, when the module that declares it
 * was evaluated. A generated module calls it when it cannot import the
 * declaration by an export name.
 */
export const declared = (path: string): Declared => {
  const found = declarations.get(path);
  if (found === undefined) {
    throw new Error(
      `No Convex function is declared for "${path}". Import the module that declares it from the entry module.`,
    );
  }
  return found;
};

/** Exploration: the `convex/schema.ts` default export for the tables with these names. */
export const schemaOf = (...names: ReadonlyArray<string>) =>
  schema(
    ...names.map((name): Table<any, any, any> => {
      const table = tables.get(name);
      if (table === undefined) {
        throw new Error(
          `No Convex table is defined with the name "${name}". Import the module that defines it from the entry module.`,
        );
      }
      return table;
    }),
  );
