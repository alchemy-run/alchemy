import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * Every resource type the provider for Daytona's v0 API wrote to state. The
 * current resources use service-namespaced ids (`Daytona.Sandboxes.Sandbox`),
 * so a row under one of these, with or without attributes, comes from v0.
 */
const V0_TYPES = [
  "Daytona.ApiKey",
  "Daytona.IdentityProvider",
  "Daytona.Organization",
  "Daytona.OrganizationInvitation",
  "Daytona.OrganizationMember",
  "Daytona.OrganizationOtelConfig",
  "Daytona.OrganizationRole",
  "Daytona.OrganizationSettings",
  "Daytona.Region",
  "Daytona.Registry",
  "Daytona.Runner",
  "Daytona.Sandbox",
  "Daytona.Secret",
  "Daytona.Snapshot",
  "Daytona.Volume",
  "Daytona.WarmPool",
  "Daytona.Webhooks",
] as const;

/** Nothing is ever declared or read with these types; the shapes stay empty. */
interface V0Resource extends Resource<
  (typeof V0_TYPES)[number],
  Record<never, never>,
  Record<never, never>
> {}

/** A resource class per v0 type, so the engine finds their `retired` providers. */
export const v0Resources = V0_TYPES.map((type) => Resource<V0Resource>(type));

/**
 * `retired` providers for the v0 types: while the state holds a v0 row, the
 * engine fails every plan (deploy and destroy) and drift check with `RetiredStateFound`
 * before any provider runs, so these operations are never called.
 */
export const v0Providers = () => {
  const [first, ...rest] = v0Resources.map((resource) => {
    const unreachable = () =>
      Effect.die(`${resource.Type} is retired: the engine never calls its provider`);
    return Provider.succeed(resource, {
      retired: true,
      diff: unreachable,
      reconcile: unreachable,
      delete: unreachable,
    });
  });
  return Layer.mergeAll(first!, ...rest);
};
