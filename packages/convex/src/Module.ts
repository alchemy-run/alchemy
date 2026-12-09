import type { RegisteredAction, RegisteredMutation, RegisteredQuery } from "convex/server";
import type { ConfigError } from "effect/Config";
import type * as Context from "effect/Context";
import type * as Layer from "effect/Layer";
import type { FunctionDeclaration } from "./Function.ts";
import { type DeclarationServices, serve } from "./Serve.ts";

/** A declaration class: the tag a Layer provides, with what it says about the function. */
type Declaration = FunctionDeclaration & Context.Key<any, any>;

/** Where a module runs: Convex's default runtime, or Node.js. */
export type ModuleRuntime = "default" | "node";

/** @internal */
export const ModuleTypeId = Symbol.for("@alchemy.run/convex/Module");

/**
 * The file of the functions folder that a class stands for: a file of
 * functions, or one of the files to which Convex gives a meaning.
 */
export type ModuleKind = "functions" | "schema" | "crons" | "http";

/** What every module class has. `Convex.Functions` takes these in `modules`. */
export interface ModuleBase {
  readonly [ModuleTypeId]: typeof ModuleTypeId;
  readonly kind: ModuleKind;
  /** The file that exports the class. */
  readonly main: string;
}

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
}

/** What `Convex.Functions` reads from a class made with {@link Module}. */
export interface AnyFunctionModule extends ModuleBase {
  readonly kind: "functions";
  /** The module part of its functions' paths, such as `messages`. */
  readonly module: string;
  readonly runtime: ModuleRuntime;
  readonly functions: ReadonlyArray<Declaration>;
  readonly layer: Layer.Layer<any, ConfigError, DeclarationServices>;
}

export interface ModuleClass<
  Name extends string,
  Functions extends ReadonlyArray<Declaration>,
> extends AnyFunctionModule {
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

export const isModule = (value: unknown): value is ModuleBase =>
  typeof value === "function" && ModuleTypeId in value;

/**
 * Exploration: one Convex module as a class: its name, its functions, the
 * Layer that implements them, and its runtime. It replaces a file of
 * functions in `convex/`. `Convex.Functions` takes every module of the app
 * in `modules` and pushes them together.
 *
 * `Self` is not used yet.
 *
 * **Example:** A module of the default runtime
 * ```typescript
 * export class MessagesModule extends Convex.Module<MessagesModule>()(
 *   "messages",
 *   { main: import.meta.url, functions: [AddMessage, ListMessages] },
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
      static readonly [ModuleTypeId]: typeof ModuleTypeId = ModuleTypeId;
      static readonly kind = "functions";
      static readonly module = name;
      static readonly main = props.main;
      static readonly runtime = props.runtime ?? "default";
      static readonly functions = props.functions;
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
