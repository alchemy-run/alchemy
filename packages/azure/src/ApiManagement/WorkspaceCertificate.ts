import * as apim from "@distilled.cloud/azure/apimanagement";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import { sameValue } from "alchemy/Util/equal";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";
import type { Certificate, CertificateProps } from "./Certificate.ts";
import { createEntityName } from "./Common.ts";
import { entityLifecycle } from "./Entity.ts";

export interface WorkspaceCertificateProps extends CertificateProps {
  /** Workspace that holds the certificate (`Workspace.workspaceName`). Changing it replaces the certificate. */
  workspaceName: string;
}

export interface WorkspaceCertificate extends Resource<
  "Azure.ApiManagement.WorkspaceCertificate",
  WorkspaceCertificateProps,
  Certificate["Attributes"] & {
    /** Workspace that holds the certificate. */
    workspaceName: string;
  },
  never,
  Providers
> {}

/**
 * The workspace-scoped counterpart of {@link Certificate}: a certificate inside an API
 * Management {@link Workspace} (Premium and v2 tiers). Props and
 * attributes match {@link Certificate} plus `workspaceName`.
 * The ARM type is `Microsoft.ApiManagement/service/workspaces/certificates`.
 *
 * :::caution
 * Changing `workspaceName`, `serviceName`, `name`, or `resourceGroup`
 * replaces the certificate.
 *
 * Workspaces need a BasicV2, StandardV2, or Premium service ("Method not
 * allowed in Consumption pricing tier").
 * :::
 *
 * @see https://learn.microsoft.com/azure/api-management/workspaces-overview
 *
 * ### Workspace Certificates
 * **Example:** Upload a PFX
 * ```typescript
 * const apim = yield* Azure.ApiManagement.Service("gateway", {
 *   sku: { name: "BasicV2", capacity: 1 },
 *   publisherEmail: "ops@example.com",
 *   publisherName: "Example Inc",
 * });
 * const workspace = yield* Azure.ApiManagement.Workspace("payments", {
 *   serviceName: apim.serviceName,
 * });
 * yield* Azure.ApiManagement.WorkspaceCertificate("client-cert", {
 *   serviceName: apim.serviceName,
 *   workspaceName: workspace.workspaceName,
 *   data: yield* Config.redacted("CERT_PFX_BASE64"),
 *   password: yield* Config.redacted("CERT_PFX_PASSWORD"),
 * });
 * ```
 *
 * @resource
 */
export const WorkspaceCertificate = GroupedResource<WorkspaceCertificate>(
  "Azure.ApiManagement.WorkspaceCertificate",
);

interface Key {
  resourceGroup: string;
  serviceName: string;
  workspaceName: string;
  certificateName: string;
}

const where = (subscriptionId: string, key: Key) => ({
  subscriptionId,
  resourceGroupName: key.resourceGroup,
  serviceName: key.serviceName,
  workspaceId: key.workspaceName,
  certificateId: key.certificateName,
});

export const WorkspaceCertificateProvider = () =>
  Provider.succeed(WorkspaceCertificate, {
    stables: ["certificateName", "certificateId", "serviceName", "workspaceName", "resourceGroup"],
    ...entityLifecycle<
      WorkspaceCertificateProps,
      WorkspaceCertificate["Attributes"],
      Key,
      apim.GetWorkspaceCertificateResponse
    >({
      label: (key) => `API Management workspace certificate ${key.certificateName}`,
      keyOf: (props, id, output) =>
        Effect.gen(function* () {
          return {
            resourceGroup: props.resourceGroup,
            serviceName: props.serviceName,
            workspaceName: props.workspaceName,
            certificateName: props.name ?? output?.certificateName ?? (yield* createEntityName(id)),
          };
        }),
      keyOfAttrs: (attrs) => attrs,
      get: (subscriptionId, key) =>
        apim.GetWorkspaceCertificate({
          ...where(subscriptionId, key),
        }),
      put: (subscriptionId, key, news) =>
        apim.WorkspaceCertificateCreateOrUpdate({
          ...where(subscriptionId, key),
          properties: {
            // The certificate data field is a plain string in the API.
            data:
              news.keyVault !== undefined || news.data === undefined
                ? undefined
                : Redacted.value(news.data),
            password: news.keyVault !== undefined ? undefined : news.password,
            keyVault: news.keyVault,
          },
        }),
      remove: (subscriptionId, key) =>
        apim.DeleteWorkspaceCertificate({
          ...where(subscriptionId, key),
        }),
      // GET exposes only the thumbprint/subject, never the PFX, so the
      // previous props are the baseline for content changes.
      inSync: (news, observed, olds) => {
        const keyVault = observed.properties?.keyVault;
        return (
          olds !== undefined &&
          sameValue(olds.data, news.data) &&
          sameValue(olds.password, news.password) &&
          (news.keyVault === undefined
            ? keyVault?.secretIdentifier === undefined
            : keyVault?.secretIdentifier === news.keyVault.secretIdentifier)
        );
      },
      toAttrs: (_subscriptionId, key, observed) => ({
        resourceGroup: key.resourceGroup,
        serviceName: key.serviceName,
        workspaceName: key.workspaceName,
        certificateName: key.certificateName,
        certificateId: observed.id ?? "",
        thumbprint: observed.properties?.thumbprint ?? "",
        subject: observed.properties?.subject ?? "",
        expirationDate: observed.properties?.expirationDate ?? "",
      }),
    }),
  });
