import * as msi from "@distilled.cloud/azure/msi";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import {
  collectAll,
  ensureRegistered,
  hasAnyAlchemyTag,
  ignoreNotFound,
  orUndefinedIfNotFound,
  resourceGroupOf,
  stackAndStage,
  waitUntilGone,
} from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";

/** Audience Microsoft Entra expects in federated tokens by default. */
export const DEFAULT_FEDERATED_AUDIENCE = "api://AzureADTokenExchange";

export interface FederatedIdentityCredentialProps {
  /**
   * Resource group of the parent user-assigned identity. Changing it
   * replaces the credential.
   * @default the stack's resource group (`Azure.resourceGroup(...)`, else `<stack>-<stage>`)
   */
  resourceGroup: string;
  /**
   * Name of the parent user-assigned identity (`identity.identityName`).
   * Changing it replaces the credential.
   */
  identity: string;
  /**
   * Name of the credential, 3-120 characters of letters, digits, `-`, and
   * `_`, starting with a letter or digit. If omitted, a unique name is
   * generated from the app, stage, and logical ID. Changing it replaces the
   * credential.
   */
  name?: string;
  /**
   * URL of the external OpenID Connect issuer to trust, e.g.
   * `https://token.actions.githubusercontent.com` or an AKS cluster's OIDC
   * issuer URL. It must match the token's `iss` claim exactly. Changing it
   * updates the credential in place.
   */
  issuer: string;
  /**
   * Identifier of the external identity, e.g.
   * `repo:my-org/my-repo:ref:refs/heads/main` (GitHub Actions) or
   * `system:serviceaccount:my-namespace:my-sa` (Kubernetes). It must match
   * the token's `sub` claim exactly. The issuer/subject pair must be unique
   * per identity. Changing it updates the credential in place.
   */
  subject: string;
  /**
   * Audience that must appear in the external token. Azure currently
   * accepts exactly one entry. Changing it updates the credential in place.
   * @default ["api://AzureADTokenExchange"]
   */
  audiences?: string[];
}

export interface FederatedIdentityCredential extends Resource<
  "Azure.ManagedIdentity.FederatedIdentityCredential",
  FederatedIdentityCredentialProps,
  {
    /** Name of the credential. */
    credentialName: string;
    /** Name of the parent user-assigned identity. */
    identityName: string;
    /** Resource group of the parent identity. */
    resourceGroup: string;
    /** ARM resource ID of the credential. */
    credentialId: string;
    /** Trusted OpenID Connect issuer URL. */
    issuer: string;
    /** Trusted external subject identifier. */
    subject: string;
    /** Accepted token audiences. */
    audiences: string[];
  },
  never,
  Providers
> {}

