import * as Auth0 from "@alchemy.run/auth0";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

/** The `client_metadata` key that marks the test's own application. */
export const TEST_CLIENT_MARKER = "bindings_test";

/** Claims the Action sets, read back by `Bindings.test.ts`. */
export const CLAIMS = {
  orgName: "https://alchemy.test/org-name",
  orgByName: "https://alchemy.test/org-by-name",
  orgListed: "https://alchemy.test/org-listed",
  roleName: "https://alchemy.test/role-name",
  roleListed: "https://alchemy.test/role-listed",
  error: "https://alchemy.test/error",
} as const;

export const BindingsOrg = Auth0.Organization("BindingsOrg", {
  displayName: "Alchemy bindings test",
});

export const BindingsRole = Auth0.Role("BindingsRole", {
  description: "Alchemy bindings test",
});

/**
 * An effectful Action on credentials-exchange hosting the five
 * Organization and Role bindings. For the test's token it calls each and
 * reports what they return as claims.
 *
 * Recursion guard: an Action on credentials-exchange runs on every
 * client-credentials token of the tenant, including the token its own
 * bindings request for the host's application, so calling the bindings
 * then would recurse. The handler returns at once unless the token is for
 * an application marked with {@link TEST_CLIENT_MARKER} in its
 * `client_metadata` (the host's application never is), and never for the
 * host's own application. A failure is reported as the `error` claim
 * rather than failing the token.
 */
export default class BindingsAction extends Auth0.Action<BindingsAction>()(
  "BindingsAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const getOrganization = yield* Auth0.GetOrganization(BindingsOrg);
    const getOrganizationByName = yield* Auth0.GetOrganizationByName();
    const listOrganizations = yield* Auth0.ListOrganizations();
    const getRole = yield* Auth0.GetRole(BindingsRole);
    const listRoles = yield* Auth0.ListRoles();

    return {
      onExecuteCredentialsExchange: (
        event: Auth0.CredentialsExchangeEvent,
        api: Auth0.CredentialsExchangeApi,
      ) =>
        Effect.gen(function* () {
          if (event.client.metadata?.[TEST_CLIENT_MARKER] !== "true") return;
          const runtime = yield* RuntimeContext;
          const hostClientId = yield* runtime.get<string>(
            Auth0.Auth0Bindings.CREDENTIALS_ENV.clientId,
          );
          if (event.client.client_id === hostClientId) return;

          const organization = yield* getOrganization();
          api.accessToken.setCustomClaim(CLAIMS.orgName, organization.name);
          const byName = yield* getOrganizationByName(organization.name ?? "");
          api.accessToken.setCustomClaim(CLAIMS.orgByName, byName.id);
          const page = yield* listOrganizations({ perPage: 100 });
          const listed =
            page.some((candidate) => candidate.id === organization.id) ||
            Option.isSome(
              yield* listOrganizations.items({ perPage: 100 }).pipe(
                Stream.filter((candidate) => candidate.id === organization.id),
                Stream.runHead,
              ),
            );
          api.accessToken.setCustomClaim(CLAIMS.orgListed, listed);

          const role = yield* getRole();
          api.accessToken.setCustomClaim(CLAIMS.roleName, role.name);
          const roles = yield* listRoles({ nameFilter: role.name });
          api.accessToken.setCustomClaim(
            CLAIMS.roleListed,
            roles.some((candidate) => candidate.id === role.id),
          );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              const error = Cause.squash(cause) as { _tag?: unknown; message?: unknown };
              api.accessToken.setCustomClaim(
                CLAIMS.error,
                `${String(error?._tag ?? "Error")}: ${String(error?.message ?? error)}`.slice(
                  0,
                  500,
                ),
              );
            }),
          ),
        ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.GetOrganizationHttp,
        Auth0.GetOrganizationByNameHttp,
        Auth0.ListOrganizationsHttp,
        Auth0.GetRoleHttp,
        Auth0.ListRolesHttp,
      ),
    ),
  ),
) {}
