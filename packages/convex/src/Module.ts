import type { RegisteredAction, RegisteredMutation, RegisteredQuery } from "convex/server";
import type { ConfigError } from "effect/Config";
import type * as Context from "effect/Context";
import type * as Layer from "effect/Layer";
import type { FunctionDeclaration, FunctionKind } from "./Function.ts";
import type { ModuleFile } from "./ModuleFile.ts";
import { type DeclarationServices, serve } from "./Serve.ts";

/** A declaration class: the tag a Layer provides, with what it says about the function. */
type Declaration = FunctionDeclaration & Context.Key<any, any>;

/** Where a module runs: Convex's default runtime, or Node.js. */
export type ModuleRuntime = "default" | "node";

/** @internal */
export const ModuleTypeId = Symbol.for("@alchemy.run/convex/Module");

/**
 * The file of the functions folder that a class stands for: a file of
 * functions, or `http.ts`.
 */
export type ModuleKind = "functions" | "http";

/** What a class with a file of its own has. */
export interface ModuleBase {
  readonly [ModuleTypeId]: typeof ModuleTypeId;
  readonly kind: ModuleKind;
  /** The file that exports the class. */
  readonly main: string;
}

/** The functions of a module: at least one. */
type Declarations = readonly [Declaration, ...ReadonlyArray<Declaration>];

/** What {@link Module} takes besides the Layer. */
export interface ModuleProps<Functions extends Declarations> {
  /**
   * The file that exports the class: `import.meta.url`. Alchemy bundles the
   * module from it.
   */
  readonly main: string;
  /**
   * Every function of the module. The Layer implements each of them. Their
   * paths start with the name that the module gets in `modules` of
   * `Convex.Functions`.
   */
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
  readonly runtime: ModuleRuntime;
  readonly functions: ReadonlyArray<Declaration>;
  readonly layer: Layer.Layer<any, ConfigError, DeclarationServices>;
}

/**
 * A class of a module whose functions come from elsewhere, such as from a
 * library on top of Convex. It knows the names of its functions and gives
 * each one on `serve`. Alchemy builds no Layer of it at deploy. The key in
 * `modules` is its name, and the paths of its functions start with it.
 */
export interface ServedModule<Name extends string = string> extends ModuleBase {
  readonly kind: "functions";
  readonly runtime: ModuleRuntime;
  /** The functions of the module: the part of each path after the colon, and its kind. */
  readonly exports: ReadonlyArray<{ readonly name: Name; readonly kind: FunctionKind }>;
  /** The Convex function `name`. A generated module exports it under `name`. */
  readonly serve: (name: string) => ServedFunction;
}

/** Whether a class is a {@link ServedModule}, and not made with {@link Module}. */
export const isServedModule = (value: unknown): value is ServedModule =>
  isModule(value) && "exports" in value;

/** The class that {@link Module} makes. */
export interface ModuleClass<Functions extends Declarations> extends AnyFunctionModule {
  new (_: never): {};
  readonly functions: Functions;
  readonly layer: Layer.Layer<Functions[number]["Identifier"], ConfigError, DeclarationServices>;
  /** The Convex function whose path ends with `:<name>`. A generated module exports it under `name`. */
  readonly serve: (name: string) => ServedFunction;
}

/**
 * `modules` of a component that the app defines: each class under the name
 * of its Convex module, such as `messages` or `stats/channels`. The types
 * refuse a class under a name that the paths of its functions do not start
 * with.
 */
export type ModuleClassesByName<Modules> = {
  readonly [Name in keyof Modules]: Modules[Name] &
    AnyFunctionModule & {
      readonly functions: ReadonlyArray<{ readonly path: `${Name & string}:${string}` }>;
    };
};

/**
 * `modules` of `Convex.Functions`: under the name of each Convex module a
 * class, as in {@link ModuleClassesByName}, or a file made with
 * `Convex.moduleFile`.
 */
export type ModulesByName<Modules> = {
  readonly [Name in keyof Modules]: ModuleUnder<Name & string, Modules[Name]>;
};

/** What `modules` takes under `Name` for a class or a file `Module`. */
type ModuleUnder<Name extends string, Module> = Module extends ModuleFile
  ? ModuleFile
  : Module extends ServedModule
    ? Module
    : Module &
        AnyFunctionModule & {
          readonly functions: ReadonlyArray<{ readonly path: `${Name}:${string}` }>;
        };

/**
 * The path of every function that the modules in `Modules` list. A file
 * that names no function can hold any path of its module.
 */
export type FunctionPaths<Modules> = {
  [Name in keyof Modules]: PathsUnder<Name & string, Modules[Name]>;
}[keyof Modules];

/** The paths of the functions of a class or a file `Module` under `Name`. */
type PathsUnder<Name extends string, Module> =
  Module extends ModuleFile<infer Functions>
    ? `${Name}:${Functions}`
    : Module extends ServedModule<infer Functions>
      ? `${Name}:${Functions}`
      : Module extends {
            readonly functions: ReadonlyArray<{ readonly path: infer Path extends string }>;
          }
        ? Path
        : never;

/** What {@link serve} gives for a declaration that is known only at run time. */
type ServedFunction =
  | RegisteredQuery<"public" | "internal", any, Promise<any>>
  | RegisteredMutation<"public" | "internal", any, Promise<any>>
  | RegisteredAction<"public" | "internal", any, Promise<any>>;

/** Whether a value is a class made with {@link Module} or `Convex.HttpModule`. */
export const isModule = (value: unknown): value is ModuleBase =>
  typeof value === "function" && ModuleTypeId in value;

/**
 * One file of functions of the functions folder as a class: its functions,
 * the Layer that implements them, and its runtime.
 * `Convex.Functions` takes every module of the app in `modules`, each under
 * its name, and pushes them together. The class has no name of its own: the
 * paths of its functions say it, and the key in `modules` says it again.
 *
 * `Self` is not used yet.
 *
 * **Example:** A module of the default runtime
 * ```typescript
 * export class MessagesModule extends Convex.Module<MessagesModule>()(
 *   { main: import.meta.url, functions: [AddMessage, ListMessages] },
 *   MessagesLive,
 * ) {}
 * ```
 *
 * **Example:** A module that runs in Node.js
 * ```typescript
 * export class DigestModule extends Convex.Module<DigestModule>()(
 *   { main: import.meta.url, functions: [Sha256], runtime: "node" },
 *   DigestLive,
 * ) {}
 * ```
 */
export const Module =
  <_Self>() =>
  <const Functions extends Declarations>(
    props: ModuleProps<Functions>,
    layer: Layer.Layer<Functions[number]["Identifier"], ConfigError, DeclarationServices>,
  ): ModuleClass<Functions> =>
    class {
      static readonly [ModuleTypeId]: typeof ModuleTypeId = ModuleTypeId;
      static readonly kind = "functions";
      static readonly main = props.main;
      static readonly runtime = props.runtime ?? "default";
      static readonly functions = props.functions;
      static readonly layer = layer;
      static readonly serve = (exportName: string) => {
        const fn = props.functions.find((declaration) =>
          declaration.path.endsWith(`:${exportName}`),
        );
        if (fn === undefined) {
          throw new Error(
            `The Convex module in ${props.main} does not list a function whose path ends with ":${exportName}".`,
          );
        }
        return serve(fn, layer);
      };
    };
