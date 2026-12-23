import * as vmware from "@distilled.cloud/azure/vmware";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import { reveal } from "alchemy/Util/Redaction";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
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
  AVS_NAMESPACE,
  CHILD_BUDGET,
  isPrivateCloudOwnedByStack,
  parentChanged,
  sameFingerprint,
  sameName,
  secretFingerprint,
} from "./common.ts";

export type AddonType = "SRM" | "VR" | "HCX" | "Arc";

export interface AddonProps {
  /**
   * Resource group of the private cloud. Changing it replaces the add-on.
   * @default the stack's resource group (`<stack>-<stage>`)
   */
  resourceGroup: string;
  /** Name of the private cloud. Changing it replaces the add-on. */
  privateCloud: string;
  /**
   * Add-on type. The add-on's name is the lower-cased type (`srm`, `vr`,
   * `hcx`, `arc`), so a private cloud holds at most one of each. Changing
   * it replaces the add-on.
   */
  addonType: AddonType;
  /**
   * `SRM` only: VMware Site Recovery Manager license key. Write-only.
   * @default not set
   */
  licenseKey?: Redacted.Redacted<string>;
  /**
   * `VR` only: number of vSphere Replication Servers.
   * @default not set
   */
  vrsCount?: number;
  /**
   * `HCX` only: HCX offer, e.g. `VMware MaaS Cloud Provider (Enterprise)`.
   * @default not set
   */
  offer?: string;
  /**
   * `Arc` only: ARM resource ID of the Arc-enabled VMware vCenter.
   * @default not set
   */
  vCenter?: string;
}

export interface Addon extends Resource<
  "Azure.VMware.Addon",
  AddonProps,
  {
    /** Name of the add-on (the lower-cased add-on type). */
    addonName: string;
    /** ARM resource ID of the add-on. */
    addonId: string;
    /** Resource group of the private cloud. */
    resourceGroup: string;
    /** Name of the private cloud. */
    privateCloud: string;
    /** Add-on type. */
    addonType: string;
    /** Provisioning state. */
    provisioningState: string | undefined;
    /** Salted fingerprint of the write-only license key Alchemy last set. */
    secretFingerprint: Redacted.Redacted<string> | undefined;
  },
  never,
  Providers
> {}

/**
 * An add-on on an Azure VMware Solution private cloud
 * (`Microsoft.AVS/privateClouds/addons`): VMware HCX, Site
 * Recovery Manager (SRM), vSphere Replication (VR), or Azure Arc.
 *
 * :::caution
 * Changing `privateCloud`, `addonType`, or `resourceGroup` replaces the
 * add-on.
 * :::
 *
 * @see https://learn.microsoft.com/azure/azure-vmware/install-vmware-hcx
 *
 * ### Installing HCX
 * **Example:** HCX Enterprise
 * ```typescript
 * const cloud = yield* Azure.VMware.PrivateCloud("cloud", {
 *   sku: "av36p",
 *   networkBlock: "10.175.0.0/22",
 *   clusterSize: 3,
 * });
 * yield* Azure.VMware.Addon("hcx", {
 *   privateCloud: cloud.privateCloudName,
 *   addonType: "HCX",
 *   offer: "VMware MaaS Cloud Provider (Enterprise)",
 * });
 * ```
 *
 * ### Disaster Recovery
 * **Example:** Site Recovery Manager with vSphere Replication
 * ```typescript
 * yield* Azure.VMware.Addon("srm", {
 *   privateCloud: cloud.privateCloudName,
 *   addonType: "SRM",
 *   licenseKey: yield* Config.redacted("SRM_LICENSE_KEY"),
 * });
 * yield* Azure.VMware.Addon("vr", {
 *   privateCloud: cloud.privateCloudName,
 *   addonType: "VR",
 *   vrsCount: 1,
 * });
 * ```
 *
 * @resource
 */
export const Addon = GroupedResource<Addon>("Azure.VMware.Addon");

const addonName = (addonType: string) => addonType.toLowerCase();

