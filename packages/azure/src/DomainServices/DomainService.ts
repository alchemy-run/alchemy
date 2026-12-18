import * as domainservices from "@distilled.cloud/azure/domainservices";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import { sameValue } from "alchemy/Util/equal";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import {
  collectAll,
  desiredTags,
  ensureRegistered,
  hasAnyAlchemyTag,
  ignoreNotFound,
  isOwned,
  orUndefinedIfNotFound,
  resourceGroupOf,
  tagsDiffer,
  userTags,
  waitForProvisioned,
  waitUntilGone,
} from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";

export type DomainServiceSku = "Standard" | "Enterprise" | "Premium";
export type DomainServiceToggle = "Enabled" | "Disabled";

export interface DomainServiceReplicaSet {
  /**
   * Azure region of the replica set. The first replica set's region is the
   * managed domain's primary region.
   * @default the domain service's location
   */
  location?: string;
  /**
   * ARM ID of the dedicated subnet the domain controllers are deployed into.
   */
  subnetId: string;
}

export interface DomainServiceLdapsSettings {
  /** Enable Secure LDAP (LDAPS). */
  ldaps: DomainServiceToggle;
  /**
   * Base64-encoded PFX certificate for Secure LDAP. Write-only: Azure never
   * returns it, so a change is detected against the previous props.
   * @default none (required when `ldaps` is `Enabled`)
   */
  pfxCertificate?: Redacted.Redacted<string>;
  /**
   * Password that decrypts `pfxCertificate`. Write-only.
   * @default none
   */
  pfxCertificatePassword?: Redacted.Redacted<string>;
  /**
   * Allow Secure LDAP access over the internet.
   * @default Azure's default (`Disabled`)
   */
  externalAccess?: DomainServiceToggle;
}

export interface DomainServiceSecuritySettings {
  /**
   * Allow NTLM v1 authentication.
   * @default Azure's default
   */
  ntlmV1?: DomainServiceToggle;
  /**
   * Allow TLS 1.0/1.1. Azure now rejects provisioning with it enabled
   * ("TLS 1.0 or 1.1 is currently deprecated"), so Alchemy defaults it off.
   * @default "Disabled"
   */
  tlsV1?: DomainServiceToggle;
  /**
   * Synchronize NTLM password hashes.
   * @default Azure's default
   */
  syncNtlmPasswords?: DomainServiceToggle;
  /**
   * Synchronize Kerberos password hashes.
   * @default Azure's default
   */
  syncKerberosPasswords?: DomainServiceToggle;
  /**
   * Synchronize on-premises password hashes.
   * @default Azure's default
   */
  syncOnPremPasswords?: DomainServiceToggle;
  /**
   * Allow Kerberos RC4 encryption.
   * @default Azure's default
   */
  kerberosRc4Encryption?: DomainServiceToggle;
  /**
   * Enable Kerberos armoring (FAST).
   * @default Azure's default
   */
  kerberosArmoring?: DomainServiceToggle;
  /**
   * Require LDAP signing.
   * @default Azure's default
   */
  ldapSigning?: DomainServiceToggle;
  /**
   * Require LDAP channel binding.
   * @default Azure's default
   */
  channelBinding?: DomainServiceToggle;
}

export interface DomainServiceNotificationSettings {
  /**
   * Notify Microsoft Entra global administrators of alerts.
   * @default Azure's default
   */
  notifyGlobalAdmins?: DomainServiceToggle;
  /**
   * Notify members of the `AAD DC Administrators` group of alerts.
   * @default Azure's default
   */
  notifyDcAdmins?: DomainServiceToggle;
  /**
   * Additional email recipients for alerts.
   * @default []
   */
  additionalRecipients?: string[];
}

export interface DomainServiceForestTrust {
  /** FQDN of the trusted (on-premises) domain. */
  trustedDomainFqdn: string;
  /** Trust direction, e.g. `Outbound`. */
  trustDirection: string;
  /** Display name of the trust. */
  friendlyName: string;
  /** Comma-separated DNS server IPs of the trusted domain. */
  remoteDnsIps: string;
  /**
   * Trust password. Write-only.
   * @default none
   */
  trustPassword?: Redacted.Redacted<string>;
}