/**
 * A federated identity credential on a user-assigned managed identity
 * (`Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials`).
 * It lets an external workload (GitHub Actions, Kubernetes service
 * accounts, another cloud) exchange its OpenID Connect token for a
 * Microsoft Entra token of the identity — no secrets to store or rotate.
 *
 * Entra accepts a token only when its `iss`, `sub`, and `aud` claims match
 * `issuer`, `subject`, and `audiences` exactly; wildcards are not
 * supported. Federated credentials carry no tags. Alchemy treats one as
 * owned when its parent identity carries this stack's and stage's ownership
 * tags. Deleting the parent identity deletes its credentials. Azure rejects
 * concurrent writes to one identity's credentials, so Alchemy retries them
 * for up to 60 seconds.
 *
 * :::caution[Changing `name`, `identity`, or `resourceGroup` replaces the credential]
 * When the new credential keeps the same `issuer` and `subject`, Alchemy
 * deletes the old one first (the pair is unique per identity), so sign-ins
 * fail for the few seconds in between. `issuer`, `subject`, and `audiences`
 * update in place.
 * :::
 *
 * :::caution[One identity holds at most 20 federated credentials]
 * Use one credential per branch, environment, or service account, and a
 * second identity when you need more than 20.
 * :::
 *
 * @see https://learn.microsoft.com/entra/workload-id/workload-identity-federation
 *
 * ### Trusting GitHub Actions
 * GitHub's `sub` claim names the repository and what the job runs for: a
 * branch, a tag, an environment, or a pull request.
 *
 * **Example:** Deploy from the main branch without secrets
 * ```typescript
 * const identity = yield* Azure.ManagedIdentity.UserAssignedIdentity("deployer");
 * yield* Azure.ManagedIdentity.FederatedIdentityCredential("github-main", {
 *   identity: identity.identityName,
 *   issuer: "https://token.actions.githubusercontent.com",
 *   subject: "repo:my-org/my-repo:ref:refs/heads/main",
 * });
 * ```
 *
 * **Example:** Jobs that use the `production` environment
 * ```typescript
 * yield* Azure.ManagedIdentity.FederatedIdentityCredential("github-production", {
 *   identity: identity.identityName,
 *   issuer: "https://token.actions.githubusercontent.com",
 *   subject: "repo:my-org/my-repo:environment:production",
 * });
 * ```
 *
 * **Example:** Pull request jobs
 * ```typescript
 * yield* Azure.ManagedIdentity.FederatedIdentityCredential("github-pr", {
 *   identity: identity.identityName,
 *   issuer: "https://token.actions.githubusercontent.com",
 *   subject: "repo:my-org/my-repo:pull_request",
 * });
 * ```
 *
 * ### Granting the Workload Access
 * The external workload gets exactly the roles of the identity.
 *
 * **Example:** A CI deployer with Contributor on one resource group
 * ```typescript
 * const group = yield* Azure.Resources.ResourceGroup("app");
 * const deployer = yield* Azure.ManagedIdentity.UserAssignedIdentity("deployer");
 * yield* Azure.ManagedIdentity.FederatedIdentityCredential("github-main", {
 *   identity: deployer.identityName,
 *   issuer: "https://token.actions.githubusercontent.com",
 *   subject: "repo:my-org/my-repo:ref:refs/heads/main",
 * });
 * yield* Azure.Authorization.RoleAssignment("deployer-contributes", {
 *   scope: group.resourceGroupId,
 *   roleDefinitionId: Azure.Authorization.BuiltInRole.Contributor,
 *   principalId: deployer.principalId,
 *   principalType: "ServicePrincipal",
 * });
 * // azure/login in the workflow takes client-id and tenant-id from these.
 * return { clientId: deployer.clientId, tenantId: deployer.tenantId };
 * ```
 *
 * ### Trusting a Kubernetes Service Account
 * The subject is `system:serviceaccount:<namespace>:<name>`. The cluster
 * needs an OIDC issuer.
 *
 * **Example:** AKS workload identity
 * ```typescript
 * const cluster = yield* Azure.ContainerService.ManagedCluster("aks", {
 *   oidcIssuerEnabled: true,
 *   workloadIdentityEnabled: true,
 * });
 * const identity = yield* Azure.ManagedIdentity.UserAssignedIdentity("api");
 * yield* Azure.ManagedIdentity.FederatedIdentityCredential("api-sa", {
 *   identity: identity.identityName,
 *   issuer: cluster.oidcIssuerUrl.as<string>(),
 *   subject: "system:serviceaccount:default:api",
 * });
 * ```
 *
 * ### Custom Audiences
 * **Example:** Accept tokens minted for another audience
 * ```typescript
 * const identity = yield* Azure.ManagedIdentity.UserAssignedIdentity("ci");
 * yield* Azure.ManagedIdentity.FederatedIdentityCredential("ci", {
 *   identity: identity.identityName,
 *   issuer: "https://gitlab.example.com",
 *   subject: "project_path:my-group/my-project:ref_type:branch:ref:main",
 *   audiences: ["https://gitlab.example.com"],
 * });
 * ```
 *
 * @resource
 */
export const FederatedIdentityCredential = GroupedResource<FederatedIdentityCredential>(
  "Azure.ManagedIdentity.FederatedIdentityCredential",
);

type ObservedCredential = msi.GetFederatedIdentityCredentialsResponse;

const physicalName = (id: string) => createPhysicalName({ id, maxLength: 120 });

const getCredential = (
  subscriptionId: string,
  resourceGroupName: string,
  resourceName: string,
  federatedIdentityCredentialResourceName: string,
) =>
  orUndefinedIfNotFound(
    msi.GetFederatedIdentityCredentials({
      subscriptionId,
      resourceGroupName,
      resourceName,
      federatedIdentityCredentialResourceName,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  identityName: string,
  name: string,
  credential: ObservedCredential,
): FederatedIdentityCredential["Attributes"] => ({
  credentialName: name,
  identityName,
  resourceGroup,
  credentialId: credential.id ?? "",
  issuer: credential.properties?.issuer ?? "",
  subject: credential.properties?.subject ?? "",
  audiences: [...(credential.properties?.audiences ?? [])],
});

/** Azure rejects concurrent credential writes on one identity; retry them. */
const retryConcurrentWrite = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.retry({
      while: (e) => e._tag === "FederatedIdentityCredentialWriteConflict",
      schedule: Schedule.spaced("3 seconds"),
      times: 20,
    }),
  );

const sameAudiences = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, i) => value === b[i]);

