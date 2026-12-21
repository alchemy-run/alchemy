import type { ConfigError } from "effect/Config";
import * as Context from "effect/Context";
import type * as HttpApi from "effect/http-api/HttpApi";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as Layer from "effect/Layer";
import type { Component, MountProps } from "../../Component.ts";
import type { CronJob } from "../../CronJob.ts";
import type { FunctionDeclaration } from "../../Function.ts";
import type { ServedHttp } from "../../Http.ts";
import type { DeclarationServices, ServedFunction } from "../../Serve.ts";
import type { SchemaInput } from "../../Table.ts";
import { nextDeclarationId } from "../declare.ts";

export type DeclaredFunction = FunctionDeclaration & Context.Key<any, any>;
export type ServerFunction = DeclaredFunction | ServedFunction;
export type FunctionOf<F> = F extends ServedFunction<infer D> ? D : F;
/** Only the root server's functions are available to browser clients. */
export interface ServerFunctions<Fns extends readonly ServerFunction[]> {
  readonly kind: "server";
  readonly functions: Fns;
}

export type DeclaredHttpAction = Context.Key<Context.ServiceClass.Shape<string, unknown>, any> & {
  readonly endpoint: HttpApiEndpoint.Constraint & {
    readonly method: string;
    readonly path: string;
  };
};
export type ServerHttp = HttpApi.Constraint | ServedHttp | readonly DeclaredHttpAction[];
type HttpHandlers<H> = H extends readonly DeclaredHttpAction[]
  ? H[number]["Identifier"]
  : H extends HttpApi.HttpApi<infer Id, infer Groups>
    ? HttpApiGroup.ToService<Id, Groups>
    : never;

export interface DefinitionProps<
  Fns extends readonly ServerFunction[] = readonly ServerFunction[],
  Children extends readonly Child[] = readonly Child[],
  H extends ServerHttp = ServerHttp,
> {
  /** Declarations need implementations in make(). Already registered functions carry their own. */
  readonly functions: Fns;
  readonly schema?: SchemaInput | undefined;
  /** Jobs can target only functions from this declaration. */
  readonly crons?: readonly CronJob<FunctionOf<Fns[number]>["path"]>[] | undefined;
  /** Each HttpAction or HttpApi group needs a handler Layer in make(). */
  readonly http?: H | undefined;
  /** Mount a package or a local component whose registration the parent provides. */
  readonly components?: Children | undefined;
}

type LocalChild = Definition & MountProps & { readonly kind: "component" };

export interface Installation<D extends LocalChild = LocalChild> extends MountProps {
  readonly name: string;
  readonly definition: D;
}

export type Child = Component<unknown> | LocalChild | Installation;

/** The declaration is available synchronously, before Convex runs any handler. */
export interface Definition<R = Owner<string, readonly ServerFunction[]>> extends DefinitionProps {
  readonly name: string;
  readonly registration: Context.Key<R, Registration>;
}

/** A parent gets this value without constructing the component's handlers. */
export interface Registration {
  readonly source: ServerSource;
  readonly handlers: Layer.Layer<any, ConfigError, DeclarationServices>;
}

export interface ServerSource {
  /** The module exporting the declaration by name and its registration Layer as default. */
  readonly main: string;
  /** The declaration's export. Defaults to the server ID or the component's named export. */
  readonly exportName?: string;
}

export interface Owner<Name extends string, Fns extends readonly ServerFunction[]> {
  readonly owner: Name;
  readonly functions: Fns;
}

type ChildRequirements<C> =
  C extends Installation<infer D>
    ? D["registration"]["Identifier"]
    : C extends LocalChild
      ? C["registration"]["Identifier"]
      : never;

export const definition = <
  const Name extends string,
  const Fns extends readonly ServerFunction[],
  const Children extends readonly Child[],
  H extends ServerHttp,
>(
  name: Name,
  props: DefinitionProps<Fns, Children, H>,
) => {
  type Handlers = Extract<Fns[number], DeclaredFunction>["Identifier"];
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

  /** Export this Layer as the default of `main`. Include all handlers and local components. */
  const make = (
    source: ServerSource,
    handlers: Layer.Layer<Handlers | Requires | HttpHandlers<H>, ConfigError, DeclarationServices>,
  ) => Layer.succeed(registration, { source, handlers });

  return { name, ...props, registration, make };
};
