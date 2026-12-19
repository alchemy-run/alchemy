import type { ConfigError } from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Component, MountProps } from "../../Component.ts";
import type { CronJob } from "../../CronJob.ts";
import type { FunctionDeclaration } from "../../Function.ts";
import type { ServedHttp } from "../../Http.ts";
import type { DeclarationServices } from "../../Serve.ts";
import type { SchemaInput } from "../../Table.ts";
import { nextDeclarationId } from "../declare.ts";

export type ServerFunction = FunctionDeclaration & Context.Key<any, any>;
/** Only the root server's functions are available to browser clients. */
export interface ServerFunctions<Fns extends readonly ServerFunction[]> {
  readonly kind: "server";
  readonly functions: Fns;
}

export interface DefinitionProps<
  Fns extends readonly ServerFunction[] = readonly ServerFunction[],
  Children extends readonly Child[] = readonly Child[],
> {
  /** The complete set of functions at this level of the app. */
  readonly functions: Fns;
  readonly schema?: SchemaInput | undefined;
  /** Jobs can target only functions from this declaration. */
  readonly crons?: readonly CronJob<Fns[number]["path"]>[] | undefined;
  readonly http?: ServedHttp | undefined;
  /** Mount a package or a local component whose registration the parent provides. */
  readonly components?: Children | undefined;
}

export type Child = Component<unknown> | (Definition & MountProps & { readonly kind: "component" });

/** The declaration is available synchronously, before Convex runs any handler. */
export interface Definition<R = Owner<string, readonly ServerFunction[]>> extends DefinitionProps {
  readonly name: string;
  readonly registration: Context.Key<R, Registration>;
}

/** A separate tree of unbuilt Layers. A component never builds its parent's handlers. */
export interface Registration {
  readonly source?: ServerSource | undefined;
  readonly handlers: Layer.Layer<any, ConfigError, DeclarationServices>;
  readonly children: ReadonlyMap<string, Registration>;
}

export interface ServerSource {
  /** The module exporting the declaration by name and its registration Layer as default. */
  readonly main: string;
  /** The declaration's export, by default the server's logical id. */
  readonly exportName?: string;
}

export interface Owner<Name extends string, Fns extends readonly ServerFunction[]> {
  readonly owner: Name;
  readonly functions: Fns;
}

type ChildRequirements<C> = C extends { registration: Context.Key<infer R, Registration> }
  ? R
  : never;

export const definition = <
  const Name extends string,
  const Fns extends readonly ServerFunction[],
  const Children extends readonly Child[],
>(
  name: Name,
  props: DefinitionProps<Fns, Children>,
) => {
  type Handlers = Fns[number]["Identifier"];
  type Requires = ChildRequirements<Children[number]>;
  // Multiple components, even siblings imported from different packages, can
  // use the same function paths. Only the declaration's service key identifies it.
  class Key extends Context.Service<Key, Registration>()(
    `Convex.Registration/${name}/${nextDeclarationId()}`,
  ) {
    declare readonly owner: Name;
    declare readonly functions: Fns;
  }
  const registration: Context.Key<Owner<Name, Fns>, Registration> = Key;
  // Project just this declaration’s handlers out of the supplied services.
  const make = (): Layer.Layer<Handlers, never, Handlers> =>
    Layer.effectContext(Effect.map(Effect.context<Handlers>(), Context.pick(...props.functions)));

  // Capture the fully provided handler Layer as a value. Only child
  // registrations are evaluated here, so each Layer builds in its own runtime.
  const register =
    (source?: ServerSource) =>
    (handlers: Layer.Layer<Handlers, ConfigError, DeclarationServices>) =>
      Layer.effect(
        registration,
        Effect.gen(function* () {
          const supplied = yield* Effect.context<Requires>();
          const children = new Map<string, Registration>();
          for (const child of props.components ?? []) {
            if ("registration" in child) {
              const entry = Context.getOrUndefined(supplied, child.registration);
              if (!entry)
                return yield* Effect.die(
                  new Error(`"${name}" needs a registration Layer for component "${child.name}".`),
                );
              children.set(child.name, entry);
            }
          }
          return { handlers, children, source };
        }),
      );
  return { name, ...props, registration, make, register };
};
