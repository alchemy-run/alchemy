import { componentsGeneric, type FunctionReference } from "convex/server";

/**
 * References to the functions of a component whose type is not known: any
 * path is a reference to a function of any kind, with any arguments. It is
 * the type that Convex gives to `componentsGeneric()`.
 */
export type AnyComponentReference = {
  readonly [name: string]: AnyComponentReference;
} & FunctionReference<any, any>;

/**
 * A Convex component that the app mounts: `app.use(...)` in a hand-written
 * `convex.config.ts`.
 */
export interface Component<Name extends string = string, Api = AnyComponentReference> {
  /** The name that the app mounts the component under. It is its key in `components`. */
  readonly name: Name;
  /** The import specifier of the component's definition, such as `@convex-dev/rate-limiter/convex.config`. */
  readonly from: string;
  /** References to the functions of the component, for `Convex.callQuery` and its siblings. */
  readonly api: Api;
}

/** What {@link Component} takes besides the name. */
export interface ComponentProps {
  /** The import specifier of the component's definition: its `convex.config` file. */
  readonly from: string;
}

/**
 * `components` of `Convex.Functions`: each component under the name that the
 * app mounts it under. The types refuse a component under another name than
 * its own.
 */
export type ComponentsByName<Components> = {
  readonly [Name in keyof Components]: Component<Name & string, unknown>;
};

/**
 * A component of the app, with the name that the app mounts it under. `Api`
 * is the type of the component's functions, which its package exports.
 * Without it every reference is untyped.
 *
 * `Convex.Functions` takes the value in `components`, and writes the import
 * of the definition: Convex finds a component only from a static import in
 * `convex.config.ts`. A handler calls a function through `api`.
 *
 * **Example:** Mount a component and call it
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
 */
export const Component =
  <Api = AnyComponentReference>() =>
  <const Name extends string>(name: Name, props: ComponentProps): Component<Name, Api> => ({
    name,
    from: props.from,
    // Convex's own proxy: it makes a reference for each path that is read. The
    // type of the component's package says which paths exist.
    api: componentsGeneric()[name] as Api,
  });
