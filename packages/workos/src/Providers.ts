import { Retry as WorkOSRetry } from "@distilled.cloud/workos/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { AuthkitOauthResource, AuthkitOauthResourceProvider } from "./AuthkitOauthResource.ts";
import { WorkOSAuth } from "./AuthProvider.ts";
import { CorsOrigin, CorsOriginProvider } from "./CorsOrigin.ts";
import * as Credentials from "./Credentials.ts";
import { JwtTemplate, JwtTemplateProvider } from "./JwtTemplate.ts";
import { LogoutUri, LogoutUriProvider } from "./LogoutUri.ts";
import { OrganizationRole, OrganizationRoleProvider } from "./OrganizationRole.ts";
import { Permission, PermissionProvider } from "./Permission.ts";
import { RedirectUri, RedirectUriProvider } from "./RedirectUri.ts";
import { Role, RoleProvider } from "./Role.ts";
import { WebhookEndpoint, WebhookEndpointProvider } from "./WebhookEndpoint.ts";

export { Credentials } from "@distilled.cloud/workos/Credentials";

/**
 * Service tag bundling all WorkOS providers + auth + credentials. Use
 * WorkOS.providers() to materialize the full layer.
 */
export class Providers extends Provider.ProviderCollection<Providers>()("WorkOS") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Build the complete WorkOS providers Layer. Provide this on a Stack (or
 * via Effect.provide at test time) to enable all WorkOS resources, the
 * AuthProvider registration, and credential resolution.
 *
 * @example
 * ```ts
 * Effect.provide(WorkOS.providers())
 * ```
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      WebhookEndpoint,
      Permission,
      Role,
      OrganizationRole,
      RedirectUri,
      LogoutUri,
      CorsOrigin,
      JwtTemplate,
      AuthkitOauthResource,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        WebhookEndpointProvider(),
        PermissionProvider(),
        RoleProvider(),
        OrganizationRoleProvider(),
        RedirectUriProvider(),
        LogoutUriProvider(),
        CorsOriginProvider(),
        JwtTemplateProvider(),
        AuthkitOauthResourceProvider(),
      ),
    ),
    Layer.provideMerge(Layer.succeed(WorkOSRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(WorkOSAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
