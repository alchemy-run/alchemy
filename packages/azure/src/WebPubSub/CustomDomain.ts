import * as webpubsub from "@distilled.cloud/azure/webpubsub";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  ensureRegistered,
  ignoreNotFound,
  orUndefinedIfNotFound,
  waitForProvisioned,
  waitUntilGone,
} from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";
import {
  createWebPubSubName,
  lower,
  WEBPUBSUB_NAMESPACE,
  webPubSubOwnedByStage,
  WAIT,
  whileWebPubSubBusy,
} from "./internal.ts";

export interface CustomDomainProps {
  /**
   * Resource group of the Web PubSub service. Changing it replaces the domain.
   * @default the stack's resource group (`<stack>-<stage>`)
   */
  resourceGroup: string;
  /**
   * Web PubSub service the domain points at. Needs the `Premium_P1` tier or
   * higher. Changing it replaces the domain.
   */
  webPubSub: string;
  /**
   * Name of the custom domain resource. If omitted, a unique name is
   * generated from the app, stage, and logical ID. Changing it replaces the
   * domain.
   * @default a unique name generated from the app, stage, and logical ID
   */
  name?: string;
  /**
   * Fully qualified domain name, e.g. `realtime.example.com`. A CNAME
   * record `{domainName} → {webPubSubName}.webpubsub.azure.com` must resolve
   * publicly before the domain is created. Changing it replaces the domain.
   */
  domainName: string;
  /**
   * ARM resource ID of the `Azure.WebPubSub.CustomCertificate` that covers
   * `domainName`.
   */
  customCertificateId: string;
}

export interface CustomDomain extends Resource<
  "Azure.WebPubSub.CustomDomain",
  CustomDomainProps,
  {
    /** Name of the custom domain resource. */
    customDomainName: string;
    /** ARM resource ID of the custom domain resource. */
    customDomainId: string;
    /** Web PubSub service that owns the domain. */
    webPubSub: string;
    /** Resource group of the Web PubSub service. */
    resourceGroup: string;
    /** Fully qualified domain name. */
    domainName: string;
    /** ARM resource ID of the certificate bound to the domain. */
    customCertificateId: string;
  },
  never,
  Providers
> {}

/**
 * A custom domain of an Azure Web PubSub service
 * (`Microsoft.SignalRService/webPubSub/customDomains`). Clients connect to
 * `https://{domainName}` with the TLS certificate from an
 * `Azure.WebPubSub.CustomCertificate`.
 *
 * :::caution
 * Changing `webPubSub`, `name`, `domainName`, or `resourceGroup` replaces
 * the custom domain.
 * :::
 *
 * :::caution
 * Create the CNAME record from `domainName` to the service's host name
 * before you deploy the domain.
 * :::
 *
 * @see https://learn.microsoft.com/azure/azure-web-pubsub/howto-custom-domain
 *
 * ### Serving a Custom Domain
 * **Example:** Domain with a Key Vault certificate
 * ```typescript
 * const vault = yield* Azure.KeyVault.Vault("certs");
 * const webPubSub = yield* Azure.WebPubSub.WebPubSub("realtime", {
 *   sku: "Premium_P1",
 *   identity: { type: "SystemAssigned" },
 * });
 * yield* Azure.Authorization.RoleAssignment("PubSubReadsSecrets", {
 *   scope: vault.vaultId,
 *   principalId: webPubSub.principalId!,
 *   roleDefinitionId: "4633458b-17de-408a-b874-0445c86b69e6", // Key Vault Secrets User
 *   principalType: "ServicePrincipal",
 * });
 * const certificate = yield* Azure.WebPubSub.CustomCertificate("tls", {
 *   webPubSub: webPubSub.webPubSubName,
 *   keyVaultBaseUri: vault.vaultUri,
 *   keyVaultSecretName: "realtime-example-com",
 * });
 * // CNAME realtime.example.com -> {webPubSub.webPubSubName}.webpubsub.azure.com
 * const domain = yield* Azure.WebPubSub.CustomDomain("realtime", {
 *   webPubSub: webPubSub.webPubSubName,
 *   domainName: "realtime.example.com",
 *   customCertificateId: certificate.certificateId,
 * });
 * ```
 *
 * @resource
 */