export interface DomainServiceResourceForestSettings {
  /**
   * Resource forest name.
   * @default none
   */
  resourceForest?: string;
  /**
   * Forest trusts.
   * @default []
   */
  settings?: DomainServiceForestTrust[];
}

export interface DomainServiceProps {
  /**
   * Resource group the managed domain is created in. Changing it replaces
   * the managed domain.
   * @default the stack's resource group
   */
  resourceGroup: string;
  /**
   * DNS name of the managed domain, e.g. `aaddscontoso.com` or a verified
   * `<tenant>.onmicrosoft.com` domain. Changing it replaces the managed
   * domain.
   */
  domainName: string;
  /**
   * Name of the Azure resource. By convention it equals `domainName`.
   * Changing it replaces the managed domain.
   * @default domainName
   */
  name?: string;
  /**
   * Primary Azure region. Changing it replaces the managed domain.
   * @default the first replica set's location, else the `Azure.Location` layer, else the profile location, else `eastus`
   */
  location?: string;
  /**
   * Replica sets (domain controller pairs). The first entry is the primary
   * replica set; changing its subnet or region replaces the managed domain.
   * Additional replica sets (Enterprise/Premium) can be added or removed.
   */
  replicaSets: DomainServiceReplicaSet[];
  /**
   * SKU of the managed domain.
   * @default "Standard"
   */
  sku?: DomainServiceSku;
  /**
   * Domain configuration type. Changing it replaces the managed domain.
   * @default "FullySynced"
   */
  domainConfigurationType?: "FullySynced" | "ResourceTrusting";
  /**
   * Group-based filtered synchronization from Microsoft Entra ID.
   * @default Azure's default (`Disabled`)
   */
  filteredSync?: DomainServiceToggle;
  /**
   * Which users are synchronized: `All` or `CloudOnly`. Changing it
   * triggers a resynchronization.
   * @default Azure's default (`All`)
   */
  syncScope?: "All" | "CloudOnly";
  /**
   * Secure LDAP settings.
   * @default Secure LDAP disabled
   */
  ldapsSettings?: DomainServiceLdapsSettings;
  /**
   * Domain security settings (NTLM, TLS, Kerberos, LDAP hardening).
   * @default Azure's defaults, with `tlsV1` `Disabled`
   */
  domainSecuritySettings?: DomainServiceSecuritySettings;
  /**
   * Alert notification settings.
   * @default Azure's default
   */
  notificationSettings?: DomainServiceNotificationSettings;
  /**
   * Resource forest trusts (Enterprise/Premium).
   * @default none
   */
  resourceForestSettings?: DomainServiceResourceForestSettings;
  /**
   * User tags. Alchemy ownership tags (`alchemy::stack`, `alchemy::stage`,
   * `alchemy::id`) are merged in automatically.
   * @default {}
   */
  tags?: Record<string, string>;
}

export interface DomainServiceReplicaSetAttributes {
  /** ID of the replica set. */
  replicaSetId: string | undefined;
  /** Region of the replica set. */
  location: string | undefined;
  /** ARM ID of the subnet the domain controllers run in. */
  subnetId: string | undefined;
  /**
   * Private IPs of the domain controllers; set them as the DNS servers of
   * the virtual network.
   */
  domainControllerIpAddresses: string[];
  /** Public IP used for Secure LDAP external access. */
  externalAccessIpAddress: string | undefined;
  /** Health status of the replica set. */
  serviceStatus: string | undefined;
}

