import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * The stack's state holds a resource an earlier `@alchemy.run/daytona` deployed
 * through Daytona's v0 API. Its row keeps the v0 type id, which no current
 * resource uses, so it is never read as one of them.
 */
export class V0StateFound extends Data.TaggedError("Daytona.V0StateFound")<{
  readonly resourceType: string;
}> {
  override get message() {
    return `This stack's state holds a ${this.resourceType} deployed by an earlier @alchemy.run/daytona, which used Daytona's v0 API. Destroy it with that version, or remove it from the state, before deploying with this one.`;
  }
}

/**
 * Every resource type the v0 provider wrote to state. The current resources
 * use service-namespaced ids (`Daytona.Sandboxes.Sandbox`), so a row under one
 * of these, with or without attributes, comes from v0.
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

/** A resource class per v0 type, so the engine finds a provider for its rows. */
export const v0Resources = V0_TYPES.map((type) => Resource<V0Resource>(type));

/**
 * Providers for the v0 types: every lifecycle operation fails with
 * {@link V0StateFound} before any API call, and a current resource declared
 * at a v0 row's id fails the plan (`StateRowTypeMismatch`), so deploy and
 * destroy leave the row for the version that wrote it.
 */
export const v0Providers = () => {
  const [first, ...rest] = v0Resources.map((resource) => {
    const refuse = () => Effect.fail(new V0StateFound({ resourceType: resource.Type }));
    return Provider.succeed(resource, {
      // Rows of this type are v0's: the planner never lets a current resource
      // declared at the same id take one over.
      retired: true,
      read: refuse,
      diff: refuse,
      reconcile: refuse,
      delete: refuse,
    });
  });
  return Layer.mergeAll(first!, ...rest);
};
