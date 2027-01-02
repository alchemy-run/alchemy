import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { SchemaInput } from "../../Table.ts";

/** The names that a server or a component lists. */
export interface Lists {
  readonly owner: string;
  /** The paths, such as `messages:list`. */
  readonly functions: ReadonlySet<string>;
  /** The names of the tables. */
  readonly schema: ReadonlySet<string>;
  /** The mount names. */
  readonly components: ReadonlySet<string>;
}

export const tableNames = (schema: SchemaInput): ReadonlyArray<string> =>
  "tables" in schema ? Object.keys(schema.tables) : schema.map((table) => table.name);

/** The lists of the running handler. Unset outside a `Convex.Server`, where Alchemy has no lists. */
export const CurrentLists = Context.Reference<Lists | undefined>("Convex.CurrentLists", {
  defaultValue: () => undefined,
});

const WHAT = { functions: "function", schema: "table", components: "component" } as const;

/**
 * Die if the server does not list what a handler uses. Convex's own error
 * names no list. For a table there is no error: Convex stores a document
 * without a schema.
 */
export const requireListed = (list: keyof typeof WHAT, name: string) =>
  CurrentLists.use((lists) =>
    lists === undefined || lists[list].has(name)
      ? Effect.void
      : Effect.die(
          new Error(`The ${WHAT[list]} "${name}" is not in \`${list}\` of "${lists.owner}".`),
        ),
  );