/** The parent identity carries this stack's and stage's ownership tags. */
const parentOwned = (subscriptionId: string, resourceGroupName: string, resourceName: string) =>
  Effect.gen(function* () {
    const identity = yield* orUndefinedIfNotFound(
      msi.GetUserAssignedIdentity({
        subscriptionId,
        resourceGroupName,
        resourceName,
      }),
    );
    const { stack, stage } = yield* stackAndStage;
    return (
      identity?.tags?.["alchemy::stack"] === stack && identity?.tags?.["alchemy::stage"] === stage
    );
  });

export const FederatedIdentityCredentialProvider = () =>
  Provider.succeed(FederatedIdentityCredential, {
    stables: ["credentialName", "identityName", "resourceGroup", "credentialId"],

    list: Effect.fn(function* () {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const identities = yield* collectAll(msi.ListUserAssignedIdentityBySubscription, {
        subscriptionId,
      });
      const owned = (identities.value ?? []).flatMap((identity) => {
        const group = resourceGroupOf(identity.id);
        return hasAnyAlchemyTag(identity.tags) && group !== undefined && identity.name !== undefined
          ? [{ group, name: identity.name }]
          : [];
      });
      const nested = yield* Effect.forEach(
        owned,
        ({ group, name }) =>
          orUndefinedIfNotFound(
            collectAll(msi.ListFederatedIdentityCredentials, {
              subscriptionId,
              resourceGroupName: group,
              resourceName: name,
            }),
          ).pipe(
            Effect.map((page) =>
              (page?.value ?? []).flatMap((credential) =>
                credential.name !== undefined
                  ? [toAttrs(group, name, credential.name, credential)]
                  : [],
              ),
            ),
          ),
        { concurrency: 4 },
      );
      return nested.flat();
    }),

    diff: Effect.fn(function* ({ id, news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      const name = news.name ?? (yield* physicalName(id));
      if (
        news.resourceGroup.toLowerCase() !== output.resourceGroup.toLowerCase() ||
        news.identity.toLowerCase() !== output.identityName.toLowerCase() ||
        name.toLowerCase() !== output.credentialName.toLowerCase()
      ) {
        // The issuer/subject pair is unique per identity, so a replacement
        // that keeps it must delete the old credential first.
        const samePair = news.issuer === output.issuer && news.subject === output.subject;
        return { action: "replace", deleteFirst: samePair } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      const identityName = output?.identityName ?? olds?.identity;
      if (resourceGroup === undefined || identityName === undefined) {
        return undefined;
      }
      const name = output?.credentialName ?? olds?.name ?? (yield* physicalName(id));
      const observed = yield* getCredential(subscriptionId, resourceGroup, identityName, name);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, identityName, name, observed);
      return (yield* parentOwned(subscriptionId, resourceGroup, identityName))
        ? attrs
        : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, "Microsoft.ManagedIdentity");
      const resourceGroup = news.resourceGroup;
      const identityName = news.identity;
      const name = news.name ?? output?.credentialName ?? (yield* physicalName(id));
      const desired = {
        issuer: news.issuer,
        subject: news.subject,
        audiences: news.audiences ?? [DEFAULT_FEDERATED_AUDIENCE],
      };

      // Observe.
      let observed: ObservedCredential | undefined = yield* getCredential(
        subscriptionId,
        resourceGroup,
        identityName,
        name,
      );

      // Ensure + sync: the PUT is a synchronous full-body upsert, and
      // issuer/subject/audiences are the only mutable aspects.
      if (
        observed === undefined ||
        observed.properties?.issuer !== desired.issuer ||
        observed.properties?.subject !== desired.subject ||
        !sameAudiences(observed.properties?.audiences ?? [], desired.audiences)
      ) {
        observed = yield* msi
          .FederatedIdentityCredentialsCreateOrUpdate({
            subscriptionId,
            resourceGroupName: resourceGroup,
            resourceName: identityName,
            federatedIdentityCredentialResourceName: name,
            properties: desired,
          })
          .pipe(retryConcurrentWrite);
      }

      return toAttrs(resourceGroup, identityName, name, observed);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        msi
          .DeleteFederatedIdentityCredentials({
            subscriptionId,
            resourceGroupName: output.resourceGroup,
            resourceName: output.identityName,
            federatedIdentityCredentialResourceName: output.credentialName,
          })
          .pipe(retryConcurrentWrite),
      );
      yield* waitUntilGone(
        `federated identity credential ${output.credentialName}`,
        getCredential(
          subscriptionId,
          output.resourceGroup,
          output.identityName,
          output.credentialName,
        ),
      );
    }),

    nuke: {
      dependsOn: ["Azure.Resources.ResourceGroup", "Azure.ManagedIdentity.UserAssignedIdentity"],
    },
  });
