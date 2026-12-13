import type * as GroupSpec from "@confect/core/GroupSpec";
import {
  ConvexFunctionDefinitions,
  DatabaseSchema,
  type GroupImpl,
  RegisteredConvexFunction,
  Table as ConfectTable,
} from "@confect/server";
import { defineSchema, type HttpRouter } from "convex/server";
import type * as Layer from "effect/Layer";
import type { ServedHttpModule } from "./HttpModule.ts";
import { ModuleTypeId, type ServedModule } from "./Module.ts";
import type { ConvexSchema } from "./Table.ts";

/** What {@link Module} takes besides the Layer of the group. */
export interface ModuleProps<Spec extends GroupSpec.AnyWithProps> {
  /** The file that exports the class: `import.meta.url`. */
  readonly main: string;
  /** The spec of the group: what `GroupSpec.make()` or `GroupSpec.makeNode()` returns. */
  readonly spec: Spec;
  /** The schema of the app, made with `DatabaseSchema.make`. */
  readonly schema: DatabaseSchema.AnyWithProps;
}

/** The class that {@link Module} makes. */
export interface ModuleClass extends ServedModule {
  new (_: never): {};
}

/**
 * One Confect group as a module of the app: its spec and the Layer of its
 * implementation, without `confect codegen`. `Convex.Functions` takes it in
 * `modules`, under the name of the group. Alchemy writes the Convex module
 * of the group at deploy, and the module builds the functions from the Layer
 * when Convex loads it.
 *
 * The group must have no subgroups and no `experimental_reuseContext`.
 *
 * **Example:**
 * ```typescript
 * export class MessagesModule extends Confect.Module<MessagesModule>()(
 *   { main: import.meta.url, spec: messagesSpec, schema },
 *   MessagesLive,
 * ) {}
 * ```
 */
export const Module =
  <_Self>() =>
  <const Spec extends GroupSpec.AnyWithProps>(
    props: ModuleProps<Spec>,
    layer: Layer.Layer<GroupImpl.GroupImpl<"Finalized">>,
  ): ModuleClass => {
    const { main, spec } = props;
    if (Object.keys(spec.groups).length > 0) {
      throw new Error(
        `The Confect group in ${main} has subgroups. Give each subgroup its own Confect.Module.`,
      );
    }
    if (spec.experimental_reuseContext === true) {
      throw new Error(
        `The Confect group in ${main} sets experimental_reuseContext, which Confect.Module does not pass to Convex.`,
      );
    }
    const tableNames = Object.keys(DatabaseSchema.tables(props.schema));
    const exports = Object.values(spec.functions).map((fn) => ({
      name: fn.name,
      kind: fn.runtimeAndFunctionType.functionType,
    }));
    let definitions: ConvexFunctionDefinitions.Definitions | undefined;
    return class {
      static readonly [ModuleTypeId]: typeof ModuleTypeId = ModuleTypeId;
      static readonly kind = "functions";
      static readonly main = main;
      static readonly runtime = spec.runtime === "Node" ? "node" : "default";
      static readonly exports = exports;
      static readonly serve = (name: string) => {
        definitions ??= ConvexFunctionDefinitions.buildForGroup(tableNames, layer);
        const definition = definitions[name];
        if (definition === undefined || !ConvexFunctionDefinitions.isDefinition(definition)) {
          throw new Error(`The Confect group in ${main} has no function "${name}".`);
        }
        // The Layer is finalized independently of the spec. Verify the
        // registered handler, including handlers supplied directly by Convex.
        const declared = spec.functions[name];
        if (declared === undefined || Object.keys(definitions).length !== exports.length) {
          throw new Error(`The functions of the Confect Layer in ${main} differ from its spec.`);
        }
        const handler = RegisteredConvexFunction.register(definition);
        const visibility = "isPublic" in handler ? "public" : "internal";
        const kind =
          "isQuery" in handler ? "query" : "isMutation" in handler ? "mutation" : "action";
        if (
          visibility !== declared.functionVisibility ||
          kind !== declared.runtimeAndFunctionType.functionType
        ) {
          throw new Error(
            `The Confect Layer in ${main} registers "${name}" as ${visibility} ${kind}, but its spec declares ${declared.functionVisibility} ${declared.runtimeAndFunctionType.functionType}.`,
          );
        }
        return handler;
      };
    };
  };

/** The class that {@link HttpModule} makes. */
export interface HttpModuleClass extends ServedHttpModule {
  new (_: never): {};
}

/**
 * The HTTP routes of a Confect app: what `HttpRouter.make` of Confect
 * returns. `Convex.Functions` takes the class as `http`.
 *
 * **Example:**
 * ```typescript
 * export class Http extends Confect.HttpModule<Http>()({ main: import.meta.url }, router) {}
 * ```
 */
export const HttpModule =
  <_Self>() =>
  (props: { readonly main: string }, router: HttpRouter): HttpModuleClass =>
    class {
      static readonly [ModuleTypeId]: typeof ModuleTypeId = ModuleTypeId;
      static readonly kind = "http";
      static readonly main = props.main;
      static readonly serve = () => router;
    };

/**
 * The schema of Convex for a Confect schema, made with `DatabaseSchema.make`.
 * `Convex.Functions` takes it as `schema`.
 */
export const schema = (databaseSchema: DatabaseSchema.AnyWithProps): ConvexSchema =>
  defineSchema(
    Object.fromEntries(
      Object.entries(DatabaseSchema.tables(databaseSchema)).map(([name, table]) => [
        name,
        ConfectTable.tableDefinition(table),
      ]),
    ),
  );
