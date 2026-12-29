import type { Auth0OpContext } from "@distilled.cloud/auth0/Protocol";
import type * as Output from "alchemy/Output";
import type { ResourceLike } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Auth0Bindings from "../Auth0Bindings.ts";

/**
 * Shared scaffolding for the Auth0 HTTP bindings.
 *
 * Internal: each `<Op>Http.ts` is a thin `Layer.effect(Cap, make…({ … }))`
 * over one of the builders below. Everything except the operation, the
 * Management API scopes and the injected identifier is boilerplate.
 */

/** Binds `scopes` onto the host's Management API grant (deploy only). */
const GrantScopes = Effect.gen(function* () {
  const bind = yield* Auth0Bindings.Bind;
  return Effect.fn(function* (
    tag: string,
    target: ResourceLike | undefined,
    scopes: ReadonlyArray<string>,
    enableOn?: ReadonlyArray<ResourceLike>,
  ) {
    if (!globalThis.__ALCHEMY_RUNTIME__) {
      if (target === undefined) {
        yield* bind`${tag}`({ scopes, enableOn });
      } else {
        yield* bind`${tag}(${target})`({ scopes, enableOn });
      }
    }
  });
});

/**
 * The impl Effect of an operation on one bound resource whose request is
 * `{ id }` (`getOrganization`, `getRole`): the runtime callable injects the
 * resource's ID, and the deploy-time half adds `scopes` to the host's grant.
 */
export const makeByIdHttpBinding = <Res extends ResourceLike, A, E>(options: {
  /** Fully-qualified binding tag, e.g. `Auth0.GetOrganization`. */
  readonly tag: string;
  /** The distilled operation; the resource's ID is injected as `id`. */
  readonly operation: Effect.Effect<
    (input: { id: string }) => Effect.Effect<A, E>,
    never,
    Auth0OpContext
  >;
  /** Management API scopes the operation needs. */
  readonly scopes: ReadonlyArray<string>;
  /** The bound resource's ID attribute. */
  readonly id: (resource: Res) => Output.Output<string, never>;
}) =>
  Effect.gen(function* () {
    const grantScopes = yield* GrantScopes;
    const op = yield* Auth0Bindings.withCredentials(options.operation);
    return Effect.fn(function* (resource: Res) {
      yield* grantScopes(options.tag, resource, options.scopes);
      const id = yield* options.id(resource);
      return Effect.fn(`${options.tag}(${resource.LogicalId})`)(function* () {
        return yield* op({ id: yield* id });
      });
    });
  });

/**
 * The impl Effect of an operation on one bound resource that takes more than
 * the resource's ID (`getDeliveriesByEventId`, `postTestEvent`): binding
 * returns the resolved operation and the resource's ID, and the deploy-time
 * half adds `scopes` to the host's grant. The caller builds the runtime
 * callable, injecting the ID as the request's `id`.
 */
export const makeOnResourceHttpBinding = <Res extends ResourceLike, Op>(options: {
  /** Fully-qualified binding tag, e.g. `Auth0.SendTestEvent`. */
  readonly tag: string;
  /** The distilled operation, resolved with the host's credentials. */
  readonly operation: Effect.Effect<Op, never, Auth0OpContext>;
  /** Management API scopes the operation needs. */
  readonly scopes: ReadonlyArray<string>;
  /** The bound resource's ID attribute. */
  readonly id: (resource: Res) => Output.Output<string, never>;
}) =>
  Effect.gen(function* () {
    const grantScopes = yield* GrantScopes;
    const op = yield* Auth0Bindings.withCredentials(options.operation);
    return Effect.fn(function* (resource: Res) {
      yield* grantScopes(options.tag, resource, options.scopes);
      const id = yield* options.id(resource);
      return { op, id };
    });
  });

/**
 * The impl Effect of a tenant-level operation (`getNameByName`,
 * `getOrganizations`): binding returns the resolved operation (a paginated
 * one keeps its `items`), and the deploy-time half adds `scopes` to the
 * host's grant.
 */
