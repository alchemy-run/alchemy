import { type ModuleBase, ModuleTypeId } from "./Module.ts";
import { schema, type Table } from "./Table.ts";

export interface SchemaModuleProps<Tables extends ReadonlyArray<Table<any, any, any>>> {
  /** The file that exports the class: `import.meta.url`. */
  readonly main: string;
  /** Every table of the app. */
  readonly tables: Tables;
}

/** What `Convex.Functions` reads from a class made with {@link SchemaModule}. */
export interface AnySchemaModule extends ModuleBase {
  readonly kind: "schema";
  readonly tables: ReadonlyArray<Table<any, any, any>>;
  /** The default export of `schema.ts`. */
  readonly serve: () => unknown;
}

export interface SchemaModuleClass<
  Tables extends ReadonlyArray<Table<any, any, any>>,
> extends AnySchemaModule {
  new (_: never): {};
  readonly tables: Tables;
  readonly serve: () => ReturnType<typeof schema<Tables>>;
}

/**
 * Exploration: `schema.ts` of the functions folder as a class. It lists the
 * tables of the app. Put it in a file that holds no handler code, such as the
 * file of the tables: Convex evaluates the schema from a bundle of that file.
 * A push takes one schema module.
 *
 * **Example:** The schema of the app
 * ```typescript
 * export class Schema extends Convex.SchemaModule<Schema>()({
 *   main: import.meta.url,
 *   tables: [Messages, Users],
 * }) {}
 * ```
 */
export const SchemaModule =
  <_Self>() =>
  <const Tables extends ReadonlyArray<Table<any, any, any>>>(
    props: SchemaModuleProps<Tables>,
  ): SchemaModuleClass<Tables> =>
    class {
      static readonly [ModuleTypeId]: typeof ModuleTypeId = ModuleTypeId;
      static readonly kind = "schema";
      static readonly main = props.main;
      static readonly tables = props.tables;
      static readonly serve = () => schema<Tables>(...props.tables);
    };
