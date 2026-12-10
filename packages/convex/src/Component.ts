import { type AnyChildComponents, componentsGeneric, type FunctionReference } from "convex/server";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import type { CronJob } from "./CronJob.ts";
import {
  ActionRunner,
  answerOf,
  type Args,
  encodeArgs,
  type Failure,
  type FunctionDeclaration,
  type FunctionKind,
  MutationRunner,
  QueryRunner,
  type Success,
} from "./Function.ts";
import type { AnyFunctionModule, FunctionPaths, ModuleClassesByName } from "./Module.ts";
import type { Table } from "./Table.ts";

/**
 * References to the functions of a component whose type is not known: any
 * path is a reference to a function of any kind, with any arguments. It is
 * the type that Convex gives to `componentsGeneric()`.
 */
export type AnyComponentReference = {
  readonly [name: string]: AnyComponentReference;
} & FunctionReference<any, any>;

/**
 * A Convex component from a package that the app mounts: `app.use(...)` in a
 * hand-written `convex.config.ts`.
 */
export interface Component<Name extends string = string, Api = AnyComponentReference> {
  /** The name that the app mounts the component under. It is its key in `components`. */
  readonly name: Name;
  /** The import specifier of the component's definition, such as `@convex-dev/rate-limiter/convex.config`. */
  readonly from: string;
  /** References to the functions of the component, for `Convex.callQuery` and its siblings. */
  readonly api: Api;
}

/** What {@link Component} takes for a component from a package. */
export interface ComponentProps {
  /** The import specifier of the component's definition: its `convex.config` file. */
  readonly from: string;
}

/**
 * What {@link Component} takes for a component that the app defines: the
 * props that `Convex.Functions` has for the app. A component has no auth
 * config and no Node.js module, and it reads no variable of the deployment.
 * It cannot have HTTP routes or mount a component yet.
 */
export interface LocalComponentProps<Modules> {
  /**
   * The files of functions of the component: each a class made with
   * `Convex.Module`, under the name of its module. The paths of a class's
   * functions start with that name, and do not hold the name of the
   * component.
   */
  readonly modules: ModuleClassesByName<Modules>;
  /** The tables of the component. Only its own functions read and write them. */
  readonly schema?: ReadonlyArray<Table<any, any, any>>;
  /** The scheduled jobs of the component, each under its name. A job runs a function of the component. */
  readonly crons?: Readonly<Record<string, CronJob<FunctionPaths<Modules>>>>;
}

/** What `Convex.Functions` reads from a component that the app defines. */
export interface AnyLocalComponent<Name extends string = string> {
  /** The name that the app mounts the component under. It is its key in `components`. */
  readonly name: Name;
  readonly modules: Readonly<Record<string, AnyFunctionModule>>;
  readonly schema?: ReadonlyArray<Table<any, any, any>> | undefined;
  readonly crons?: Readonly<Record<string, CronJob>> | undefined;
}

/** The service that runs a function of `Kind` by its reference. */
export type RunnerOf<Kind extends FunctionKind> = Kind extends "query"
  ? QueryRunner
  : Kind extends "mutation"
    ? MutationRunner
    : ActionRunner;

/**
 * The functions of a component that the app can call: the ones that the
 * classes in `Modules` list and that are not internal.
 */
export type ComponentFunctions<Modules> = {
  [Name in keyof Modules]: Modules[Name] extends { readonly functions: ReadonlyArray<infer F> }
    ? Extract<F, { readonly internal: false }>
    : never;
}[keyof Modules];

/** A component that the app defines, made with {@link Component}. */
export interface LocalComponent<
  Name extends string = string,
  Modules = Record<string, AnyFunctionModule>,
> extends AnyLocalComponent<Name> {
  /**
   * Calls a function of the component from a function of the app, typed by
   * its declaration. The arguments, the result and a typed failure go through
   * the schemas of the declaration, as with `Convex.run`. A query can call a
   * query, a mutation also a mutation, and an action all three. A call from a
   * query or a mutation is a part of its transaction.
   */
  readonly run: <F extends ComponentFunctions<Modules> & FunctionDeclaration>(
    fn: F,
    args: Args<F>,
  ) => Effect.Effect<Success<F>, Failure<F> | Schema.SchemaError, RunnerOf<F["kind"]>>;
}

/** A component in `components` of `Convex.Functions`: from a package, or defined by the app. */
export type AnyComponent<Name extends string = string> =
  | Component<Name, unknown>
  | AnyLocalComponent<Name>;

/** Whether a component is defined by the app, with `modules`. */
export const isLocalComponent = (component: AnyComponent): component is AnyLocalComponent =>
  "modules" in component;

/**
 * `components` of `Convex.Functions`: each component under the name that the
 * app mounts it under. The types refuse a component under another name than
 * its own.
 */