export const makeTenantHttpBinding = <Op>(options: {
  /** Fully-qualified binding tag, e.g. `Auth0.GetOrganizationByName`. */
  readonly tag: string;
  /** The distilled operation, resolved with the host's credentials. */
  readonly operation: Effect.Effect<Op, never, Auth0OpContext>;
  /** Management API scopes the operation needs. */
  readonly scopes: ReadonlyArray<string>;
}) =>
  Effect.gen(function* () {
    const grantScopes = yield* GrantScopes;
    const op = yield* Auth0Bindings.withCredentials(options.operation);
    return Effect.fn(function* () {
      yield* grantScopes(options.tag, undefined, options.scopes);
      return op;
    });
  });

/** A field of the request a bound binding fills from its resource. */
export interface InjectedField<Res> {
  /** The request member, e.g. `id`, `organization_id`, `connection_id`. */
  readonly field: string;
  /** The bound resource's attribute the member takes. */
  readonly value: (resource: Res) => Output.Output<string, never>;
  /** Send it as a one-element list (`roles: [roleId]`). */
  readonly list?: boolean;
}

/**
 * The impl Effect of a binding that exposes one distilled operation as is:
 * the runtime client is the operation's call (with `.pages` and `.items`
 * when it is paginated), its request without the members `inject` fills
 * from the bound resource. With no `inject` the binding is tenant-level and
 * takes no resource. The deploy-time half adds `scopes` to the host's grant.
 */
export const makeOperationHttpBinding = <Res extends ResourceLike>(options: {
  /** Fully-qualified binding tag, e.g. `Auth0.ListUsers`. */
  readonly tag: string;
  /** The distilled operation, resolved with the host's credentials. */
  readonly operation: Effect.Effect<unknown, never, Auth0OpContext>;
  /** Management API scopes the operation needs. */
  readonly scopes: ReadonlyArray<string>;
  /** The request members filled from the bound resource. */
  readonly inject?: ReadonlyArray<InjectedField<Res>>;
  /**
   * Enable the host's application on the bound resource, a connection
   * (Auth0 creates users only through an application the connection is
   * enabled for).
   */
  readonly enableOnBound?: boolean;
}) =>
  Effect.gen(function* () {
    const grantScopes = yield* GrantScopes;
    // The operation's own error union is restored by the binding's
    // contract type; here it is any distilled (tagged) error.
    type OperationError = { readonly _tag: string };
    type Call = ((input: object) => Effect.Effect<unknown, OperationError>) & {
      readonly pages?: (input: object) => Stream.Stream<unknown, OperationError>;
      readonly items?: (input: object) => Stream.Stream<unknown, OperationError>;
    };
    const op = (yield* Auth0Bindings.withCredentials(options.operation)) as Call;
    const inject = options.inject ?? [];
    return Effect.fn(function* (resource?: Res) {
      yield* grantScopes(
        options.tag,
        resource,
        options.scopes,
        options.enableOnBound && resource !== undefined ? [resource] : undefined,
      );
      // Each injected value resolves at runtime from the host's environment.
      const values: Array<readonly [InjectedField<Res>, Effect.Effect<string>]> = [];
      for (const field of inject) {
        values.push([field, (yield* field.value(resource as Res)) as Effect.Effect<string>]);
      }
      const request = (input: object | undefined) =>
        Effect.gen(function* () {
          const filled: Record<string, unknown> = { ...input };
          for (const [field, value] of values) {
            const resolved = yield* value;
            filled[field.field] = field.list ? [resolved] : resolved;
          }
          return filled;
        });
      const call = (input?: object) => Effect.flatMap(request(input), op);
      const pages = op.pages;
      const items = op.items;
      return Object.assign(
        call,
        pages === undefined || items === undefined
          ? {}
          : {
              pages: (input?: object) => request(input).pipe(Effect.map(pages), Stream.unwrap),
              items: (input?: object) => request(input).pipe(Effect.map(items), Stream.unwrap),
            },
      ) as never;
    });
  });