export interface DomainService extends Resource<
  "Azure.DomainServices.DomainService",
  DomainServiceProps,
  {
    /** Name of the Azure resource. */
    domainServiceName: string;
    /** ARM resource ID of the managed domain. */
    domainServiceId: string;
    /** Resource group that holds the managed domain. */
    resourceGroup: string;
    /** Primary region. */
    location: string;
    /** DNS name of the managed domain. */
    domainName: string;
    /** Deployment ID Azure assigned to the managed domain. */
    deploymentId: string | undefined;
    /** Microsoft Entra tenant the domain synchronizes from. */
    tenantId: string | undefined;
    /** Replica set that owns synchronization. */
    syncOwner: string | undefined;
    /** Data model version. */
    version: number | undefined;
    /** SKU of the managed domain. */
    sku: string | undefined;
    /** Domain configuration type. */
    domainConfigurationType: string | undefined;
    /** Replica sets with their domain controller IPs. */
    replicaSets: DomainServiceReplicaSetAttributes[];
    /** Public certificate of the Secure LDAP configuration. */
    ldapsPublicCertificate: string | undefined;
    /** Thumbprint of the Secure LDAP certificate. */
    ldapsCertificateThumbprint: string | undefined;
    /** Expiry of the Secure LDAP certificate. */
    ldapsCertificateNotAfter: string | undefined;
    /** User tags (Alchemy ownership tags stripped). */
    tags: Record<string, string>;
  },
  never,
  Providers
> {}

/**
 * A Microsoft Entra Domain Services managed domain
 * (`Microsoft.AAD/domainServices`) — a managed Active Directory domain
 * (domain controllers, LDAP, Kerberos, NTLM, Group Policy) deployed into a
 * dedicated subnet of your virtual network and synchronized from Microsoft
 * Entra ID. See the
 * [Domain Services overview](https://learn.microsoft.com/entra/identity/domain-services/overview).
 *
 * Provisioning takes 45-60 minutes and deletion about 30; the Standard SKU
 * costs about $0.15/hour.
 *
 * :::caution
 * The tenant must contain the "Domain Controller Services" service
 * principal (app ID `2565bd9d-da50-47d4-8b85-4c97f669dc36`). Only one
 * managed domain can exist per Entra tenant.
 * :::
 *
 * :::caution
 * Changing `resourceGroup`, `name`, `domainName`, `location`,
 * `domainConfigurationType`, or the first replica set's `subnetId` replaces
 * the managed domain. The old domain is deleted first (one per tenant), so
 * the directory is down for over an hour.
 * :::
 *
 * ### Creating a Managed Domain
 * **Example:** Standard managed domain in a dedicated subnet
 * ```typescript
 * const vnet = yield* Azure.Network.VirtualNetwork("identity", {
 *   addressPrefixes: ["10.0.0.0/16"],
 * });
 * const subnet = yield* Azure.Network.Subnet("aadds", {
 *   virtualNetwork: vnet.virtualNetworkName,
 *   addressPrefix: "10.0.0.0/24",
 * });
 * const domain = yield* Azure.DomainServices.DomainService("domain", {
 *   domainName: "aaddscontoso.com",
 *   replicaSets: [{ subnetId: subnet.subnetId }],
 * });
 * ```
 *
 * ### Hardening and Notifications
 * **Example:** Disable legacy protocols and notify admins
 * ```typescript
 * const domain = yield* Azure.DomainServices.DomainService("domain", {
 *   domainName: "aaddscontoso.com",
 *   replicaSets: [{ subnetId: subnet.subnetId }],
 *   domainSecuritySettings: {
 *     ntlmV1: "Disabled",
 *     tlsV1: "Disabled",
 *     kerberosRc4Encryption: "Disabled",
 *   },
 *   notificationSettings: {
 *     notifyGlobalAdmins: "Enabled",
 *     additionalRecipients: ["ops@contoso.com"],
 *   },
 * });
 * ```
 *
 * ### Secure LDAP
 * **Example:** Enable LDAPS with a PFX certificate
 * ```typescript
 * const domain = yield* Azure.DomainServices.DomainService("domain", {
 *   domainName: "aaddscontoso.com",
 *   replicaSets: [{ subnetId: subnet.subnetId }],
 *   ldapsSettings: {
 *     ldaps: "Enabled",
 *     pfxCertificate: Redacted.make(pfxBase64),
 *     pfxCertificatePassword: Redacted.make(pfxPassword),
 *   },
 * });
 * ```
 *
 * @resource
 */
export const DomainService = GroupedResource<DomainService>("Azure.DomainServices.DomainService");

type Observed = domainservices.GetDomainServiceResponse;

const lower = (value: string | undefined) => value?.toLowerCase();

