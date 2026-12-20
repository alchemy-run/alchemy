import { type AnyChildComponents, componentsGeneric } from "convex/server";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import type { CronJob } from "./CronJob.ts";
import {
  type Args,
  type Failure,
  type FunctionDeclaration,
  runAt,
  type RunnerOf,
  type Success,
} from "./Function.ts";
import type { ServedHttp } from "./Http.ts";
import { splitPath } from "./internal/layers/glue.ts";
import {
  definition,
  type Child,
  type DefinitionProps,
  type Installation,
  type ServerFunction,
} from "./internal/server/definition.ts";
import { type DeclarationsOf, FunctionSource, type ServedFunction } from "./Serve.ts";
import type { SchemaInput } from "./Table.ts";

/**
 * A Convex component from a package that the app mounts: `app.use(...)` in a
 * hand-written `convex.config.ts`.
 */
export interface Component<Api> extends ComponentProps {
  /** The name the app uses to mount and call this component. */
  readonly name: string;
  /** References to the functions of the component, for `Convex.callQuery` and its siblings. */
  readonly api: Api;
}

/** How an app or another component mounts a component: the options of `app.use(...)`. */
export interface MountProps {
  /** Where the component's HTTP routes are served, such as `/oauth/github`. */
  readonly httpPrefix?: string | undefined;
  /**
   * The component's variables, each with the **name** of the variable that it
   * reads from the parent. Set the value in the root server's `env`.
   */
  readonly env?: Readonly<Record<string, string>> | undefined;
}

/** Parent-specific options for one installation. The name selects its data and functions. */
export interface MountOptions extends MountProps {
  /** Defaults to the name passed to Convex.Component. Changing it selects a different data namespace. */
  readonly name?: string | undefined;
}

type Mountable<T> = T & { readonly mount: (options: MountOptions) => T };

/** What {@link Component} takes for a component from a package. */
export interface ComponentProps extends MountProps {
  /** The import specifier of the component's definition: its `convex.config` file. */
  readonly from: string;
  /** Use `import.meta.url` in the module declaring the component. Its package resolves `from`. */
  readonly main: string;
}

/**
 * What {@link Component} takes for a component that the app defines: the
 * props that `Convex.Functions` has for the app. Convex gives a component no
 * auth config and no Node.js module.
 *
 * A variable that a Layer reads with `Config` in its constructor reaches the
 * component by itself, as in the app. Name one that is only read in a handler
 * or a route in `env`.
 */
export interface LocalComponentProps<Fns extends ReadonlyArray<ServedFunction>> extends MountProps {
  /** The component's functions use their own paths, without a component prefix. */
  readonly functions: Fns;
  /** Only the component's functions can access these tables. */
  readonly schema?: SchemaInput | undefined;
  /** A scheduled job calls a mutation or action in this component. */
  readonly crons?: ReadonlyArray<CronJob<DeclarationsOf<Fns>["path"]>> | undefined;
  /** The routes of the component, made with `Convex.http`. They are served under `httpPrefix`. */
  readonly http?: ServedHttp | undefined;
  /** The components inside this one. Only this component can call them. */
  readonly components?: ReadonlyArray<AnyComponent> | undefined;
}

/** The component's mount name and the code and data it owns. */
export interface AnyLocalComponent extends LocalComponentProps<ReadonlyArray<ServedFunction>> {
  readonly name: string;
}

/** The app can call only the public functions served by this component. */
export type ComponentFunctions<Fns extends ReadonlyArray<ServedFunction>> = Extract<
  DeclarationsOf<Fns>,
  FunctionDeclaration & { readonly internal: false }
>;

/** A component defined by the app. */
export interface LocalComponent<
  Fns extends ReadonlyArray<ServedFunction> = ReadonlyArray<ServedFunction>,
> extends LocalComponentProps<Fns> {
  readonly name: string;
  /**
   * Calls a function of the component from a function of the app, typed by
   * its declaration. The arguments, the result and a typed failure go through
   * the schemas of the declaration, as with `Convex.run`. A query can call a
   * query, a mutation also a mutation, and an action all three. A call from a
   * query or a mutation is a part of its transaction.
   */
  readonly run: <F extends ComponentFunctions<Fns> & FunctionDeclaration>(
    fn: F,
    args: Args<F>,
  ) => Effect.Effect<Success<F>, Failure<F> | Schema.SchemaError, RunnerOf<F["kind"]>>;
}