export type ComponentsByName<Components> = {
  readonly [Name in keyof Components]: AnyComponent<Name & string>;
};

/** A node of Convex's proxy of the mounted components: a reference, and the path to deeper ones. */
type ComponentNode = AnyChildComponents[string][string];

/**
 * The reference to the function `path` of the component that is mounted as
 * `component`: `components.<component>.<module>.<name>` in a hand-written
 * app. Convex's own proxy makes it.
 */
const referenceIn = (component: string, path: string): ComponentNode => {
  const colon = path.lastIndexOf(":");
  const [first = "", ...rest] = [...path.slice(0, colon).split("/"), path.slice(colon + 1)];
  let node = componentsGeneric()[component]?.[first];
  for (const key of rest) node = node?.[key];
  if (colon === -1 || node === undefined) {
    throw new Error(`"${path}" of the component "${component}" is not the path of a function.`);
  }
  return node;
};

const local = (
  name: string,
  props: LocalComponentProps<unknown>,
): LocalComponent<string, never> => {
  const modules: Readonly<Record<string, AnyFunctionModule>> = props.modules;
  const run = Effect.fn(function* <F extends FunctionDeclaration>(fn: F, args: Args<F>) {
    const listed = Object.entries(modules).some(
      ([module, { functions }]) =>
        fn.path.startsWith(`${module}:`) && functions.some((other) => other.path === fn.path),
    );
    if (!listed || fn.internal) {
      return yield* Effect.die(
        new Error(
          `The component "${name}" has no public function "${fn.path}". The app calls only a function that a class in \`modules\` of the component lists and that is not internal.`,
        ),
      );
    }
    const encoded = yield* encodeArgs(fn, args);
    const reference = referenceIn(name, fn.path);
    switch (fn.kind) {
      case "query": {
        const runQuery = yield* QueryRunner;
        return yield* answerOf(fn, () => runQuery(reference, encoded));
      }
      case "mutation": {
        const runMutation = yield* MutationRunner;
        return yield* answerOf(fn, () => runMutation(reference, encoded));
      }
      case "action": {
        const runAction = yield* ActionRunner;
        return yield* answerOf(fn, () => runAction(reference, encoded));
      }
    }
  });
  return {
    name,
    modules,
    schema: props.schema,
    crons: props.crons,
    // The kind of the declaration picks the runner. The types of the generic call cannot follow that.
    run: run as LocalComponent<string, never>["run"],
  };
};

/**
 * A component of the app, with the name that the app mounts it under.
 * `Convex.Functions` takes the value in `components`. There are two kinds.
 *
 * A component from a package has `from`: the import specifier of its
 * definition. `Api` is the type of its functions, which the package exports.
 * Without it every reference is untyped. A handler calls a function through
 * `api`, with `Convex.callQuery` and its siblings.
 *
 * A component that the app defines has the props of the app: `modules`,
 * `schema` and `crons`. Its tables are its own: the app reads and writes
 * them only through the functions of the component. A handler calls a
 * function with `run` and the declaration. A declaration does not hold the
 * name of the component, so its path is `log:append`, not
 * `audit/log:append`.
 *
 * **Example:** A component from a package
 * ```typescript
 * import type { ComponentApi } from "@convex-dev/sharded-counter/_generated/component.js";
 *
 * export const Counter = Convex.Component<ComponentApi>()("shardedCounter", {
 *   from: "@convex-dev/sharded-counter/convex.config",
 * });
 *
 * // In a handler of a mutation:
 * yield* Convex.callMutation(Counter.api.public.add, { name: "hits", count: 1 });
 *
 * // In the stack:
 * components: { shardedCounter: Counter }
 * ```
 *
 * **Example:** A component that the app defines
 * ```typescript
 * export const Audit = Convex.Component()("audit", {
 *   schema: [Entries],
 *   modules: { log: LogModule },
 * });
 *
 * // In a handler of a mutation of the app:
 * yield* Audit.run(Append, { action: "messages:add", detail: body });
 *
 * // In the stack:
 * components: { audit: Audit }
 * ```
 */
export const Component = <Api = AnyComponentReference>() => {
  function component<const Name extends string>(
    name: Name,
    props: ComponentProps,
  ): Component<Name, Api>;
  function component<const Name extends string, const Modules>(
    name: Name,
    props: LocalComponentProps<Modules>,
  ): LocalComponent<Name, Modules>;
  function component(
    name: string,
    props: ComponentProps | LocalComponentProps<unknown>,
  ): Component<string, Api> | LocalComponent<string, never> {
    if (!("from" in props)) return local(name, props);
    return {
      name,
      from: props.from,
      // Convex's own proxy: it makes a reference for each path that is read. The
      // type of the component's package says which paths exist.
      api: componentsGeneric()[name] as Api,
    };
  }
  return component;
};