const getDomainService = (
  subscriptionId: string,
  resourceGroupName: string,
  domainServiceName: string,
) =>
  orUndefinedIfNotFound(
    domainservices.GetDomainService({
      subscriptionId,
      resourceGroupName,
      domainServiceName,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  name: string,
  observed: Observed,
): DomainService["Attributes"] => {
  const props = observed.properties ?? {};
  return {
    domainServiceName: name,
    domainServiceId: observed.id ?? "",
    resourceGroup,
    location: observed.location ?? "",
    domainName: props.domainName ?? "",
    deploymentId: props.deploymentId,
    tenantId: props.tenantId,
    syncOwner: props.syncOwner,
    version: props.version,
    sku: props.sku,
    domainConfigurationType: props.domainConfigurationType,
    replicaSets: (props.replicaSets ?? []).map((set) => ({
      replicaSetId: set.replicaSetId,
      location: set.location,
      subnetId: set.subnetId,
      domainControllerIpAddresses: set.domainControllerIpAddress ?? [],
      externalAccessIpAddress: set.externalAccessIpAddress,
      serviceStatus: set.serviceStatus,
    })),
    ldapsPublicCertificate: props.ldapsSettings?.publicCertificate,
    ldapsCertificateThumbprint: props.ldapsSettings?.certificateThumbprint,
    ldapsCertificateNotAfter: props.ldapsSettings?.certificateNotAfter,
    tags: userTags(observed.tags),
  };
};

/** Whether every field set in `desired` equals the observed field. */
/** The order `Array.prototype.sort` uses without a comparator. */
const byString = (a: unknown, b: unknown) => {
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

const matches = <T extends object>(observed: object | undefined, desired: T): boolean =>
  Object.entries(desired).every(([key, value]) => {
    if (value === undefined) return true;
    const current = (observed as Record<string, unknown> | undefined)?.[key];
    if (Array.isArray(value)) {
      const have = Array.isArray(current) ? [...current].sort(byString) : [];
      return JSON.stringify([...value].sort(byString)) === JSON.stringify(have);
    }
    return current === value;
  });

const replicaKey = (set: { location?: string; subnetId?: string }) =>
  `${lower(set.location)}|${lower(set.subnetId)}`;

// Provisioning takes 45-60 minutes; deletion about 30.
const PROVISION_BUDGET = { interval: "60 seconds", times: 75 } as const;
const DELETE_BUDGET = { interval: "60 seconds", times: 60 } as const;

export const DomainServiceProvider = () =>
  Provider.succeed(DomainService, {
    stables: [
      "domainServiceName",
      "domainServiceId",
      "resourceGroup",
      "location",
      "domainName",
      "deploymentId",
      "tenantId",
    ],

    list: Effect.fn(function* () {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const page = yield* collectAll(domainservices.ListDomainServices, { subscriptionId });
      return (page.value ?? []).flatMap((service) => {
        const group = resourceGroupOf(service.id);
        return hasAnyAlchemyTag(service.tags) && group !== undefined && service.name !== undefined
          ? [toAttrs(group, service.name, service)]
          : [];
      });
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news))
        return replaceOnMove(news, output, ["resourceGroup", "location"], { deleteFirst: true });
      const primary = news.replicaSets[0];
      const observedPrimary = output.replicaSets[0];
      const location = news.location ?? primary?.location ?? output.location;
      // Only one managed domain may exist per tenant: delete first.
      if (
        lower(news.resourceGroup) !== lower(output.resourceGroup) ||
        lower(news.name ?? news.domainName) !== lower(output.domainServiceName) ||
        lower(news.domainName) !== lower(output.domainName) ||
        lower(location) !== lower(output.location) ||
        (news.domainConfigurationType ?? "FullySynced") !==
          (output.domainConfigurationType ?? "FullySynced") ||
        (observedPrimary !== undefined &&
          lower(primary?.subnetId) !== lower(observedPrimary.subnetId))
      ) {
        return { action: "replace", deleteFirst: true } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      const name = output?.domainServiceName ?? olds?.name ?? olds?.domainName;
      if (resourceGroup === undefined || name === undefined) return undefined;
      const observed = yield* getDomainService(subscriptionId, resourceGroup, name);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, name, observed);
      return (yield* isOwned(id, observed.tags)) ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, olds, output }) {
      const env = yield* AzureEnvironment.current;
      const { subscriptionId } = env;
      yield* ensureRegistered(subscriptionId, "Microsoft.AAD");
      const resourceGroup = news.resourceGroup;
      const name = news.name ?? output?.domainServiceName ?? news.domainName;
      const location =
        news.location ?? news.replicaSets[0]?.location ?? output?.location ?? env.location;
      const tags = yield* desiredTags(id, news.tags);
      const sku = news.sku ?? "Standard";
      const replicaSets = news.replicaSets.map((set) => ({
        location: set.location ?? location,
        subnetId: set.subnetId,
      }));
      const ldapsSettings =
        news.ldapsSettings === undefined
          ? undefined
          : {
              ldaps: news.ldapsSettings.ldaps,
              externalAccess: news.ldapsSettings.externalAccess,
              pfxCertificate: news.ldapsSettings.pfxCertificate,
              pfxCertificatePassword: news.ldapsSettings.pfxCertificatePassword,
            };
      // Azure's own default (tlsV1 Enabled) now fails provisioning.
      const domainSecuritySettings: DomainServiceSecuritySettings = {
        tlsV1: "Disabled",
        ...news.domainSecuritySettings,
      };
      const resourceForestSettings =
        news.resourceForestSettings === undefined
          ? undefined
          : {
              resourceForest: news.resourceForestSettings.resourceForest,
              settings: news.resourceForestSettings.settings?.map((trust) => ({
                ...trust,
                trustPassword: trust.trustPassword,
              })),
            };
      // The request bodies: the SDK takes the passwords `Redacted`. The plain
      // copies above are only for the diff against the previous props.
      const ldapsBody =
        ldapsSettings === undefined || news.ldapsSettings === undefined
          ? undefined
          : {
              ...ldapsSettings,
              // The API takes the PFX certificate as a plain base64 string.
              pfxCertificate:
                ldapsSettings.pfxCertificate === undefined
                  ? undefined
                  : Redacted.value(ldapsSettings.pfxCertificate),
              pfxCertificatePassword: news.ldapsSettings.pfxCertificatePassword,
            };
      const resourceForestBody =
        news.resourceForestSettings === undefined
          ? undefined
          : {
              resourceForest: news.resourceForestSettings.resourceForest,
              settings: news.resourceForestSettings.settings?.map((trust) => ({
                ...trust,
                trustPassword: trust.trustPassword,
              })),
            };
      const where = {
        subscriptionId,
        resourceGroupName: resourceGroup,
        domainServiceName: name,
      };
      const label = `domain service ${name}`;
      const get = getDomainService(subscriptionId, resourceGroup, name);

      // Observe.
      let observed = yield* get;

      // Ensure. The PUT is a long-running operation (45-60 minutes).
      const created = observed === undefined;
      if (observed === undefined) {
        yield* domainservices.DomainServicesCreateOrUpdate({
          ...where,
          location,
          tags,
          properties: {
            domainName: news.domainName,
            replicaSets,
            sku,
            domainConfigurationType: news.domainConfigurationType,
            filteredSync: news.filteredSync,
            syncScope: news.syncScope,
            ldapsSettings: ldapsBody,
            domainSecuritySettings,
            notificationSettings: news.notificationSettings,
            resourceForestSettings: resourceForestBody,
          },
        });
      }
      observed = yield* waitForProvisioned(
        label,
        get,
        (service) => service.properties?.provisioningState,
        PROVISION_BUDGET,
      );

      // Sync each mutable aspect against observed state; PATCH only deltas.
      const props = observed.properties ?? {};
      const changed: domainservices.DomainServicePropertiesInput = {};
      if (props.sku !== sku) changed.sku = sku;
      if (news.filteredSync !== undefined && props.filteredSync !== news.filteredSync) {
        changed.filteredSync = news.filteredSync;
      }
      if (news.syncScope !== undefined && props.syncScope !== news.syncScope) {
        changed.syncScope = news.syncScope;
      }
      const observedReplicas = (props.replicaSets ?? []).map(replicaKey).sort();
      const desiredReplicas = replicaSets.map(replicaKey).sort();
      if (JSON.stringify(observedReplicas) !== JSON.stringify(desiredReplicas)) {
        changed.replicaSets = replicaSets;
      }
      if (!matches(props.domainSecuritySettings, domainSecuritySettings)) {
        changed.domainSecuritySettings = {
          ...props.domainSecuritySettings,
          ...domainSecuritySettings,
        };
      }
      if (
        news.notificationSettings !== undefined &&
        !matches(props.notificationSettings, news.notificationSettings)
      ) {
        changed.notificationSettings = {
          ...props.notificationSettings,
          ...news.notificationSettings,
        };
      }
      if (ldapsSettings !== undefined) {
        // The PFX is write-only; previous props are its only baseline.
        const certificateChanged =
          !created &&
          (olds === undefined ||
            !sameValue(olds.ldapsSettings?.pfxCertificate, ldapsSettings.pfxCertificate) ||
            !sameValue(
              olds.ldapsSettings?.pfxCertificatePassword,
              ldapsSettings.pfxCertificatePassword,
            ));
        if (
          !matches(props.ldapsSettings, {
            ldaps: ldapsSettings.ldaps,
            externalAccess: ldapsSettings.externalAccess,
          }) ||
          (ldapsSettings.pfxCertificate !== undefined && certificateChanged)
        ) {
          changed.ldapsSettings = ldapsBody;
        }
      }
      if (resourceForestSettings !== undefined) {
        const observedForest = props.resourceForestSettings;
        const trustKey = (trust: {
          trustedDomainFqdn?: string;
          trustDirection?: string;
          friendlyName?: string;
          remoteDnsIps?: string;
        }) =>
          [
            lower(trust.trustedDomainFqdn),
            trust.trustDirection,
            trust.friendlyName,
            trust.remoteDnsIps,
          ].join("|");
        const passwordsChanged =
          !created &&
          (olds === undefined ||
            JSON.stringify(
              (olds.resourceForestSettings?.settings ?? []).map((trust) => trust.trustPassword),
            ) !==
              JSON.stringify(
                (resourceForestSettings.settings ?? []).map((trust) => trust.trustPassword),
              ));
        if (
          (resourceForestSettings.resourceForest !== undefined &&
            observedForest?.resourceForest !== resourceForestSettings.resourceForest) ||
          JSON.stringify((observedForest?.settings ?? []).map(trustKey).sort()) !==
            JSON.stringify((resourceForestSettings.settings ?? []).map(trustKey).sort()) ||
          passwordsChanged
        ) {
          changed.resourceForestSettings = resourceForestBody;
        }
      }
      const tagsChanged = tagsDiffer(observed.tags, tags);
      if (Object.keys(changed).length > 0 || tagsChanged) {
        yield* domainservices.UpdateDomainService({
          ...where,
          tags: tagsChanged ? tags : undefined,
          properties: Object.keys(changed).length > 0 ? changed : undefined,
        });
        observed = yield* waitForProvisioned(
          label,
          get,
          (service) => service.properties?.provisioningState,
          PROVISION_BUDGET,
        );
      }

      // Usable once the primary replica set reports its DC IPs, which
      // appear shortly after provisioning succeeds.
      observed = yield* get.pipe(
        Effect.repeat({
          until: (service) =>
            (service?.properties?.replicaSets?.[0]?.domainControllerIpAddress?.length ?? 0) > 0,
          schedule: Schedule.spaced("30 seconds"),
          times: 40,
        }),
        Effect.flatMap((service) =>
          service === undefined
            ? waitForProvisioned(
                label,
                get,
                (s) => s.properties?.provisioningState,
                PROVISION_BUDGET,
              )
            : Effect.succeed(service),
        ),
      );

      return toAttrs(resourceGroup, name, observed);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        domainservices.DeleteDomainService({
          subscriptionId,
          resourceGroupName: output.resourceGroup,
          domainServiceName: output.domainServiceName,
        }),
      );
      yield* waitUntilGone(
        `domain service ${output.domainServiceName}`,
        getDomainService(subscriptionId, output.resourceGroup, output.domainServiceName),
        DELETE_BUDGET,
      );
    }),

    nuke: { dependsOn: ["Azure.Resources.ResourceGroup"] },
  });