/** A component in `components` of `Convex.Functions`: from a package, or defined by the app. */
export type AnyComponent = Component<unknown> | AnyLocalComponent;

/** A node of Convex's proxy of the mounted components: a reference, and the path to deeper ones. */
type ComponentNode = AnyChildComponents[string][string];

/**
 * The reference to the function `path` of the component that is mounted as
 * `component`: `components.<component>.<module>.<name>` in a hand-written
 * app. Convex's own proxy makes it.
 */
const referenceIn = (component: string, path: string): ComponentNode => {
  const { module, name } = splitPath(path);
  const [first = "", ...rest] = [...module.split("/"), name];
  let node = componentsGeneric()[component]?.[first];
  for (const key of rest) node = node?.[key];
  if (!path.includes(":") || node === undefined) {
    throw new Error(`"${path}" of the component "${component}" is not the path of a function.`);
  }
  return node;
};

const componentRun =
  <Public extends FunctionDeclaration>(
    name: string,
    functions: readonly Pick<FunctionDeclaration, "path">[],
  ) =>
  <F extends Public>(fn: F, args: Args<F>) => {
    if (!functions.includes(fn) || fn.internal) {
      return Effect.die(
        new Error(
          `The component "${name}" has no public function "${fn.path}". List a public function in the component’s \`functions\`.`,
        ),
      );
    }
    return runAt(fn, referenceIn(name, fn.path), args);
  };

type ComponentRun<Fns extends readonly ServerFunction[]> = ReturnType<
  typeof componentRun<Extract<Fns[number], { readonly internal: false }>>
>;

export type ComponentDeclaration<
  Name extends string,
  Fns extends readonly ServerFunction[],
  Children extends readonly Child[],
> = ReturnType<typeof definition<Name, Fns, Children>> &
  MountProps & {
    readonly kind: "component";
    /** Install this definition under a parent. All mounts share its implementation Layer. */
    readonly mount: (options: MountOptions) => Installation<
      ComponentDeclaration<Name, Fns, Children>
    > &
      DefinitionProps<Fns, Children> & {
        readonly run: ComponentRun<Fns>;
      };
    readonly run: ComponentRun<Fns>;
  };

const declared = <
  const Name extends string,
  const Fns extends readonly ServerFunction[],
  const Children extends readonly Child[],
>(
  name: Name,
  props: DefinitionProps<Fns, Children> & MountProps,
): ComponentDeclaration<Name, Fns, Children> => {
  const run = (mount: string) =>
    componentRun<Extract<Fns[number], { readonly internal: false }>>(mount, props.functions);
  const component: ComponentDeclaration<Name, Fns, Children> = {
    ...definition(name, props),
    kind: "component",
    run: run(name),
    mount: ({ name: alias = name, env = props.env, httpPrefix = props.httpPrefix }) => ({
      ...props,
      name: alias,
      env,
      httpPrefix,
      definition: component,
      run: run(alias),
    }),
  };
  return component;
};

