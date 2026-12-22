import { ConfigError } from "@distilled.cloud/core/errors";
import * as cloud from "@distilled.cloud/surrealdb-cloud";
import { Credentials } from "@distilled.cloud/surrealdb-cloud/Credentials";
import { lazyCredentials, orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { SURREALDB_AUTH_PROVIDER_NAME, type SurrealdbResolvedCredentials } from "./AuthProvider.ts";

export { Credentials } from "@distilled.cloud/surrealdb-cloud/Credentials";

/**
 * The id of the Cloud organization clusters are created in. Holds an effect,
 * so it is looked up on first use, never when a layer is built.
 */
export class Organization extends Context.Service<Organization, Effect.Effect<string>>()(
  "Surrealdb.Organization",
) {}

/** The organization id for the current credentials. */
export const organization = Effect.gen(function* () {
  return yield* yield* Organization;
});

/** The organization named by the credentials (an id or a name), or the only one there is. */
const findOrganization = Effect.fn(function* (wanted: string | undefined) {
  const organizations = yield* cloud.listOrganizations({});
  const found =
    wanted === undefined
      ? organizations.length === 1
        ? organizations[0]
        : undefined
      : (organizations.find(({ id }) => id === wanted) ??
        organizations.find(({ name }) => name === wanted));
  if (found !== undefined) return found.id;
  return yield* new ConfigError({
    message:
      wanted === undefined
        ? `SurrealDB Cloud: this login has ${organizations.length} organizations. ` +
          "Set SURREAL_CLOUD_ORG or configure the organization in your profile."
        : `SurrealDB Cloud: this login has no organization "${wanted}".`,
  });
});

/**
 * `Credentials` and `Organization` from the environment
 * (`SURREAL_CLOUD_TOKEN`) when it is set, otherwise from the selected Alchemy
 * profile. Resolved on the first API call, and again before a login expires.
 */
export const fromAuthProvider = () =>
  Layer.effectContext(
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const resolve = yield* lazyCredentials<SurrealdbResolvedCredentials, ConfigError>()(
        SURREALDB_AUTH_PROVIDER_NAME,
        (resolved) => resolved,
        { expiresAt: (resolved) => resolved.expiresAt },
      );
      const credentials = resolve.pipe(Effect.flatMap(cloud.check), Effect.orDie);
      const organization = yield* resolve.pipe(
        Effect.orDie,
        Effect.flatMap((resolved) =>
          findOrganization(resolved.organization).pipe(
            Effect.provideService(Credentials, credentials),
            Effect.provideService(HttpClient.HttpClient, http),
            orDieCredentialsUnavailable(SURREALDB_AUTH_PROVIDER_NAME),
          ),
        ),
        Effect.cached,
      );
      return Context.make(Credentials, credentials).pipe(Context.add(Organization, organization));
    }),
  );