export const CustomDomain = GroupedResource<CustomDomain>("Azure.WebPubSub.CustomDomain");

const getDomain = (
  subscriptionId: string,
  resourceGroupName: string,
  resourceName: string,
  name: string,
) =>
  orUndefinedIfNotFound(
    webpubsub.GetWebPubSubCustomDomain({
      subscriptionId,
      resourceGroupName,
      resourceName,
      name,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  webPubSub: string,
  name: string,
  domain: webpubsub.GetWebPubSubCustomDomainResponse,
): CustomDomain["Attributes"] => ({
  customDomainName: name,
  customDomainId: domain.id ?? "",
  webPubSub,
  resourceGroup,
  domainName: domain.properties.domainName,
  customCertificateId: domain.properties.customCertificate.id ?? "",
});

const matches = (news: CustomDomainProps, observed: webpubsub.CustomDomainProperties | undefined) =>
  observed !== undefined &&
  lower(observed.domainName) === lower(news.domainName) &&
  lower(observed.customCertificate.id) === lower(news.customCertificateId);

export const CustomDomainProvider = () =>
  Provider.succeed(CustomDomain, {
    stables: ["customDomainName", "customDomainId", "webPubSub", "resourceGroup", "domainName"],

    // Custom domains are deleted with their Web PubSub service.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      if (
        lower(news.resourceGroup) !== lower(output.resourceGroup) ||
        lower(news.webPubSub) !== lower(output.webPubSub) ||
        (news.name !== undefined && lower(news.name) !== lower(output.customDomainName)) ||
        lower(news.domainName) !== lower(output.domainName)
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      const webPubSub = output?.webPubSub ?? olds?.webPubSub;
      if (resourceGroup === undefined || webPubSub === undefined) {
        return undefined;
      }
      const name = output?.customDomainName ?? olds?.name ?? (yield* createWebPubSubName(id));
      const observed = yield* getDomain(subscriptionId, resourceGroup, webPubSub, name);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, webPubSub, name, observed);
      return (yield* webPubSubOwnedByStage(subscriptionId, resourceGroup, webPubSub))
        ? attrs
        : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, WEBPUBSUB_NAMESPACE);
      const { resourceGroup, webPubSub } = news;
      const name = news.name ?? output?.customDomainName ?? (yield* createWebPubSubName(id));
      const get = getDomain(subscriptionId, resourceGroup, webPubSub, name);

      // Observe.
      const observed = yield* get;

      // Ensure + sync: the PUT is a full upsert; skip it when nothing changed.
      if (!matches(news, observed?.properties)) {
        yield* webpubsub
          .WebPubSubCustomDomainsCreateOrUpdate({
            subscriptionId,
            resourceGroupName: resourceGroup,
            resourceName: webPubSub,
            name,
            properties: {
              domainName: news.domainName,
              customCertificate: { id: news.customCertificateId },
            },
          })
          .pipe(Effect.retry(whileWebPubSubBusy));
      }

      const fresh = yield* waitForProvisioned(
        `web pubsub custom domain ${name}`,
        get,
        (domain) => {
          const state = domain.properties.provisioningState;
          if (state !== undefined && state !== "Succeeded") return state;
          return matches(news, domain.properties) ? "Succeeded" : "Updating";
        },
        WAIT,
      );
      return toAttrs(resourceGroup, webPubSub, name, fresh);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        webpubsub
          .DeleteWebPubSubCustomDomain({
            subscriptionId,
            resourceGroupName: output.resourceGroup,
            resourceName: output.webPubSub,
            name: output.customDomainName,
          })
          .pipe(Effect.retry(whileWebPubSubBusy)),
      );
      yield* waitUntilGone(
        `web pubsub custom domain ${output.customDomainName}`,
        getDomain(subscriptionId, output.resourceGroup, output.webPubSub, output.customDomainName),
        WAIT,
      );
    }),

    nuke: {
      dependsOn: [
        "Azure.WebPubSub.CustomCertificate",
        "Azure.WebPubSub.WebPubSub",
        "Azure.Resources.ResourceGroup",
      ],
    },
  });