/**
 * A local component for a server declares its functions and supplies their Layers separately.
 * The parent merges the default export with its own handlers. Only public declarations can be called with `run`.
 *
 * ```typescript
 * export const Archive = Convex.Component("archive", { functions: [Save, Recent] });
 * export default Archive.make({ main: import.meta.url }, Layer.mergeAll(SaveLive, RecentLive));
 * ```
 *
 * List `Archive` directly in `components` to use its default name. Call `mount`
 * in the parent to choose a name, HTTP prefix or environment bindings. Each
 * name gets its own data. Supply `ArchiveLive` once, even with multiple mounts.
 *
 * ```typescript
 * const Morning = Archive.mount({ name: "morning" });
 * const Evening = Archive.mount({ name: "evening" });
 * export const Press = Convex.Server("Press", { functions: [Publish], components: [Morning, Evening] });
 * export default Press.make({ main: import.meta.url }, Layer.mergeAll(PublishLive, ArchiveLive));
 *
 * // In a handler, call the chosen installation:
 * yield* Morning.run(Recent, {});
 * ```
 *
 * `Convex.Functions` takes the value in `components`. There are two kinds.
 *
 * A component from a package has `from`: the import specifier of its
 * definition. `Api` is the type of its functions, which the package exports.
 * Without it the API is unknown. A handler calls a function through
 * `api`, with `Convex.callQuery` and its siblings.
 *
 * A component that the app defines has the props of the app: `functions`,
 * `schema`, `crons`, `http` and `components` of its own. Its tables are its own: the app reads and writes
 * them only through the functions of the component. A handler calls a
 * function with `run` and the declaration. A declaration does not hold the
 * name of the component, so its path is `log:append`, not
 * `audit/log:append`.
 *
 * **Example:** A component from a package
 * ```typescript
 * import type { ComponentApi } from "@convex-dev/sharded-counter/_generated/component.js";
 *
 * export const Counter = Convex.Component<ComponentApi>("shardedCounter", {
 *   main: import.meta.url,
 *   from: "@convex-dev/sharded-counter/convex.config",
 * });
 *
 * // In a handler of a mutation:
 * yield* Convex.callMutation(Counter.api.public.add, { name: "hits", count: 1 });
 *
 * // In the stack:
 * components: [Counter]
 * ```
 *
 * **Example:** A component with HTTP routes and variables
 * ```typescript
 * const GitHub = Convex.Component<GitHubApi>("authGithub", {
 *   main: import.meta.url,
 *   from: "@convex-dev/auth/components/github/convex.config",
 * }).mount({
 *   httpPrefix: "/oauth/github",
 *   env: { CLIENT_ID: "AUTH_GITHUB_CLIENT_ID", CLIENT_SECRET: "AUTH_GITHUB_CLIENT_SECRET" },
 * });
 *
 * // In the stack:
 * components: [GitHub],
 * env: { AUTH_GITHUB_CLIENT_ID: clientId, AUTH_GITHUB_CLIENT_SECRET: clientSecret },
 * ```
 *
 * **Example:** A component that the app defines
 * ```typescript
 * export const Audit = Convex.Component("audit", {
 *   schema: [Entries],
 *   functions: [append, latest],
 * });
 *
 * // In a handler of a mutation of the app:
 * yield* Audit.run(Append, { action: "messages:add", detail: body });
 *
 * // In the stack:
 * components: [Audit]
 * ```
 *
 * **Example:** A component with routes and a component inside it
 * ```typescript
 * export const Shop = Convex.Component("shop", {
 *   functions: [order],
 *   http: ShopHttp,
 *   components: [Audit],
 * }).mount({ httpPrefix: "/shop" });
 * ```
 */
export function Component<Api>(name: string, props: ComponentProps): Mountable<Component<Api>>;
export function Component<const Name extends string>(
  name: Name,
  props: DefinitionProps<readonly [], readonly []> & MountProps,
): ComponentDeclaration<Name, readonly [], readonly []>;
export function Component<
  const Name extends string,
  const Fns extends readonly ServerFunction[],
  const Children extends readonly Child[] = readonly [],
>(
  name: Name,
  props: DefinitionProps<Fns, Children> & MountProps,
): ComponentDeclaration<Name, Fns, Children>;
export function Component<const Fns extends ReadonlyArray<ServedFunction>>(
  name: string,
  props: LocalComponentProps<Fns>,
): Mountable<LocalComponent<Fns>>;
export function Component(
  name: string,
  props:
    | ComponentProps
    | LocalComponentProps<readonly ServedFunction[]>
    | (DefinitionProps & MountProps),
): Component<unknown> | LocalComponent | Child {
  if ("from" in props) {
    return mountable(name, props, (alias) => ({ api: componentsGeneric()[alias] }));
  }
  if (isServed(props)) {
    const functions = props.functions.map((served) => served[FunctionSource].fn);
    return mountable(name, props, (alias) => ({ run: componentRun(alias, functions) }));
  }
  return declared(name, props);
}

// Direct pushes already combine the definition and its default installation.
const mountable = <P extends ComponentProps | LocalComponentProps<readonly ServedFunction[]>, T>(
  name: string,
  props: P,
  calls: (alias: string) => T,
) => ({
  ...props,
  name,
  ...calls(name),
  mount: ({
    name: alias = name,
    env = props.env,
    httpPrefix = props.httpPrefix,
  }: MountOptions) => ({
    ...props,
    env,
    httpPrefix,
    name: alias,
    ...calls(alias),
  }),
});

const isServed = (
  props: LocalComponentProps<readonly ServedFunction[]> | (DefinitionProps & MountProps),
): props is LocalComponentProps<readonly ServedFunction[]> =>
  props.functions.some((fn) => FunctionSource in fn);