const getAddon = (
  subscriptionId: string,
  resourceGroupName: string,
  privateCloudName: string,
  addonName: string,
) =>
  orUndefinedIfNotFound(
    vmware.GetAddon({
      subscriptionId,
      resourceGroupName,
      privateCloudName,
      addonName,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  privateCloud: string,
  name: string,
  addon: vmware.GetAddonResponse,
  fingerprint: Redacted.Redacted<string> | undefined,
): Addon["Attributes"] => ({
  addonName: name,
  addonId: addon.id ?? "",
  resourceGroup,
  privateCloud,
  addonType: addon.properties?.addonType ?? "",
  provisioningState: addon.properties?.provisioningState,
  secretFingerprint: fingerprint,
});

export const AddonProvider = () =>
  Provider.succeed(Addon, {
    stables: ["addonName", "addonId", "resourceGroup", "privateCloud"],

    // Add-ons live inside a private cloud; nuke removes them with it.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      if (parentChanged(news, output) || !sameName(news.addonType, output.addonType)) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      const privateCloud = output?.privateCloud ?? olds?.privateCloud;
      const addonType = output?.addonType ?? olds?.addonType;
      if (resourceGroup === undefined || privateCloud === undefined || addonType === undefined) {
        return undefined;
      }
      const name = addonName(addonType);
      const observed = yield* getAddon(subscriptionId, resourceGroup, privateCloud, name);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, privateCloud, name, observed, output?.secretFingerprint);
      return (yield* isPrivateCloudOwnedByStack(subscriptionId, resourceGroup, privateCloud))
        ? attrs
        : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ news, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, AVS_NAMESPACE);
      const { resourceGroup, privateCloud } = news;
      const name = addonName(news.addonType);
      const fingerprint = yield* secretFingerprint(`${privateCloud}/${name}`, [news.licenseKey]);
      const get = getAddon(subscriptionId, resourceGroup, privateCloud, name);
      const wait = () =>
        waitForProvisioned(
          `AVS add-on ${name}`,
          get,
          (addon) => addon.properties?.provisioningState,
          CHILD_BUDGET,
        );

      // Observe.
      const observed = yield* get;
      const props = observed?.properties;

      // Ensure + sync: the PUT is an upsert of the whole add-on, so send it
      // when the add-on is missing or an observable/secret field drifted.
      if (
        observed === undefined ||
        (news.vrsCount !== undefined &&
          (props !== undefined && "vrsCount" in props ? props.vrsCount : undefined) !==
            news.vrsCount) ||
        (news.offer !== undefined &&
          (props !== undefined && "offer" in props ? props.offer : undefined) !== news.offer) ||
        (news.vCenter !== undefined &&
          !sameName(
            props !== undefined && "vCenter" in props ? props.vCenter : undefined,
            news.vCenter,
          )) ||
        !sameFingerprint(fingerprint, output?.secretFingerprint)
      ) {
        yield* vmware.AddonsCreateOrUpdate({
          subscriptionId,
          resourceGroupName: resourceGroup,
          privateCloudName: privateCloud,
          addonName: name,
          // Each arm's required field (`vrsCount`, `offer`) is optional in the
          // props and the unset fields of other arms are left out of the
          // request, so the arm is asserted rather than built.
          properties: {
            addonType: news.addonType,
            licenseKey: reveal(news.licenseKey),
            vrsCount: news.vrsCount,
            offer: news.offer,
            vCenter: news.vCenter,
          } as vmware.AddonPropertiesInput,
        });
      }
      const fresh = yield* wait();
      return toAttrs(resourceGroup, privateCloud, name, fresh, fingerprint);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        vmware.DeleteAddon({
          subscriptionId,
          resourceGroupName: output.resourceGroup,
          privateCloudName: output.privateCloud,
          addonName: output.addonName,
        }),
      );
      yield* waitUntilGone(
        `AVS add-on ${output.addonName}`,
        getAddon(subscriptionId, output.resourceGroup, output.privateCloud, output.addonName),
        CHILD_BUDGET,
      );
    }),
  });
