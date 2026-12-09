import type { RegisteredAction, RegisteredMutation, RegisteredQuery } from "convex/server";
import type { ConfigError } from "effect/Config";
import type * as Context from "effect/Context";
import type * as Layer from "effect/Layer";
import type { FunctionDeclaration } from "./Function.ts";
import { type DeclarationServices, serve } from "./Serve.ts";
import type { Table } from "./Table.ts";

/** A declaration class: the tag a Layer provides, with what it says about the function. */
type Declaration = FunctionDeclaration & Context.Key<any, any>;

/** Where a module runs: Convex's default runtime, or Node.js. */
export type ModuleRuntime = "default" | "node";

const TypeId = Symbol.for("@alchemy.run/convex/Module");

export interface ModuleProps<Functions extends ReadonlyArray<Declaration>> {
  /**
   * The file that exports the class: `import.meta.url`. Alchemy bundles the
   * module from it.
   */
  readonly main: string;
  /** Every function of the module. The Layer implements each of them. */
  readonly functions: Functions;
  /**
   * `"node"` runs the module in Node.js. Such a module holds only actions.
   * @default "default"
   */
  readonly runtime?: ModuleRuntime;
  /**
   * Tables that this module adds to the schema of the app. A table is listed
   * by one module, of the default runtime.
   */
  readonly tables?: ReadonlyArray<Table<any, any, any>>;
}

/** What `Convex.Functions` reads from a module class. */
export interface AnyModule {
  readonly [TypeId]: typeof TypeId;
  /** The module part of its functions' paths, such as `messages`. */
  readonly module: string;
  readonly main: string;
  readonly runtime: ModuleRuntime;
  readonly functions: ReadonlyArray<Declaration>;
  readonly tables: ReadonlyArray<Table<any, any, any>>;
  readonly layer: Layer.Layer<any, ConfigError, DeclarationServices>;
}

export interface ModuleClass<
  Name extends string,
  Functions extends ReadonlyArray<Declaration>,
> extends AnyModule {
  new (_: never): {};
  readonly module: Name;
  readonly functions: Functions;
  readonly layer: Layer.Layer<Functions[number]["Identifier"], ConfigError, DeclarationServices>;
  /** The Convex function for `<module>:<name>`. A generated module exports it under `name`. */
  readonly serve: (name: string) => ServedFunction;
}

/** What {@link serve} gives for a declaration that is known only at run time. */
type ServedFunction =
  | RegisteredQuery<"public" | "internal", any, Promise<any>>
  | RegisteredMutation<"public" | "internal", any, Promise<any>>
  | RegisteredAction<"public" | "internal", any, Promise<any>>;

export const isModule = (value: unknown): value is AnyModule =>
  typeof value === "function" && TypeId in value;

/**
 * Exploration: one Convex module as a class: its name, its functions, the
 * Layer that implements them, and its runtime. It replaces a file in
 * `convex/`. `Convex.Functions` takes every module of the app in `modules`
 * and pushes them together.
 *
 * `Self` is not used yet.
 *
 * **Example:** A module of the default runtime
 * ```typescript
 * export class MessagesModule extends Convex.Module<MessagesModule>()(
 *   "messages",
 *   { main: import.meta.url, functions: [AddMessage, ListMessages], tables: [Messages] },
 *   MessagesLive,
 * ) {}
 * ```
 *
 * **Example:** A module that runs in Node.js
 * ```typescript
 * export class DigestModule extends Convex.Module<DigestModule>()(
 *   "digest",
 *   { main: import.meta.url, functions: [Sha256], runtime: "node" },
 *   DigestLive,
 * ) {}
 * ```
 */
export const Module =
  <_Self>() =>
  <
    const Name extends string,
    const Functions extends ReadonlyArray<Declaration & { readonly path: `${Name}:${string}` }>,
  >(
    name: Name,
    props: ModuleProps<Functions>,
    layer: Layer.Layer<Functions[number]["Identifier"], ConfigError, DeclarationServices>,
  ): ModuleClass<Name, Functions> =>
    class {
      static readonly [TypeId]: typeof TypeId = TypeId;
      static readonly module = name;
      static readonly main = props.main;
      static readonly runtime = props.runtime ?? "default";
      static readonly functions = props.functions;
      static readonly tables = props.tables ?? [];
      static readonly layer = layer;
      static readonly serve = (exportName: string) => {
        const path = `${name}:${exportName}`;
        const fn = props.functions.find((declaration) => declaration.path === path);
        if (fn === undefined) {
          throw new Error(`The Convex module "${name}" does not list a function "${path}".`);
        }
        return serve(fn, layer);
      };
    };
